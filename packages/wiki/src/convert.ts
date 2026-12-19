import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { basename, extname, posix, resolve } from "node:path";
import { digest, linesOf, lower } from "./bundle.js";

const version = "doc-convert/0.2";
const limit = 64 * 1024 * 1024;
const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const markitdownConverters = new Map([
  [".pdf", "PdfConverter"], [".docx", "DocxConverter"], [".pptx", "PptxConverter"],
  [".xlsx", "XlsxConverter"], [".xls", "XlsConverter"], [".csv", "CsvConverter"],
  [".html", "HtmlConverter"], [".htm", "HtmlConverter"], [".epub", "EpubConverter"],
  [".msg", "OutlookMsgConverter"],
]);
const markitdownReader = `
import sys

try:
    from markitdown import MarkItDown, StreamInfo, converters
except ImportError:
    sys.exit(3)

# Register only the selected document converter. An extension hint alone
# would let the general-purpose reader try other converters based on content.
reader = MarkItDown(enable_builtins=False, enable_plugins=False)
reader.register_converter(getattr(converters, sys.argv[2])())
result = reader.convert_stream(sys.stdin.buffer, stream_info=StreamInfo(extension=sys.argv[1]))
sys.stdout.buffer.write(result.markdown.encode("utf-8"))
`;
type Section = { locator: Record<string, string | number>; heading: string; text: string };
type Bookmark = { title: string; page: number; level: number };

function local(command: string, args: string[], optional = false) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 60_000, maxBuffer: limit, stdio: ["ignore", "pipe", "pipe"] });
  if (optional && result.error && "code" in result.error && result.error.code === "ENOENT") return null;
  if (result.error || result.status !== 0) {
    throw new Error(`${command}: ${result.error?.message || result.stderr || `exit ${result.status}`}`);
  }
  return result.stdout;
}

function entities(value: string) {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|apos|quot);/giu, (raw, key: string) => {
    if (!key.startsWith("#")) return named[key] ?? raw;
    const number = key[1] === "x" ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return number <= 0x10ffff ? String.fromCodePoint(number) : raw;
  });
}

function elements(xml: string, name: string) {
  return [...xml.matchAll(new RegExp("<(?:[\\w.-]+:)?" + name + "(?=[\\s>])[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?" + name + "\\s*>", "gu"))]
    .map(match => ({ content: match[1], open: match[0].slice(0, match[0].indexOf(">") + 1) }));
}

function xmlText(xml: string) {
  return elements(xml, "t").map(item => entities(item.content)).join("");
}

function xmlParagraphs(content: string) {
  return elements(content, "p").map(item => xmlText(item.content).trim()).filter(Boolean);
}

function tryOcr(path: string) {
  try {
    const out = local("tesseract", [path, "stdout"], true);
    return out && out.trim() ? out.trim() : null;
  } catch {
    return null;
  }
}

function office(path: string, extension: string, stem: string): Section[] {
  const names = new Set(linesOf(local("unzip", ["-Z", "-1", path])!));
  const xml = (name: string) => {
    if (!names.has(name)) return "";
    const value = local("unzip", ["-p", path, name])!;
    if (/<!DOCTYPE|<!ENTITY/iu.test(value)) throw new Error("Office XML must not contain a document type or entity definition");
    return value;
  };
  if (extension === ".docx") {
    if (!names.has("word/document.xml")) throw new Error("Invalid DOCX: missing word/document.xml");
    const paragraphs = xmlParagraphs(xml("word/document.xml"));
    return [{ locator: { section: "body", paragraphs: paragraphs.length }, heading: stem, text: paragraphs.join("\n\n") }];
  }
  if (extension === ".pptx") {
    const slides = [...names].filter(name => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
      .sort((a, b) => Number(/slide(\d+)\.xml$/u.exec(a)![1]) - Number(/slide(\d+)\.xml$/u.exec(b)![1]));
    if (!slides.length) throw new Error("Invalid PPTX: missing ppt/slides/slide*.xml");
    return slides.map(name => {
      const number = Number(/slide(\d+)\.xml$/u.exec(name)![1]);
      const paragraphs = xmlParagraphs(xml(name));
      const relsName = `ppt/slides/_rels/${basename(name)}.rels`;
      const relMatch = names.has(relsName) ? /Target=(['"])([^'"]*notesSlides\/notesSlide\d+\.xml)\1/u.exec(xml(relsName)) : null;
      const notesPath = relMatch ? posix.normalize(posix.join("ppt/slides", relMatch[2])) : `ppt/notesSlides/notesSlide${number}.xml`;
      const notes = names.has(notesPath) ? xmlParagraphs(xml(notesPath)) : [];
      const text = [paragraphs.join("\n\n"), notes.length ? `[Speaker Notes]\n${notes.join("\n\n")}` : ""].filter(Boolean).join("\n\n");
      return { locator: { slide: number }, heading: `Slide ${number}`, text };
    });
  }
  const shared = elements(xml("xl/sharedStrings.xml"), "si").map(item => xmlText(item.content));
  const workbook = [...xml("xl/workbook.xml").matchAll(/<(?:[\w.-]+:)?sheet(?=[\s>])[^>]*\bname=(['"])(.*?)\1[^>]*>/gu)]
    .map(match => entities(match[2]));
  return [...names].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/u.test(name)).sort().map(name => {
    const number = Number(/sheet(\d+)/u.exec(name)?.[1]);
    const heading = workbook[number - 1] ?? basename(name, ".xml");
    const rows = elements(xml(name), "row").map(row => elements(row.content, "c").map(cell => {
      const value = elements(cell.content, "v")[0]?.content;
      const text = value !== undefined ? (/\bt=['"]s['"]/u.test(cell.open) ? shared[Number(value)] ?? value : entities(value)) : xmlText(cell.content);
      return text.replaceAll("\n", " ").replaceAll("|", "\\|").trim();
    })).filter(row => row.some(Boolean));
    const table = rows.flatMap((row, index) => ["| " + row.join(" | ") + " |",
      ...(index === 0 ? ["| " + row.map(() => "---").join(" | ") + " |"] : [])]);
    return { locator: { sheet: heading, rows: rows.length }, heading, text: table.join("\n") };
  });
}

export function convertFile(source: string, markitdownPython?: string) {
  const path = resolve(source);
  const file = lstatSync(path);
  if (!file.isFile() || file.size > limit) throw new Error(`Expected a regular local file within 64 MiB: ${source}`);
  const raw = readFileSync(path);
  const extension = extname(path).toLowerCase();
  const stem = basename(path, extname(path));
  const base = { source_path: source, source_digest: digest(raw), converter_version: version,
    outline: [] as Bookmark[], sections: [] as Section[], avg_chars_per_page: null as number | null, needs_ocr_or_vision: false, markdown: "" };
  if (markitdownPython !== undefined) {
    const output = { ...base, converter_id: version + ":markitdown", page_count: null };
    const converter = markitdownConverters.get(extension);
    if (!converter) return { ...output, ok: false, unsupported_reason: "unsupported_markitdown_extension:" + extension };
    const result = spawnSync(resolve(markitdownPython), ["-I", "-c", markitdownReader, extension, converter], {
      input: raw, encoding: "utf8", timeout: 60_000, maxBuffer: limit, stdio: ["pipe", "pipe", "ignore"],
    });
    if (result.status === 3 || result.error && "code" in result.error && result.error.code === "ENOENT") {
      return { ...output, ok: false, unsupported_reason: "markitdown_unavailable" };
    }
    if (result.error || result.status !== 0) {
      return { ...output, ok: false, unsupported_reason: "markitdown_conversion_failed" };
    }
    const markdown = result.stdout;
    if (!markdown.trim()) {
      return { ...output, ok: false, unsupported_reason: "no_extractable_text", needs_ocr_or_vision: extension === ".pdf" };
    }
    return { ...output, ok: true, markdown, sections: [{ locator: { section: "body" }, heading: stem, text: markdown }] };
  }
  let sections: Section[];
  let backend: string;
  if (extension === ".md" || extension === ".txt") {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    sections = [{ locator: { line_start: 1, line_end: Math.max(1, linesOf(text).length) }, heading: stem, text }];
    backend = "text";
  } else if (extension === ".docx" || extension === ".xlsx" || extension === ".pptx") {
    sections = office(path, extension, stem);
    backend = extension.slice(1);
  } else if (imageExtensions.has(extension)) {
    const ocrText = tryOcr(path);
    sections = ocrText ? [{ locator: { section: "ocr" }, heading: stem, text: ocrText }] : [];
    backend = ocrText ? "tesseract" : "image";
  } else if ([".html", ".htm", ".rtf", ".doc"].includes(extension)) {
    const converted = local("textutil", ["-convert", "txt", "-stdout", path], true);
    if (converted === null) return { ...base, ok: false, converter_id: version + ":none", unsupported_reason: "no_local_textutil" };
    sections = [{ locator: { section: "body" }, heading: stem, text: converted.trim() }];
    backend = "textutil";
  } else if (extension === ".pdf") {
    const converted = local("pdftotext", [path, "-"], true);
    if (converted === null) return { ...base, ok: false, converter_id: version + ":none", unsupported_reason: "no_local_pdf_parser" };
    sections = converted.split("\f").flatMap((text, index) => text.trim() ?
      [{ locator: { page: index + 1 }, heading: `Page ${index + 1}`, text: text.trim() }] : []);
    backend = "pdftotext";
    try {
      const bookmarks = local("mutool", ["show", path, "outline"], true);
      for (const line of linesOf(bookmarks ?? "")) {
        const match = /^(.*?)"((?:[^"\\]|\\.)+)"\s+#page=(\d+)/u.exec(line);
        if (match) base.outline.push({ level: (match[1].match(/\t/gu) ?? []).length,
          title: match[2].replace(/\\([\\"])/gu, "$1"), page: Number(match[3]) });
      }
    } catch {}
  } else return { ...base, ok: false, converter_id: version + ":unsupported", unsupported_reason: `unsupported_extension:${extension}` };
  const pdf = extension === ".pdf";
  const image = imageExtensions.has(extension);
  const average = pdf ? sections.length ? Math.round(10 * sections.reduce((sum, section) =>
    sum + [...section.text].length, 0) / sections.length) / 10 : 0 : null;
  const needsOcrOrVision = image ? !sections.length || [...sections[0].text].length < 100 : average !== null && average < 100;
  return { ...base, ok: true, converter_id: version + ":" + backend, page_count: pdf ? sections.length : null,
    avg_chars_per_page: average, needs_ocr_or_vision: needsOcrOrVision, sections,
    ...(image ? { image_format: extension.slice(1), bytes: file.size } : {}),
    markdown: sections.filter(section => section.text).map(section => `## ${section.heading}\n\n${section.text}`).join("\n\n") };
}

const stop = new Set("the and for that with this from are was were have has had not but can will shall should may into over under such also been being their they them these those which where when what who how its all any each more most other than then page section figure table iso copyright reserved 그리고 하지만 그러나 또한 대한 위해 통해 있는 하는 되는 에서 으로".split(" "));

function keywords(text: string, count = 8) {
  const terms = new Map<string, number>();
  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,}|[가-힣]{2,}/gu)) {
    const word = lower(match[0]);
    if (!stop.has(word)) terms.set(word, (terms.get(word) ?? 0) + 1);
  }
  return [...terms].sort((a, b) => b[1] - a[1]).slice(0, count).map(([word]) => word);
}

export function pageIndex(sections: Section[], outline: Bookmark[], chunk: number) {
  if (!Number.isInteger(chunk) || chunk <= 0) throw new Error("chunk-pages must be a positive integer");
  if (!sections.length) return [];
  const byPage = new Map(sections.map((section, i) => [Number(section.locator.page ?? i + 1), section]));
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  const nodes: { start: number; end: number; title?: string; group: Section[] }[] = [];
  const valid = outline.filter(item => Number.isInteger(item.page) && item.page >= pages[0] && item.page <= pages.at(-1)! && item.title.trim());
  if (valid.length) {
    const min = Math.min(...valid.map(item => item.level ?? 0));
    const top = valid.filter(item => (item.level ?? 0) === min);
    const chosen = top.length >= 2 ? top : valid;
    const marks = new Map<number, Set<string>>();
    for (const mark of chosen.sort((a, b) => a.page - b.page || a.level - b.level)) {
      if (!marks.has(mark.page)) marks.set(mark.page, new Set());
      marks.get(mark.page)!.add(mark.title.trim());
    }
    const starts = [...marks.keys()];
    if (starts[0] > pages[0]) {
      marks.set(pages[0], new Set([`Pages ${pages[0]}-${starts[0] - 1}`]));
      starts.unshift(pages[0]);
    }
    starts.forEach((start, i) => {
      const end = starts[i + 1] ? starts[i + 1] - 1 : pages.at(-1)!;
      const group = pages.filter(page => page >= start && page <= end).map(page => byPage.get(page)!);
      if (group.length) nodes.push({ start, end, title: [...marks.get(start)!].slice(0, 3).join(" / "), group });
    });
  } else {
    for (let i = 0; i < sections.length; i += chunk) {
      const group = sections.slice(i, i + chunk);
      nodes.push({ start: Number(group[0].locator.page ?? i + 1),
        end: Number(group.at(-1)!.locator.page ?? i + group.length), group });
    }
  }
  return nodes.map(({ start, end, title, group }) => {
    const combined = group.map(section => section.text).join("\n");
    const lines = linesOf(combined).map(line => line.trim()).filter(Boolean);
    const seen = new Set<string>();
    const headings = lines.filter(line => line.length <= 100 &&
      /^(?:#{1,6}\s+.+|\d+(?:\.\d+)*\s+[A-Za-z가-힣].+|[A-Z][A-Z0-9\s/-]{4,60})$/u.test(line))
      .filter(line => !seen.has(lower(line)) && !!seen.add(lower(line))).slice(0, 4);
    const terms = keywords(combined);
    const preview = [title, headings.join(" | "), terms.length ? "keywords: " + terms.join(", ") : ""].filter(Boolean).join(" / ");
    return { node_id: `node_${start}_${end}`, source: title ? "outline" : "chunk", page_start: start, page_end: end,
      char_count: [...combined].length, headings, keywords: terms, preview: (preview || lines.slice(0, 3).join(" / ")).slice(0, 400),
      children: group.map(section => ({ page: section.locator.page ?? null, char_count: [...section.text].length,
        first_line: linesOf(section.text).find(line => line.trim())?.trim().slice(0, 120) ?? "", keywords: keywords(section.text, 5) })),
      ...(title ? { outline_title: title } : {}) };
  });
}

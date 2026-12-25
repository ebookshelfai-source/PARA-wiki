import { createHash } from "node:crypto";
import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join, posix, resolve } from "node:path";
import { parse } from "yaml";

const maxBytes = 1024 * 1024;
export const digest = (value: string | Buffer) => "sha256:" + createHash("sha256").update(value).digest("hex");
export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const lower = (value: string) => value.toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ");
export const linesOf = (value: string) => value ? value.split(/\r\n|[\n\r\u000b\u000c\u001c-\u001e\u0085\u2028\u2029]/u).filter((line, i, lines) => i < lines.length - 1 || line !== "") : [];
export const headingPattern = /^(#{1,6})\s+(.*)$/u;
const datePattern = /(20\d{2})[-./](\d{2})[-./](\d{2})/u;
const archive = (path: string) => ["inbox/_processed", "resource/inbox/_processed"].some(prefix => path === prefix || path.startsWith(prefix + "/"));

export interface WikiDocument {
  path: string;
  corpus_kind: "knowledge" | "source";
  digest: string;
  title: string;
  description: string;
  tags: string[];
  type: string | null;
  status: string | null;
  doc_date: string | null;
  is_timeseries: boolean;
  processed: boolean;
  aliases: string;
  headings: string;
  body: string;
  text: string;
  sources: { raw: string; path: string; locator: Record<string, string> }[];
  outbound_links: string[];
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : value == null ? [] : [String(value)];
const string = (value: unknown): string => value == null ? "" : String(value);

function splitFrontmatter(text: string): { fields: Record<string, unknown>; body: string } {
  const match = /^---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*(?:\r?\n|$)/m.exec(text);
  if (!match || match.index !== 0) return { fields: {}, body: text };
  let fields: Record<string, unknown> = {};
  try {
    const parsed: unknown = parse(match[1]);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fields = parsed as Record<string, unknown>;
  } catch {
    // Invalid frontmatter has no usable metadata.
  }
  return { fields, body: text.slice(match[0].length) };
}

export function sourceRef(raw: string) {
  raw = raw.trim();
  const [path, fragment] = /^https?:\/\//u.test(raw) ? [raw] : raw.split(/#(.*)/u, 2);
  const locator: Record<string, string> = {};
  if (fragment) {
    locator.fragment = fragment;
    for (const match of fragment.matchAll(/(?:^|&)(page|section|line|lines)=([^&]*)/gu)) locator[match[1]] = match[2];
  }
  return { raw, path, locator };
}

function outboundLinks(path: string, body: string, found: Set<string>, sibling: boolean): string[] {
  const content = body.replace(/^\s*([`~])\1{2,}.*\n[\s\S]*?^\s*\1{3,}.*$/gm, "").replace(/`+[^`\n]*`+/gu, "");
  const destinations: { target: string; wiki: boolean }[] = [];
  for (const match of content.matchAll(/\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]|\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\n]*\))+))|^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]+)>|(\S+))/gmu)) {
    destinations.push({ target: match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5], wiki: !!match[1] });
  }
  const edges = new Set<string>();
  for (const { target, wiki } of destinations) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/iu.test(target)) continue;
    let value: string;
    try { value = decodeURIComponent(target.split(/[?#]/u, 1)[0]); } catch { continue; }
    if (!value || value.includes("\\") || value.startsWith("/")) continue;
    let local = posix.normalize(posix.join(posix.dirname(path), value));
    if (sibling && local.startsWith("../inbox/")) local = local.slice(3);
    else if (sibling && path.startsWith("inbox/") && local.startsWith("knowledge/")) local = local.slice(10);
    const exact = new Set([local, local + ".md", ...(wiki ? [value, value + ".md"] : [])].filter(file => found.has(file)));
    if (!exact.size && wiki) {
      for (const file of found) {
        if (file.endsWith("/" + value) || file.endsWith("/" + value + ".md")) exact.add(file);
      }
    }
    if (exact.size === 1) edges.add([...exact][0]);
  }
  return [...edges].sort(compare).slice(0, 10);
}

export const defaultDatabase = "personal";
export const defaultBundlePath = join("wiki", defaultDatabase, "knowledge");

export function isHostProject(input: string): boolean {
  const root = resolve(input);
  const hasGit = existsSync(join(root, ".git"));
  const hasBundle = (knowledge: string) => existsSync(join(knowledge, "index.md")) ||
    (hasGit && existsSync(knowledge));
  if (hasBundle(join(root, "docs", "knowledge"))) return true;
  const databases = join(root, "wiki");
  return lstatSync(databases, { throwIfNoEntry: false })?.isDirectory() === true &&
    readdirSync(databases, { withFileTypes: true })
      .some(entry => entry.isDirectory() && hasBundle(join(databases, entry.name, "knowledge")));
}

export function bundleRoot(input: string): string {
  const root = realpathSync(input);
  if (!lstatSync(root).isDirectory() || root === dirname(root) ||
      isHostProject(root)) {
    throw new Error("REFUSE_ROOT_AS_KNOWLEDGE_BUNDLE: use --project wiki/personal/knowledge or a bundle directory");
  }
  return root;
}

export function reviewedBundleRoot(input: string): string {
  const root = bundleRoot(input);
  if (root.split(/[\\/]/u).some(part => ["inbox", "_processed"].includes(part.toLowerCase())) ||
      splitFrontmatter(readDocument(root, "index.md").text).fields.okf_version !== "0.2") {
    throw new Error("expected a reviewed OKF v0.2 bundle outside inbox and processed archives");
  }
  return root;
}

export function readDocument(base: string, relative: string): { text: string; digest: string } {
  const parts = relative.split("/");
  if (!relative || relative.includes("\\") || parts.some(part => !part || part === "." || part === "..")) {
    throw new Error("unsafe path");
  }
  const target = join(base, ...parts);
  if (realpathSync(target) !== target || !lstatSync(target).isFile()) throw new Error("symlink or non-file");
  const fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.size > BigInt(maxBytes)) throw new Error("not a regular Markdown file within 1 MiB");
    const buffer = Buffer.allocUnsafe(Number(before.size) + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    const after = lstatSync(target, { bigint: true });
    if (realpathSync(target) !== target || before.dev !== after.dev || before.ino !== after.ino ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || BigInt(size) !== before.size) {
      throw new Error("file changed while reading");
    }
    const data = buffer.subarray(0, size);
    if (data.includes(0)) throw new Error("binary file");
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    return { text, digest: digest(data) };
  } finally {
    closeSync(fd);
  }
}

export function scanBundle(root: string, knowledgeOnly = false) {
  const siblingPath = resolve(root, "..", "inbox");
  const sibling = basename(root) === "knowledge" &&
    existsSync(siblingPath) && lstatSync(siblingPath).isDirectory();
  const files = new Map<string, { base: string; relative: string }>();
  const excluded: { path: string; reason: string }[] = [];
  function walk(base: string, directory: string, prefix = "") {
    for (const entry of readdirSync(join(base, directory), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const relative = posix.join(directory, entry.name);
      const path = prefix + relative;
      if (!prefix && path === "inbox" && (sibling || knowledgeOnly)) continue;
      if (knowledgeOnly && archive(path)) continue;
      if (entry.isSymbolicLink()) excluded.push({ path, reason: "symlink" });
      else if (entry.isDirectory()) walk(base, relative, prefix);
      else if (entry.isFile()) files.set(path, { base, relative });
    }
  }
  walk(root, "");
  if (sibling && !knowledgeOnly) walk(siblingPath, "", "inbox/");
  return { files, excluded, sibling };
}

export function loadBundle(root: string, knowledgeOnly = false) {
  const { files, excluded, sibling } = scanBundle(root, knowledgeOnly);
  const paths = new Set(files.keys());
  const documents: WikiDocument[] = [];
  for (const path of [...paths].sort(compare)) {
    if (extname(path).toLowerCase() !== ".md") continue;
    const { base, relative } = files.get(path)!;
    try {
      const file = readDocument(base, relative);
      const { fields, body } = splitFrontmatter(file.text);
      const tags = strings(fields.tags);
      const type = string(fields.type) || null;
      const date = [fields.updated, fields.date, fields.created, path].map(item => datePattern.exec(string(item))).find(Boolean);
      const processed = archive(path);
      documents.push({
        path, ...file, body, processed, corpus_kind: processed || path.startsWith("inbox/") ? "source" : "knowledge",
        title: string(fields.title), description: string(fields.description), tags, type,
        status: string(fields.status) || null, doc_date: date ? date.slice(1).join("-") : null,
        is_timeseries: path.startsWith("resource/reports/") || type === "type/report" || tags.includes("type/report") || /^20\d{2}-\d{2}-\d{2}-/u.test(basename(path)),
        aliases: strings(fields.aliases).join(" "),
        headings: linesOf(body).flatMap(line => headingPattern.exec(line)?.[2] ?? []).join(" "),
        sources: strings(fields.sources).filter(item => item.trim()).map(sourceRef),
        outbound_links: outboundLinks(path, body, paths, sibling),
      });
    } catch (error) {
      excluded.push({ path, reason: error instanceof Error ? error.message : "read failed" });
    }
  }
  return { documents, excluded };
}

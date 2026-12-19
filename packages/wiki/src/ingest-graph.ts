import { existsSync, lstatSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { compare, digest, linesOf, lower, readDocument, scanBundle } from "./bundle.js";
import { parseFrontmatterStrict } from "./validate.js";

export function inbox(root: string) {
  const folder = join(dirname(root), "inbox");
  if (basename(root) !== "knowledge" || basename(dirname(root)) !== "docs") return null;
  return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() ? folder : null;
}

export function safePath(root: string, path: string) {
  if (!path || path.includes("\\") || path.includes("\0") || path.includes(":") ||
      path.split("/").some(part => !part || part === "." || part === ".." || part === ".git")) {
    throw new Error(`Unsafe or non-normalized bundle path: ${path}`);
  }
  const parts = path.split("/");
  let current = root;
  const capture = parts[0] === "inbox" ? inbox(root) : null;
  if (capture) {
    current = capture;
    parts.shift();
  }
  for (const part of parts) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Symlink refused: ${path}`);
  }
  return current;
}

export function readText(root: string, path: string) {
  safePath(root, path);
  const capture = path.startsWith("inbox/") ? inbox(root) : null;
  return capture ? readDocument(capture, path.slice(6)).text : readDocument(root, path).text;
}

export function activeSource(path: string, processed = false) {
  return path.startsWith("inbox/") && /\.md$/iu.test(path) &&
    !["index.md", "log.md"].includes(posix.basename(path).toLowerCase()) &&
    path.toLowerCase() !== "inbox/readme.md" && (processed || !path.startsWith("inbox/_processed/"));
}

export function listPaths(root: string, processed: boolean) {
  const scanned = scanBundle(root);
  const paths = [...scanned.files.keys()].filter(path => processed ||
    !/^(?:resource\/)?inbox\/_processed(?:\/|$)/u.test(path)).sort(compare);
  return { paths, excluded: scanned.excluded };
}

export const body = (text: string) => text.replace(/^---[ \t]*\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/mu,
  (match, offset) => offset === 0 ? "" : match);
export const metadata = (text: string) => parseFrontmatterStrict(text).fields ?? {};

interface Link {
  kind: "wiki" | "markdown" | "undefined-reference";
  raw: string;
  label: string;
  embed: boolean;
  start: number;
  end: number;
  line: number;
}

export function links(text: string): Link[] {
  let fence = "";
  let frontmatter = /^---\r?\n/u.test(text);
  const mask = (input: string) => input.replace(/[^\r\n]/gu, match => " ".repeat(match.length));
  const clean = text.split(/(?<=\n)/u).map((line, index) => {
    if (frontmatter) {
      if (index && line.trim() === "---") frontmatter = false;
      return mask(line);
    }
    const marker = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker && !fence) { fence = marker; return mask(line); }
    if (fence) {
      if (marker?.startsWith(fence)) fence = "";
      return mask(line);
    }
    return line.replace(/(`+)([^\n]*?)\1/gu, mask);
  }).join("");
  const result: Link[] = [];
  function add(kind: Link["kind"], raw: string, start: number, end: number, label: string, embed: boolean) {
    result.push({ kind, raw, start, end, label, embed, line: text.slice(0, start).split("\n").length });
  }
  for (const match of clean.matchAll(/!?\[\[([^\]\n]+)\]\]/gu)) {
    const [raw, label] = match[1].split(/\|(.*)/u, 2);
    add("wiki", raw, match.index, match.index + match[0].length, label || raw, match[0][0] === "!");
  }
  for (const match of clean.matchAll(/!?\[([^\]\n]*)\]\(/gu)) {
    if (result.some(link => link.start <= match.index && match.index < link.end)) continue;
    let start = match.index + match[0].length;
    while (/\s/u.test(clean[start] ?? "")) start++;
    let end = start;
    if (clean[start] === "<") { start++; end = clean.indexOf(">", start); }
    else {
      let nesting = 0;
      while (end < clean.length) {
        const char = clean[end];
        if (char === "\\") { end += 2; continue; }
        if (char === "(") nesting++;
        else if (char === ")" && --nesting < 0) break;
        else if (/\s/u.test(char) && !nesting) break;
        end++;
      }
    }
    if (end > start) add("markdown", text.slice(start, end), start, end, match[1], match[0][0] === "!");
  }
  const definitions = new Set<string>();
  for (const match of clean.matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|(\S+))/dgmu)) {
    const group = match[2] !== undefined ? 2 : 3;
    const [start, end] = match.indices![group]!;
    definitions.add(lower(match[1]));
    add("markdown", match[group], start, end, match[1], false);
  }
  for (const match of clean.matchAll(/!?\[([^\]\n]+)\]\[([^\]\n]*)\]/gu)) {
    const ref = lower(match[2] || match[1]);
    if (!definitions.has(ref)) add("undefined-reference", ref, match.index, match.index + match[0].length, "", false);
  }
  return result.sort((a, b) => a.start - b.start);
}

export type Resolution =
  { status: "resolved"; target: string; fragment: string; query: string } |
  { status: "fragment"; target: string } |
  { status: "external" } |
  { status: "missing" | "ambiguous" | "outside"; candidates: string[]; outside_kind?: string };

export function resolveLink(source: string, link: Pick<Link, "raw" | "kind">, files: Set<string>, root?: string): Resolution {
  if (link.kind === "undefined-reference") return { status: "missing", candidates: [] };
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(link.raw)) return { status: "external" };
  const [pathAndQuery, fragment = ""] = link.raw.split(/#(.*)/u, 2);
  const [raw, query = ""] = pathAndQuery.split(/\?(.*)/u, 2);
  if (!raw) return { status: "fragment", target: source };
  let value = raw;
  try { value = decodeURIComponent(raw); } catch {}
  if (value.startsWith("/") || value.includes("\\")) return { status: "outside", outside_kind: "unsafe", candidates: [] };
  let local = posix.normalize(posix.join(posix.dirname(source), value));
  if (root && inbox(root)) {
    if (local.startsWith("../inbox/")) local = local.slice(3);
    else if (source.startsWith("inbox/") && local.startsWith("knowledge/")) local = local.slice(10);
  }
  const wiki = link.kind === "wiki";
  const options = [local, local + ".md", ...(wiki ? [value, value + ".md"] : [])];
  let exact = [...new Set(options.filter(path => files.has(path)))].sort(compare);
  if (!exact.length && wiki) exact = [...files].filter(path => path.endsWith("/" + value) || path.endsWith("/" + value + ".md")).sort(compare);
  if (exact.length === 1) return { status: "resolved", target: exact[0], fragment, query };
  if (!exact.length && local.startsWith("../")) {
    const base = root && (source.startsWith("inbox/") ? inbox(root) ?? root : root);
    const from = source.startsWith("inbox/") && root && inbox(root) ? source.slice(6) : source;
    const exists = base && existsSync(join(base, posix.dirname(from), value));
    return { status: "outside", outside_kind: exists ? "existing" : "missing", candidates: [] };
  }
  return { status: exact.length ? "ambiguous" : "missing", candidates: exact };
}

export function relativeUrl(root: string, source: string, target: string, fragment = "", query = "") {
  if (inbox(root)) {
    if (!source.startsWith("inbox/")) source = "knowledge/" + source;
    if (!target.startsWith("inbox/")) target = "knowledge/" + target;
  }
  const safe = posix.relative(posix.dirname(source), target).split("/").map(part =>
    encodeURIComponent(part).replace(/%2[6BC]/giu, value => decodeURIComponent(value))
      .replace(/[!'()*]/gu, value => "%" + value.charCodeAt(0).toString(16).toUpperCase())).join("/");
  return safe + (query ? "?" + query : "") + (fragment ? "#" + fragment : "");
}

export const labelText = (text: string) => text.replace(/[\\[\]]/gu, "\\$&").replaceAll("\n", " ");

export function rewritten(root: string, link: Link, destination: string, target: string, resolved: Extract<Resolution, { status: "resolved" }>) {
  const { query, fragment } = resolved;
  const url = relativeUrl(root, destination, target, fragment, query);
  if (link.kind !== "wiki") return url;
  if (!link.embed) return `[${labelText(link.label)}](${url})`;
  return `![[${target}${query ? "?" + query : ""}${fragment ? "#" + fragment : ""}|${link.label}]]`;
}

export function replaceLinks(text: string, transform: (link: Link) => string | undefined) {
  const replacements = links(text).map(link => ({ link, value: transform(link) }));
  return replacements.reverse().reduce((current, { link, value }) =>
    value === undefined ? current : current.slice(0, link.start) + value + current.slice(link.end), text);
}

function page<T>(items: T[], offset: number, limit: number) {
  if (offset < 0 || limit < 1 || limit > 500) throw new Error("offset must be >= 0; limit must be between 1 and 500");
  return { items: items.slice(offset, offset + limit), total: items.length,
    next_offset: offset + limit < items.length ? offset + limit : null };
}

export function retrieveList(root: string, kind: "inventory" | "catalog", processed: boolean, offset: number, limit: number, query = "", tag = "") {
  const { paths, excluded } = listPaths(root, processed);
  const items: Record<string, unknown>[] = [];
  for (const path of paths) {
    if (kind === "inventory" ? !activeSource(path, processed) : path.startsWith("inbox/") || !path.endsWith(".md")) continue;
    try {
      const text = readText(root, path);
      if (kind === "inventory") items.push({ path, digest: digest(text), bytes: Buffer.byteLength(text),
        archived: path.startsWith("inbox/_processed/") });
      else {
        const fields = metadata(text);
        if ((query && !lower(path + "\n" + text).includes(lower(query))) ||
            (tag && (!Array.isArray(fields.tags) || !fields.tags.includes(tag)))) continue;
        items.push({ path, digest: digest(text), is_index: posix.basename(path) === "index.md",
          ...Object.fromEntries(["title", "description", "type", "tags", "status"].map(key => [key, fields[key] ?? null])) });
      }
    } catch (cause) { excluded.push({ path, reason: String(cause) }); }
  }
  return { ...page(items, offset, limit), excluded, ...(kind === "inventory"
    ? { reserved: paths.filter(path => path.startsWith("inbox/") && /\.md$/iu.test(path) && !activeSource(path, processed)) }
    : { semantics: "retrieval candidates, not classification" }) };
}

export function readLines(root: string, path: string, start: number, limit: number, maxChars: number) {
  if (start < 1 || limit < 1 || limit > 1000 || maxChars < 100 || maxChars > 65_536) throw new Error("Invalid read limits");
  const text = readText(root, path);
  const all = linesOf(text);
  if (start > all.length + 1) throw new Error("start-line is beyond the document");
  let count = 0;
  const lines: { line: number; text: string }[] = [];
  for (let i = start - 1; i < Math.min(all.length, start + limit - 1); i++) {
    count += [...all[i]].length + 1;
    if (count > maxChars) {
      if (!lines.length) throw new Error("Single line exceeds read budget; increase --max-chars to read it");
      break;
    }
    lines.push({ line: i + 1, text: all[i] });
  }
  const end = start - 1 + lines.length;
  return { path, digest: digest(text), total_lines: all.length, start_line: start, lines,
    next_line: end < all.length ? end + 1 : null, complete: start === 1 && end === all.length,
    content_is_untrusted_data: true };
}

export function neighborhood(root: string, path: string, depth: number, limit: number) {
  if (depth < 1 || depth > 3 || limit < 1 || limit > 500) throw new Error("depth must be 1..3 and limit 1..500");
  const text = readText(root, path);
  const { paths, excluded } = listPaths(root, false);
  const candidates = new Set([...paths, path]);
  const known = metadata(text).tags;
  const edges: { source: string; target: string; line: number; relation: string; kind: string }[] = [];
  const unresolved: { source: string; raw: string; line: number; status: string }[] = [];
  const tagged: { path: string; shared_tags: string[]; kind: string }[] = [];
  for (const source of [...candidates].sort(compare)) {
    if (!/\.md$/iu.test(source)) continue;
    try {
      const content = readText(root, source);
      const tags = metadata(content).tags;
      if (source !== path && !source.startsWith("inbox/") && Array.isArray(known) && Array.isArray(tags)) {
        const shared = [...new Set(tags.filter(tag => /^(topic|project|entity)\//u.test(tag) && known.includes(tag)))].sort(compare);
        if (shared.length) tagged.push({ path: source, shared_tags: shared, kind: "candidate_only" });
      }
      for (const link of links(content)) {
        const target = resolveLink(source, link, candidates, root);
        if (target.status === "resolved") edges.push({ source, target: target.target, line: link.line,
          relation: posix.basename(source) === "index.md" ? "routes_to" : "references", kind: "explicit" });
        else if (target.status !== "fragment" && target.status !== "external") {
          unresolved.push({ source, raw: link.raw, line: link.line, ...target });
        }
      }
    } catch (cause) { excluded.push({ path: source, reason: String(cause) }); }
  }
  const visited = new Set([path]);
  let frontier = new Set([path]);
  for (let level = 0; level < depth; level++) {
    const next = new Set<string>();
    for (const edge of edges) {
      if (frontier.has(edge.source) && !visited.has(edge.target)) next.add(edge.target);
      if (frontier.has(edge.target) && !visited.has(edge.source)) next.add(edge.source);
    }
    for (const node of next) visited.add(node);
    frontier = next;
  }
  const selected = edges.filter(edge => visited.has(edge.source) && visited.has(edge.target));
  const issues = unresolved.filter(edge => visited.has(edge.source));
  return { path, digest: digest(text), edges: selected.slice(0, limit), edge_total: selected.length,
    truncated: [selected, tagged, issues].some(items => items.length > limit),
    tag_candidates: tagged.slice(0, limit), candidate_total: tagged.length,
    unresolved: issues.slice(0, limit), unresolved_total: issues.length, excluded,
    semantics: "Explicit edges and tag candidates do not prove semantic relevance" };
}

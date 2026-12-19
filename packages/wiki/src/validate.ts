import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { compare } from "./bundle.js";

export const OKF_VERSION_SUPPORTED = "0.2";
const MAX_FILE_BYTES = 1 * 1024 * 1024;

export interface Diagnostic {
  path: string;
  severity: "error" | "warning";
  code: string;
  message: string;
}

export interface ValidateResult {
  ok: boolean;
  code: number;
  action: "validate";
  changed: false;
  diagnostics: Diagnostic[];
  next: string;
}

const VALID_STATUSES = new Set(["draft", "stable", "deprecated"]);
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_ACTOR_TS = /^(process|agent|human):[^@\s]+ @ \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const RE_TAG = /^[a-z][a-z0-9_-]*\/[^\s/][^\s]*$/;
const ALLOWED_TAG_NAMESPACES = new Set(["project", "type", "topic", "status", "output", "entity", "scope"]);
const SINGLETON_WHITELIST_PURPOSES = new Set(["area", "project", "resource"]);
const FORBIDDEN_INDEX_HEADING_KEYWORDS = [
  "목표", "목적", "진행상황", "진행현황", "핵심요구사항", "세부계획",
  "일정및마일스톤", "아키텍처", "스펙",
  "goal", "goals", "status", "progress", "background", "requirements",
  "architecture", "specification", "milestones", "executionplan",
];

const NEXT_MESSAGES: Record<string, string> = {
  OKF_ROOT_MISSING: "Run init --okf-starter or create the bundle root directory.",
  OKF_INDEX_FRONTMATTER: "Nested indexes must have no frontmatter; root index may contain only okf_version. Preserve removed metadata outside index.md.",
  CURATOR_INDEX_NONLOCAL_LINK: "Keep directory index links local or to immediate child indexes; move cross-folder navigation to a concept document.",
  OKF_INDEX_MISSING: "Create index.md with okf_version: \"0.2\" frontmatter.",
  OKF_LOG_MISSING: "Create log.md to record activity.",
  OKF_VERSION_MISSING: "Add okf_version: \"0.2\" to index.md frontmatter.",
  OKF_VERSION_UNSUPPORTED: "Update okf_version in index.md to \"0.2\".",
  OKF_FRONTMATTER_MISSING: "Add a YAML frontmatter block (--- ... ---) to the file.",
  OKF_FRONTMATTER_UNSUPPORTED: "Simplify frontmatter to flat key: scalar or key:\\n  - item list; remove tabs, anchors, flow collections, and nested mappings.",
  OKF_TYPE_MISSING: "Add a non-empty 'type:' field to the concept frontmatter.",
  OKF_NOT_LINKED_FROM_INDEX: "Add a relative Markdown link to the file from the nearest index.md.",
  OKF_DRAFT_NOT_MARKED_IN_INDEX: "Add '검토 대기' to the same index link line, then re-run validate.",
  OKF_PATH_SYMLINK: "Replace the symlink with a real UTF-8 Markdown file.",
  OKF_FILE_BINARY: "Replace the binary file with a real UTF-8 Markdown file.",
  OKF_FILE_OVERSIZE: "Split or trim the file to under 1 MiB.",
  OKF_FILE_UNREADABLE: "Correct filesystem permissions and retry validate.",
  OKF_DESCRIPTION_MISSING: "Add a non-empty 'description:' field to the frontmatter.",
  OKF_STATUS_MALFORMED: "Set 'status:' to one of: draft, stable, deprecated.",
  OKF_TAGS_MALFORMED: "Set 'tags:' to a list of slash-form strings (e.g. action/plan, domain/knowledge-curator).",
  OKF_SOURCES_MALFORMED: "Set 'sources:' to a plain scalar or a list of plain scalars.",
  OKF_GENERATED_MALFORMED: "Set 'generated:' to 'process:<id>|agent:<id>|human:<id> @ YYYY-MM-DDTHH:MM:SSZ'.",
  OKF_VERIFIED_MALFORMED: "Set 'verified:' to the same actor/timestamp scalar or a list of such scalars.",
  OKF_STALE_AFTER_MALFORMED: "Set 'stale_after:' to a date in YYYY-MM-DD format.",
  OKF_LEGACY_TIMESTAMP: "Remove the legacy 'timestamp:' field; use 'log.md' for activity records.",
  OKF_LEGACY_CITATIONS: "Remove '# Citations' sections; record sources in 'sources:' frontmatter.",
  OKF_INDEX_CONTAINS_KNOWLEDGE: "Move detailed knowledge, goals, or status to overview.md or a separate note; keep only links and brief routing summaries in index.md.",
  OKF_TAG_UNKNOWN_NAMESPACE:
    `Use one of the ${ALLOWED_TAG_NAMESPACES.size} canonical namespaces: ` +
    [...ALLOWED_TAG_NAMESPACES].sort().map(ns => `${ns}/*`).join(", ") + ".",
  OKF_TAG_PROJECT_MISSING: "Add a 'project/*' tag to identify which project this document belongs to.",
  OKF_TAG_TYPE_MISSING: "Add a 'type/*' tag to classify this document's role (e.g. type/report, type/reference, type/guide).",
  OKF_PROJECT_STATUS_MISSING: "Add a 'status/*' tag (e.g. status/active, status/completed, status/archived) to indicate the project lifecycle state.",
  OKF_EXCESSIVE_FOLDER_DEPTH: "Flatten directory structure. Area and Project permit at most 2 folder levels; Resource permits resource/<purpose>/<cluster>/.",
  OKF_ORPHAN_SINGLETON_FOLDER: "Keep documents flat inside the purpose folder until at least 3 documents accumulate to warrant a subfolder, or add more documents.",
};

function diag(path: string, severity: "error" | "warning", code: string): Diagnostic {
  return { path, severity, code, message: NEXT_MESSAGES[code] ?? code };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r\n|\n|\r/u);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function unquote(s: string): string {
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseFlatYaml(lines: string[]): { fields: Record<string, string | string[]> | null; error: string | null } {
  const result: Record<string, string | string[]> = {};
  const seenKeys = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    if (raw.includes("\t")) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };
    const stripped = raw.trimEnd();
    if (!stripped) { i++; continue; }
    if (/^[&*!|>]/.test(stripped.trimStart())) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };

    const m = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)/.exec(stripped);
    if (!m) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };

    const key = m[1];
    const valRaw = m[2].trim();
    if (seenKeys.has(key)) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };
    seenKeys.add(key);

    if (valRaw === "") {
      const items: string[] = [];
      i++;
      while (i < lines.length) {
        const itemLine = lines[i];
        if (itemLine.includes("\t")) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };
        const itemStripped = itemLine.trimEnd();
        if (!itemStripped) { i++; continue; }
        const itemM = /^(\s*)-\s+(.*)/.exec(itemStripped);
        if (!itemM) break;
        const itemVal = itemM[2].trim();
        if (itemVal.startsWith("{") || itemVal.startsWith("[")) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };
        items.push(unquote(itemVal));
        i++;
      }
      result[key] = items;
    } else {
      if (valRaw.startsWith("{") || valRaw.startsWith("[")) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };
      result[key] = unquote(valRaw);
      i++;
    }
  }
  return { fields: result, error: null };
}

export function parseFrontmatterStrict(text: string): { fields: Record<string, string | string[]> | null; error: string | null } {
  const lines = splitLines(text);
  if (!lines.length || lines[0].trimEnd() !== "---") return { fields: null, error: "OKF_FRONTMATTER_MISSING" };
  let closing: number | null = null;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trimEnd() === "---") { closing = i; break; }
  }
  if (closing === null) return { fields: null, error: "OKF_FRONTMATTER_UNSUPPORTED" };
  return parseFlatYaml(lines.slice(1, closing));
}

function readFileSafe(filePath: string): { content: string | null; error: string | null } {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch {
    return { content: null, error: "OKF_FILE_UNREADABLE" };
  }
  if (stat.isSymbolicLink()) return { content: null, error: "OKF_PATH_SYMLINK" };
  if (stat.size > MAX_FILE_BYTES) return { content: null, error: "OKF_FILE_OVERSIZE" };
  let buf: Buffer;
  try {
    buf = readFileSync(filePath);
  } catch {
    return { content: null, error: "OKF_FILE_UNREADABLE" };
  }
  if (buf.includes(0)) return { content: null, error: "OKF_FILE_BINARY" };
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    return { content: decoder.decode(buf), error: null };
  } catch {
    return { content: null, error: "OKF_FILE_BINARY" };
  }
}

function toPosixRel(root: string, target: string): string {
  return relative(root, target).replaceAll("\\", "/");
}

function indexPaths(root: string): Set<string> {
  const paths = new Set<string>();
  function walk(dir: string) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const rel = dir === root ? "" : toPosixRel(root, dir);
    if (rel && rel.split("/").includes("inbox")) return;
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name === "index.md") paths.add(full);
    }
  }
  walk(root);
  return paths;
}

function checkIndex(root: string, diagnostics: Diagnostic[]) {
  const indexPath = join(root, "index.md");
  if (!existsSync(indexPath)) {
    diagnostics.push(diag("index.md", "error", "OKF_INDEX_MISSING"));
    return;
  }
  const { content, error } = readFileSafe(indexPath);
  if (error || content === null) {
    diagnostics.push(diag("index.md", "error", error ?? "OKF_FILE_UNREADABLE"));
    return;
  }
  const { fields, error: parseErr } = parseFrontmatterStrict(content);
  if (parseErr || !fields) {
    diagnostics.push(diag("index.md", "error", parseErr ?? "OKF_FRONTMATTER_UNSUPPORTED"));
    return;
  }
  const version = fields.okf_version;
  if (!version || (typeof version === "string" && !version)) {
    diagnostics.push(diag("index.md", "error", "OKF_VERSION_MISSING"));
  } else if (String(version).trim() !== OKF_VERSION_SUPPORTED) {
    diagnostics.push(diag("index.md", "error", "OKF_VERSION_UNSUPPORTED"));
  }
}

export function inspectIndexShape(root: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  checkIndexShape(root, diagnostics);
  return diagnostics;
}

function checkIndexShape(root: string, diagnostics: Diagnostic[]) {
  const rootIndex = join(root, "index.md");
  for (const path of indexPaths(root)) {
    const { content, error } = readFileSafe(path);
    if (error || content === null) continue;
    const rel = toPosixRel(root, path);
    if (path === rootIndex && content.startsWith("---\n")) {
      const { fields, error: parseErr } = parseFrontmatterStrict(content);
      if (!parseErr && fields && Object.keys(fields).some(k => k !== "okf_version")) {
        diagnostics.push(diag(rel, "error", "OKF_INDEX_FRONTMATTER"));
      }
    }
    if (path !== rootIndex && content.startsWith("---\n")) {
      diagnostics.push(diag(rel, "error", "OKF_INDEX_FRONTMATTER"));
    }
    for (const match of content.matchAll(/(?<!!)\[([^\]]+)\]\(([^)]+)\)/gu)) {
      const raw = match[2];
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith("//")) {
        diagnostics.push(diag(rel, "error", "CURATOR_INDEX_NONLOCAL_LINK"));
        continue;
      }
      const pathPart = raw.split(/[?#]/, 1)[0];
      if (!pathPart) continue;
      let decoded: string;
      try { decoded = decodeURIComponent(pathPart); } catch { decoded = pathPart; }
      const dest = resolve(dirname(path), decoded);
      let destStat;
      try { destStat = lstatSync(dest); } catch { destStat = null; }
      const localDoc = destStat?.isFile() && dirname(dest) === dirname(path);
      const childIndex = destStat?.isFile() && basename(dest) === "index.md" && dirname(dirname(dest)) === dirname(path);
      const childDir = destStat?.isDirectory() && dirname(dest) === dirname(path);
      if (!(localDoc || childIndex || childDir)) {
        diagnostics.push(diag(rel, "error", "CURATOR_INDEX_NONLOCAL_LINK"));
      }
    }
  }
}

function checkLog(root: string, diagnostics: Diagnostic[]) {
  const logPath = join(root, "log.md");
  if (!existsSync(logPath)) {
    diagnostics.push(diag("log.md", "error", "OKF_LOG_MISSING"));
    return;
  }
  const { error } = readFileSafe(logPath);
  if (error) diagnostics.push(diag("log.md", "error", error));
}

function checkAdvisory(rel: string, fields: Record<string, string | string[]>, diagnostics: Diagnostic[]) {
  const desc = fields.description;
  if (!desc || (typeof desc === "string" && !desc.trim())) {
    diagnostics.push(diag(rel, "warning", "OKF_DESCRIPTION_MISSING"));
  }
  const status = fields.status;
  if (status !== undefined && !VALID_STATUSES.has(String(status).trim())) {
    diagnostics.push(diag(rel, "warning", "OKF_STATUS_MALFORMED"));
  }
  const tags = fields.tags;
  if (tags !== undefined) {
    if (!Array.isArray(tags) || !tags.length || !tags.every(t => typeof t === "string" && RE_TAG.test(t))) {
      diagnostics.push(diag(rel, "warning", "OKF_TAGS_MALFORMED"));
    }
    if (Array.isArray(tags) && tags.length) {
      for (const t of tags) {
        if (typeof t === "string" && RE_TAG.test(t)) {
          const ns = t.split("/", 1)[0];
          if (!ALLOWED_TAG_NAMESPACES.has(ns)) {
            diagnostics.push(diag(rel, "warning", "OKF_TAG_UNKNOWN_NAMESPACE"));
            break;
          }
        }
      }
    }
  }
  const sources = fields.sources;
  if (sources !== undefined) {
    if (Array.isArray(sources)) {
      if (!sources.length || !sources.every(s => typeof s === "string" && s.trim())) {
        diagnostics.push(diag(rel, "warning", "OKF_SOURCES_MALFORMED"));
      }
    } else if (typeof sources !== "string" || !sources.trim()) {
      diagnostics.push(diag(rel, "warning", "OKF_SOURCES_MALFORMED"));
    }
  }
  const generated = fields.generated;
  if (generated !== undefined) {
    if (typeof generated !== "string" || !RE_ACTOR_TS.test(generated.trim())) {
      diagnostics.push(diag(rel, "warning", "OKF_GENERATED_MALFORMED"));
    }
  }
  const verified = fields.verified;
  if (verified !== undefined) {
    if (Array.isArray(verified)) {
      if (!verified.length || !verified.every(v => typeof v === "string" && RE_ACTOR_TS.test(v.trim()))) {
        diagnostics.push(diag(rel, "warning", "OKF_VERIFIED_MALFORMED"));
      }
    } else if (typeof verified !== "string" || !RE_ACTOR_TS.test(verified.trim())) {
      diagnostics.push(diag(rel, "warning", "OKF_VERIFIED_MALFORMED"));
    }
  }
  const staleAfter = fields.stale_after;
  if (staleAfter !== undefined) {
    if (typeof staleAfter !== "string" || !RE_DATE.test(staleAfter.trim())) {
      diagnostics.push(diag(rel, "warning", "OKF_STALE_AFTER_MALFORMED"));
    }
  }
  if ("timestamp" in fields) {
    diagnostics.push(diag(rel, "warning", "OKF_LEGACY_TIMESTAMP"));
  }
}

function checkConcept(root: string, rel: string, diagnostics: Diagnostic[]) {
  const fullPath = join(root, rel);
  let stat;
  try { stat = lstatSync(fullPath); } catch { stat = null; }
  if (stat?.isSymbolicLink()) {
    diagnostics.push(diag(rel, "error", "OKF_PATH_SYMLINK"));
    return;
  }
  const { content, error } = readFileSafe(fullPath);
  if (error || content === null) {
    diagnostics.push(diag(rel, "error", error ?? "OKF_FILE_UNREADABLE"));
    return;
  }
  const { fields, error: parseErr } = parseFrontmatterStrict(content);
  if (parseErr || !fields) {
    diagnostics.push(diag(rel, "error", parseErr ?? "OKF_FRONTMATTER_UNSUPPORTED"));
    return;
  }
  const type = fields.type;
  if (!type || (typeof type === "string" && !type.trim())) {
    diagnostics.push(diag(rel, "error", "OKF_TYPE_MISSING"));
  }
  checkAdvisory(rel, fields, diagnostics);
  for (const line of splitLines(content)) {
    if (/^#{1,6}\s+Citations\s*$/.test(line)) {
      diagnostics.push(diag(rel, "warning", "OKF_LEGACY_CITATIONS"));
      break;
    }
  }
}

function markdownTargets(content: string, indexPath: string, root: string): Set<string> {
  const targets = new Set<string>();
  const resolvedRoot = realpathSync(root);
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)) {
    const raw = match[1].trim().replace(/^<|>$/g, "");
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith("//") || raw.startsWith("#")) continue;
    const pathPart = raw.split(/[?#]/, 1)[0];
    if (!pathPart) continue;
    let decoded: string;
    try { decoded = decodeURIComponent(pathPart); } catch { continue; }
    const resolved = resolve(dirname(indexPath), decoded);
    let real: string;
    try { real = realpathSync(resolved); } catch { real = resolved; }
    const rel = relative(resolvedRoot, real).replaceAll("\\", "/");
    if (rel && !rel.startsWith("..") && !rel.startsWith("/")) {
      targets.add(rel);
    }
  }
  return targets;
}

function nearestIndex(filePath: string, indexes: Set<string>, root: string): string | null {
  let current = dirname(filePath);
  const resolvedRoot = realpathSync(root);
  while (true) {
    const candidate = join(current, "index.md");
    if (indexes.has(candidate)) return candidate;
    if (current === resolvedRoot || current === root) return null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function parentIndex(indexPath: string, indexes: Set<string>, root: string): string | null {
  let current = dirname(dirname(indexPath));
  const resolvedRoot = realpathSync(root);
  while (true) {
    const candidate = join(current, "index.md");
    if (indexes.has(candidate)) return candidate;
    if (current === resolvedRoot || current === root) return null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function discoverConcepts(root: string): string[] {
  const concepts: string[] = [];
  const reserved = new Set(["index.md", "log.md"]);
  function walk(dir: string) {
    const entries = readdirSync(dir, { withFileTypes: true });
    const relDir = dir === root ? "" : toPosixRel(root, dir);
    if (relDir && relDir.split("/").includes("inbox")) return;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".md") && !reserved.has(entry.name)) {
        concepts.push(relDir ? `${relDir}/${entry.name}` : entry.name);
      }
    }
  }
  walk(root);
  return concepts.sort(compare);
}

function checkIndexLinks(root: string, concepts: string[], diagnostics: Diagnostic[]) {
  const indexes = indexPaths(root);
  if (!indexes.size) return;
  const targets = new Map<string, Set<string>>();
  for (const idx of indexes) {
    const { content, error } = readFileSafe(idx);
    if (!error && content !== null) targets.set(idx, markdownTargets(content, idx, root));
  }
  for (const rel of concepts) {
    const full = join(root, rel);
    const idx = nearestIndex(full, indexes, root);
    if (idx && !targets.get(idx)?.has(rel)) {
      diagnostics.push(diag(rel, "error", "OKF_NOT_LINKED_FROM_INDEX"));
    }
  }
  const rootIndex = join(root, "index.md");
  for (const idx of indexes) {
    if (idx === rootIndex) continue;
    const rel = toPosixRel(root, idx);
    const pIdx = parentIndex(idx, indexes, root);
    if (pIdx && !targets.get(pIdx)?.has(rel)) {
      diagnostics.push(diag(rel, "error", "OKF_NOT_LINKED_FROM_INDEX"));
    }
  }
}

function checkIndexKnowledgeContent(root: string, diagnostics: Diagnostic[]) {
  for (const idx of indexPaths(root)) {
    const rel = toPosixRel(root, idx);
    if (rel.split("/").includes("inbox")) continue;
    const { content, error } = readFileSafe(idx);
    if (error || content === null) continue;
    const lines = splitLines(content);
    let closing: number | null = null;
    if (lines.length && lines[0].trimEnd() === "---") {
      for (let i = 1; i < lines.length; i++) {
        if (lines[i].trimEnd() === "---") { closing = i; break; }
      }
    }
    const bodyLines = closing !== null ? lines.slice(closing + 1) : lines;

    let hasForbiddenHeading = false;
    for (const line of bodyLines) {
      const m = /^(#{1,6})\s*(.+)$/.exec(line.trim());
      if (!m || m[1] === "#") continue;
      const norm = m[2].trim().toLowerCase().replace(/[^\p{L}\p{N}_]/gu, "");
      if (FORBIDDEN_INDEX_HEADING_KEYWORDS.some(kw => norm.includes(kw))) {
        hasForbiddenHeading = true;
        break;
      }
    }
    if (hasForbiddenHeading) {
      diagnostics.push(diag(rel, "warning", "OKF_INDEX_CONTAINS_KNOWLEDGE"));
      continue;
    }

    const paragraphs: string[][] = [];
    let curr: string[] = [];
    for (const line of bodyLines) {
      if (!line.trim()) {
        if (curr.length) { paragraphs.push(curr); curr = []; }
      } else {
        curr.push(line.trim());
      }
    }
    if (curr.length) paragraphs.push(curr);

    for (const p of paragraphs) {
      const first = p[0];
      if (/^[#*\->`]|^\d+\./.test(first)) continue;
      const text = p.join(" ");
      if (text.includes("[") && text.includes("](")) continue;
      if (text.length > 250) {
        diagnostics.push(diag(rel, "warning", "OKF_INDEX_CONTAINS_KNOWLEDGE"));
        break;
      }
    }
  }
}

function checkTagCompleteness(root: string, concepts: string[], diagnostics: Diagnostic[]) {
  for (const rel of concepts) {
    const base = basename(rel);
    if (base.startsWith("_")) continue;
    const { content, error } = readFileSafe(join(root, rel));
    if (error || content === null) continue;
    const { fields } = parseFrontmatterStrict(content);
    if (!fields) continue;
    const tagList = Array.isArray(fields.tags) ? fields.tags.filter(t => typeof t === "string") : [];
    if (rel.startsWith("project/") && !tagList.some(t => t.startsWith("project/"))) {
      diagnostics.push(diag(rel, "warning", "OKF_TAG_PROJECT_MISSING"));
    }
    if (!tagList.some(t => t.startsWith("type/"))) {
      diagnostics.push(diag(rel, "warning", "OKF_TAG_TYPE_MISSING"));
    }
  }
}

function checkFolderStructure(root: string, diagnostics: Diagnostic[]) {
  function walk(dir: string) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const rel = dir === root ? "" : toPosixRel(root, dir);
    const parts = rel ? rel.split("/") : [];
    if (parts.includes("inbox")) return;

    if (parts.length > 0) {
      const maxDepth = parts[0] === "resource" ? 3 : 2;
      if (parts.length > maxDepth) {
        diagnostics.push(diag(rel, "error", "OKF_EXCESSIVE_FOLDER_DEPTH"));
        return;
      }
      if (parts.length === 2 && !SINGLETON_WHITELIST_PURPOSES.has(parts[0])) {
        const conceptCount = entries.filter(e =>
          e.isFile() && e.name.endsWith(".md") && e.name !== "index.md" && e.name !== "log.md" && !e.name.startsWith("_")
        ).length;
        if (conceptCount === 1) {
          diagnostics.push(diag(rel, "warning", "OKF_ORPHAN_SINGLETON_FOLDER"));
        }
      }
    }

    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "__pycache__") {
        walk(join(dir, entry.name));
      }
    }
  }
  walk(root);
}

export function validateBundle(projectPath: string, strict = false): ValidateResult {
  const resolved = resolve(projectPath);
  let stat;
  try { stat = lstatSync(resolved); } catch { stat = null; }
  if (stat?.isSymbolicLink()) {
    return {
      ok: false, code: 3, action: "validate", changed: false,
      diagnostics: [diag(resolved, "error", "OKF_PATH_SYMLINK")],
      next: NEXT_MESSAGES.OKF_PATH_SYMLINK,
    };
  }
  if (!stat || !stat.isDirectory()) {
    return {
      ok: false, code: 2, action: "validate", changed: false,
      diagnostics: [diag(resolved, "error", "OKF_ROOT_MISSING")],
      next: NEXT_MESSAGES.OKF_ROOT_MISSING,
    };
  }
  const root = realpathSync(resolved);
  const diagnostics: Diagnostic[] = [];

  checkIndex(root, diagnostics);
  checkIndexShape(root, diagnostics);
  checkLog(root, diagnostics);

  let concepts: string[];
  try {
    concepts = discoverConcepts(root);
  } catch (err) {
    const d = diag(root, "error", "OKF_FILE_UNREADABLE");
    d.message = `Directory traversal failed: ${err instanceof Error ? err.message : String(err)}`;
    return {
      ok: false, code: 3, action: "validate", changed: false,
      diagnostics: [d], next: NEXT_MESSAGES.OKF_FILE_UNREADABLE,
    };
  }

  for (const rel of concepts) checkConcept(root, rel, diagnostics);
  checkIndexLinks(root, concepts, diagnostics);
  checkIndexKnowledgeContent(root, diagnostics);
  checkTagCompleteness(root, concepts, diagnostics);
  checkFolderStructure(root, diagnostics);

  const seen = new Set<string>();
  const unique: Diagnostic[] = [];
  for (const d of diagnostics) {
    const key = `${d.path}\0${d.code}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(d);
    }
  }
  unique.sort((a, b) =>
    compare(a.path, b.path) ||
    (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) ||
    compare(a.code, b.code)
  );

  const hasErrors = unique.some(d => d.severity === "error");
  const hasWarnings = unique.some(d => d.severity === "warning");
  let code = 0;
  let ok = true;
  let next = "OKF v0.2 bundle is valid.";

  if (hasErrors) {
    code = 2;
    ok = false;
    next = "Fix the reported errors and re-run validate.";
  } else if (strict && hasWarnings) {
    code = 2;
    ok = false;
    next = "Add or correct the advisory metadata, or re-run validate without --strict.";
  } else if (hasWarnings) {
    next = "Advisory warnings found. Run validate --strict to enforce them, or improve the metadata.";
  }

  return { ok, code, action: "validate", changed: false, diagnostics: unique, next };
}

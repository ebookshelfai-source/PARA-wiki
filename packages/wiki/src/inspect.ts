import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { bundleRoot, compare, digest, linesOf, readDocument } from "./bundle.js";
import { stableJson } from "./canonical.js";
import { inspectIndexShape, parseFrontmatterStrict } from "./validate.js";

type Finding = { rule_id: string; path: string; severity: "error" | "warning"; source: string; message: string };
type Link = { kind: string; destination: string | null; start: number; end: number } & Record<string, unknown>;
export type FileRecord = { path: string; reserved: boolean; error?: string; links?: Link[] } & Record<string, unknown>;

function evidence() {
  const data = JSON.parse(readFileSync(new URL("./okf-v0.2-evidence.json", import.meta.url), "utf8"));
  if (data.schema_version !== 1 || !Array.isArray(data.rules) || !data.rules.length ||
      data.artifact_digest !== digest(stableJson(data.rules))) throw new Error("Invalid OKF evidence artifact");
  for (const rule of data.rules) {
    const normalized = rule.excerpt_raw.normalize("NFC").replace(/\r\n?/gu, "\n")
      .split("\n").map((line: string) => line.trimEnd()).join("\n");
    if (rule.excerpt_normalized !== normalized || "sha256:" + rule.excerpt_sha256 !== digest(normalized)) {
      throw new Error("Invalid OKF evidence excerpt");
    }
  }
  return data as { artifact_digest: string; rules: { rule_id: string }[] };
}

function destinationFlags(value: string, path: string, root: string) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value)) return { external: true, internal: false };
  const raw = value.split(/[?#]/u, 1)[0];
  if (!raw) return { external: false, internal: false, fragment_only: true };
  let target = resolve(root, path, "..", raw);
  try {
    target = resolve(root, path, "..", decodeURIComponent(raw));
    const relativeTarget = relative(root, target);
    let current = root;
    for (const part of relativeTarget.split(sep)) {
      current = join(current, part);
      if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) current = realpathSync(current);
    }
    const bundlePath = relative(root, current);
    if (bundlePath !== ".." && !bundlePath.startsWith(".." + sep) && !isAbsolute(bundlePath)) {
      return { external: false, internal: true, bundle_path: bundlePath.split(sep).join("/") || "." };
    }
  } catch {}
  return { external: false, internal: false, path_traversal: true };
}

function links(text: string, path: string, root: string): Link[] {
  const clean = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1/gmu, value => "\n".repeat(value.split("\n").length - 1))
    .replace(/`[^`\n]+`/gu, value => " ".repeat(value.length));
  const result: Link[] = [];
  const refs = new Map<string, string>();
  const push = (match: RegExpMatchArray, kind: string, destination: string | null, extra: Record<string, unknown>) => {
    const index = match.index ?? 0;
    result.push({ kind, destination, start: [...clean.slice(0, index)].length,
      end: [...clean.slice(0, index + match[0].length)].length, ...extra });
  };
  for (const match of clean.matchAll(/<a\s[^>]*href\s*=/giu)) push(match, "html", null, { finding: "unsupported-link" });
  for (const match of clean.matchAll(/<(https?:\/\/[^>\s]+)>/gu)) push(match, "autolink", match[1], { external: true });
  for (const match of clean.matchAll(/^\[([^\]]+)\]:\s*(\S+)/gmu)) {
    const id = match[1].trim().toLowerCase();
    refs.set(id, match[2]);
    push(match, "reference-definition", match[2], { ref_id: id, ...destinationFlags(match[2], path, root) });
  }
  for (const match of clean.matchAll(/!?\[(?:[^\[\]]|\[[^\]]*\])*\]\(([^)]+)\)/gu)) {
    const target = match[1].trim();
    push(match, match[0].startsWith("!") ? "image" : "inline", target, destinationFlags(target, path, root));
  }
  for (const match of clean.matchAll(/(?<!!)\[([^\]]+)\]\[([^\]]*)\]/gu)) {
    const id = (match[2].trim() || match[1].trim()).toLowerCase();
    const target = refs.get(id) ?? null;
    push(match, "reference-use", target, { ref_id: id, ...(target ? destinationFlags(target, path, root) :
      { external: false, internal: false, unresolved: true }) });
  }
  return result;
}

export function inspect(project: string, strict: boolean) {
  let root = resolve(project);
  let artifact: string | null = null;
  const files: FileRecord[] = [];
  const findings: Finding[] = [];
  const finding = (rule_id: string, path: string, severity: Finding["severity"], source: string, message: string) =>
    findings.push({ rule_id, path, severity, source, message });
  const finish = (code: number) => ({ code, payload: {
    schema_version: 1, tool_version: "knowledge-curator/0.1", evidence_gate_commit: null,
    evidence_artifact_digest: artifact, bundle_root: root, files, findings,
    summary: { total_files: files.length, errors: findings.filter(f => f.severity === "error").length,
      warnings: findings.filter(f => f.severity === "warning").length },
  } });
  try {
    root = bundleRoot(project);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    finding(message.startsWith("REFUSE_ROOT") ? "refuse-repo-root" : "bundle-root-missing", root, "error", "project", message);
    return finish(2);
  }
  let active: Set<string>;
  try {
    const checked = evidence();
    artifact = checked.artifact_digest;
    active = new Set(checked.rules.map(rule => rule.rule_id));
  } catch (cause) {
    finding("evidence-invalid", "", "error", "project", String(cause));
    return finish(1);
  }
  const advisory = strict ? "error" : "warning";
  const missingIndexes: string[] = [];
  function walk(directory: string) {
    const entries = readdirSync(join(root, directory), { withFileTypes: true })
      .filter(entry => entry.name !== ".git").sort((a, b) => compare(a.name, b.name));
    const subdirs = entries.filter(entry => entry.isDirectory());
    const markdown = entries.filter(entry => !entry.isDirectory() && entry.name.endsWith(".md"));
    const reservedNames = ["index.md", "log.md"];
    const pathFor = (name: string) => directory ? `${directory}/${name}` : name;
    if ((!directory || subdirs.length || markdown.some(entry => !reservedNames.includes(entry.name))) &&
        !entries.some(entry => entry.name === "index.md")) missingIndexes.push(pathFor("index.md"));
    for (const entry of markdown) {
      const path = pathFor(entry.name);
      const reserved = reservedNames.includes(entry.name);
      let doc;
      try {
        doc = readDocument(root, path);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
        const error = entry.isSymbolicLink() ? "symlink" : (stat?.size ?? 0) > 1024 * 1024 ? "oversize" :
          message === "binary file" ? "binary" : "unreadable";
        files.push({ path, error, reserved });
        finding(error, path, "error", "project", `File cannot be read: ${message}`);
        continue;
      }
      const parsed = parseFrontmatterStrict(doc.text);
      const lines = linesOf(doc.text);
      let frontmatterError: string | null = null;
      if (parsed.error) {
        frontmatterError = lines[0]?.trimEnd() !== "---" ? "missing" :
          lines.slice(1).some(line => line.trimEnd() === "---") ? "unsupported" : "unclosed";
      }
      const foundLinks = links(doc.text, path, root);
      const fields = parsed.fields ?? {};
      const values = Object.keys(fields).length ? Object.fromEntries(["type", "title", "description", "tags", "status"]
        .map(key => [key, fields[key] ?? null])) : {};
      files.push({ path, digest: doc.digest, reserved, template_exempt: entry.name === "_template.md",
        frontmatter_error: frontmatterError, ...values, links: foundLinks });
      for (const link of foundLinks) {
        if (link.finding) finding(String(link.finding), path, "error", "project", "HTML link found; apply is blocked");
      }
      if (!reserved && active.has("okf-type-required")) {
        if (frontmatterError) finding("okf-frontmatter-invalid", path, "error", "okf-v0.2", `Frontmatter error: ${frontmatterError}`);
        else if (!fields.type?.length) finding("okf-type-missing", path, "error", "okf-v0.2", "Non-empty type field is required");
      }
    }
    for (const subdir of subdirs) walk(pathFor(subdir.name));
  }
  walk("");
  if (!files.some(file => file.path === "log.md")) finding("missing-root-log", "log.md", advisory, "project", "Root log.md is missing");
  for (const path of missingIndexes) finding("missing-index", path, advisory, "project", "Meaningful directory has no index.md");
  for (const d of inspectIndexShape(root)) finding(d.code, d.path, d.severity, "curator-directory-index", d.message);
  return finish(findings.some(item => item.severity === "error") ? 2 : 0);
}

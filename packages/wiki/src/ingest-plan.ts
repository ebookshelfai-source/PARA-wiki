import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { atomicFile } from "./atomic-file.js";
import { compare, digest, linesOf, lower, readDocument } from "./bundle.js";
import { stableJson } from "./canonical.js";
import { readCompatibility } from "./compatibility.js";
import { activeSource, body, inbox, labelText, links, listPaths, readText, relativeUrl, replaceLinks, resolveLink,
  rewritten, safePath } from "./ingest-graph.js";
import { validateBundle } from "./validate.js";

export const schema = "curator-ingest/1";
const maxFile = 1024 * 1024;

type Json = Record<string, unknown>;
type Changes = Record<string, string | null>;
interface Promotion { source: string; target: string; archive: string; source_digest: string }
export interface Asset extends Promotion { bytes: number }

export function object(value: unknown, name: string): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Json;
}

export function required(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} must be a nonempty string`);
  return value;
}

function array(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be a list`);
  return value;
}

function projectBase(root: string) {
  const parent = dirname(root);
  return basename(root) === "knowledge" && basename(parent) === "docs" ? dirname(parent) : parent;
}

function rulesPath(root: string) {
  return join(projectBase(root), "curation-rules.md");
}

export function localState(root: string) {
  return join(projectBase(root), ".wiki", basename(root));
}

function resolvedPath(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(resolvedPath(parent), basename(path));
}

export function artifact(root: string, value: string) {
  const path = resolve(value);
  const target = resolvedPath(path);
  const captured = inbox(root);
  if (target === resolvedPath(rulesPath(root)) || [root, captured].some(base =>
    base && (target === base || target.startsWith(base + sep)))) throw new Error("Store artifacts outside the bundle, inbox, and active rules.");
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Artifact file may not be a symlink");
  if (target.split(sep).includes(".git")) throw new Error("Artifacts must be outside Git internals");
  return path;
}

export function readJson(root: string, path: string) {
  const file = artifact(root, path);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 32 * maxFile) throw new Error("Expected a regular JSON artifact within 32 MiB");
  return object(JSON.parse(readFileSync(file, "utf8")), "JSON artifact");
}

export function writeArtifact(path: string, value: string, replace = false) {
  mkdirSync(dirname(path), { recursive: true });
  atomicFile(path, value, 0o600, replace);
}

export function writeJson(path: string, value: unknown, replace = false) {
  writeArtifact(path, JSON.stringify(value, null, 2) + "\n", replace);
}

export function readAsset(root: string, path: string) {
  const file = safePath(root, path);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 64 * maxFile) throw new Error(`Expected a regular attachment within 64 MiB: ${path}`);
  return readFileSync(file);
}

export function snapshot(root: string, tracked: string[] = []) {
  const { paths, excluded } = listPaths(root, true);
  const docs: Record<string, string> = Object.create(null);
  for (const path of paths) if (/\.md$/iu.test(path)) docs[path] = readText(root, path);
  const assets = Object.fromEntries([...new Set(tracked)].sort(compare).map(path => [path, digest(readAsset(root, path))]));
  const documents = Object.fromEntries(Object.entries(docs).map(([path, text]) => [path, digest(text)]));
  const inventory = { files: paths, excluded, documents };
  const state = digest(stableJson({ ...inventory, assets }));
  return { docs, files: new Set(paths), state, assets,
    baseline: tracked.length ? digest(stableJson({ ...inventory, assets: {} })) : state };
}

export function requireContract(root: string) {
  if (!readCompatibility(root).compatible) throw new Error("Knowledge contract mismatch; use check-compatibility for details");
}

export function draft(root: string, sources: string[]) {
  requireContract(root);
  if (!sources.length || new Set(sources).size !== sources.length) throw new Error("Select one or more distinct inbox source paths");
  const items = sources.map(source => {
    if (!activeSource(source)) throw new Error(`Not an active inbox note: ${source}`);
    return { source, source_digest: digest(readText(root, source)), decision: "pending" };
  });
  const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
  return { schema, id: "ingest-" + randomUUID().replaceAll("-", "").slice(0, 12), bundle_root: root,
    archive_month: today.slice(0, 7), read_set: Object.fromEntries(["index.md", "log.md"].map(path => [path, digest(readText(root, path))])),
    indexes: [], items };
}

export function directionContext(root: string, target = "") {
  const targetDir = target.trim().replace(/^\/+|\/+$/gu, "");
  const start = targetDir ? safePath(root, targetDir) : root;
  const paths: { kind: string; path: string; digest: string; headings: string[]; excerpt: string }[] = [];
  function add(file: string, path: string, kind: string) {
    try {
      const data = readDocument(dirname(file), basename(file));
      const headings = linesOf(data.text).filter(line => line.trim().startsWith("#")).slice(0, 10)
        .map(line => line.replace(/^#+/u, "").trim());
      const raw = data.text.trim();
      paths.push({ kind, path, digest: data.digest, headings, excerpt: raw.length <= 1200 ? raw : raw.slice(0, 1197) + "..." });
      return true;
    } catch { return false; }
  }
  for (const [name, kind] of [["overview.md", "overview"], ["directory-context.md", "directory_context"], ["bundle-guide.md", "bundle_guide"]]) {
    for (let current = start; current === root || current.startsWith(root + sep); current = dirname(current)) {
      const file = join(current, name);
      if (add(file, relative(root, file).split(sep).join("/"), kind)) break;
    }
  }
  const rule = rulesPath(root);
  add(rule, rule, "curation_rules");
  return { target_dir: targetDir, sources: paths };
}

export function rulesContext(root: string, applied: unknown = []) {
  const path = rulesPath(root);
  const file = lstatSync(path, { throwIfNoEntry: false }) ? readDocument(dirname(path), basename(path)) : null;
  const ids = new Set([...((file?.text ?? "").matchAll(/^### (KR-\d+)\b/gmu))].map(match => match[1]));
  for (const raw of array(applied, "applied_rules")) {
    const rule = object(raw, "applied rule");
    if (!ids.has(required(rule.id, "rule.id"))) throw new Error("Applied rule needs an existing KR-id");
    required(rule.reason, "rule.reason");
  }
  return { path, digest: file?.digest ?? null, applied };
}

function canonicalPath(root: string, value: unknown, index = false) {
  const path = required(value, "target path");
  safePath(root, path);
  const [purpose, ...parts] = path.split("/");
  const [min, max] = purpose === "resource" ? [2, 3] : [1, 2];
  if (!["area", "project", "resource"].includes(purpose) || parts.length < min || parts.length > max || !path.endsWith(".md") ||
      (index ? posix.basename(path) !== "index.md" : ["index.md", "log.md"].includes(posix.basename(path)))) {
    throw new Error(`Invalid canonical destination: ${path}`);
  }
  return path;
}

const alias = (path: string) => lower(path.normalize("NFC"));
const append = (root: string, text: string, index: string, target: string, title: string, description: string, draftNote = false) =>
  text.trimEnd() + `\n- [${labelText(title)}](${relativeUrl(root, index, target)})` +
  (draftNote ? " — 검토 대기" : "") + (description ? " - " + description.replaceAll("\n", " ") : "") + "\n";

function serialize(meta: Json, content: string) {
  const scalar = (value: string) => !value.includes("'") ? "'" + value + "'" :
    !value.includes('"') ? '"' + value + '"' : JSON.stringify(value);
  const lines = ["---"];
  for (const [key, value] of Object.entries(meta)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) throw new Error(`Invalid frontmatter key: ${key}`);
    const list = Array.isArray(value) ? value : [value];
    if (!list.length || list.some(item => typeof item !== "string" || /[\r\n\0]/u.test(item))) {
      throw new Error(`Metadata ${key} must contain flat scalar values`);
    }
    if (Array.isArray(value)) lines.push(key + ":", ...list.map(item => "  - " + scalar(item)));
    else lines.push(key + ": " + scalar(list[0]));
  }
  return [...lines, "---", "", content.trim(), ""].join("\n");
}

function evidencePaths(raw: unknown, docs: Record<string, string>, readSet: Json, source: string) {
  const seen = new Set<string>();
  for (const rawEntry of array(raw, "evidence")) {
    const entry = object(rawEntry, "evidence entry");
    const path = required(entry.path, "evidence.path");
    const quote = required(entry.quote, "evidence.quote");
    if (docs[path] === undefined || readSet[path] !== digest(docs[path]) || !body(docs[path]).includes(quote)) {
      throw new Error(`Evidence must be a quote from a freshly read document body: ${path}`);
    }
    seen.add(path);
  }
  if (!seen.has(source)) throw new Error(`Evidence must cite the source body: ${source}`);
  return seen;
}

export function approvalId(preview: Json) {
  const projection = { ...preview };
  delete projection.approval_id;
  return digest(stableJson(projection));
}

export function buildPlan(root: string, plan: Json) {
  requireContract(root);
  if (plan.schema !== schema || plan.bundle_root !== root) throw new Error("Plan schema or bundle_root mismatch");
  const id = required(plan.id, "plan id");
  const month = required(plan.archive_month, "archive_month");
  if (!/^[A-Za-z0-9_-]{1,80}$/u.test(id) || !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month)) throw new Error("Invalid plan id or archive month");
  const { docs, files, state: initialState } = snapshot(root);
  const readSet = object(plan.read_set, "read_set");
  for (const [path, hash] of Object.entries(readSet)) {
    safePath(root, path);
    if (docs[path] === undefined || digest(docs[path]) !== hash) throw new Error(`Stale or missing read context: ${path}`);
  }
  for (const path of ["index.md", "log.md"]) if (!Object.hasOwn(readSet, path)) throw new Error(`Read ${path} before writing a plan`);
  const items = array(plan.items, "items").map(item => object(item, "item"));
  if (!items.length) throw new Error("items must be a nonempty list");
  const newIndexes = new Map<string, Json>();
  const changes: Changes = Object.create(null);
  const mapping = new Map<string, string>();
  const occupied = new Set([...files].map(alias));
  const seen = new Set<string>();
  const promoted: Promotion[] = [];
  const deferred: { source: string; reason: string }[] = [];
  const assets: Asset[] = [];
  const binaries = new Map<string, Buffer>();
  const sources = new Set<string>();
  const archivePath = (source: string) => `inbox/_processed/${month}/${id}/${source.slice(6)}`;
  function reserve(path: string) {
    if (occupied.has(alias(path)) || lstatSync(safePath(root, path), { throwIfNoEntry: false })) {
      throw new Error(`Destination exists or collides: ${path}`);
    }
    occupied.add(alias(path));
  }
  for (const raw of array(plan.indexes ?? [], "indexes")) {
    const index = object(raw, "index");
    const path = canonicalPath(root, index.path, true);
    reserve(path);
    const title = required(index.title, "index.title");
    required(index.description, "index.description");
    if (!array(index.tags, "index.tags").length) throw new Error("Index tags are required");
    newIndexes.set(path, index);
    changes[path] = `# ${title}\n\n## 문서\n`;
  }
  for (const item of items) {
    const source = required(item.source, "source");
    const sourceDigest = required(item.source_digest, "source_digest");
    if (!activeSource(source) || seen.has(source)) throw new Error(`Invalid or duplicated inbox source: ${source}`);
    seen.add(source);
    if (docs[source] === undefined || digest(docs[source]) !== sourceDigest) throw new Error(`Stale or missing source: ${source}`);
    if (item.decision === "defer") {
      deferred.push({ source, reason: required(item.reason, "defer.reason") });
      continue;
    }
    if (item.decision !== "promote") throw new Error(`Decide promote or defer for ${source}`);
    const target = canonicalPath(root, item.target);
    reserve(target);
    const meta = object(item.metadata, "metadata");
    for (const key of ["title", "description", "type"]) required(meta[key], "metadata." + key);
    if (!["draft", "stable"].includes(String(meta.status)) || !array(meta.tags, "metadata.tags").length) {
      throw new Error("Choose draft or stable and supply metadata tags");
    }
    const content = required(item.body, "body");
    if (content.trimStart().startsWith("---") || Buffer.byteLength(content) > maxFile) throw new Error("Invalid canonical body");
    const assessment = object(item.assessment, "assessment");
    if (assessment.purpose !== target.split("/")[0]) throw new Error("assessment.purpose must match the destination");
    for (const key of ["rationale", "alternative", "relations_review"]) required(assessment[key], "assessment." + key);
    const review = object(item.review, "review");
    if (review.verdict !== "ready") throw new Error("Semantic review must be ready");
    required(review.reason, "review.reason");
    if (readSet[source] !== sourceDigest) throw new Error(`Read the whole source and add its digest to read_set: ${source}`);
    evidencePaths(item.evidence, docs, readSet, source);
    const index = posix.join(posix.dirname(target), "index.md");
    if (!newIndexes.has(index) && (docs[index] === undefined || !Object.hasOwn(readSet, index))) {
      throw new Error(`Read or propose the target index: ${index}`);
    }
    const archive = archivePath(source);
    reserve(archive);
    const attachmentPaths = new Set(links(docs[source]).flatMap(link => {
      const resolved = resolveLink(source, link, files, root);
      return resolved.status === "resolved" && resolved.target.startsWith("inbox/") && !/\.md$/iu.test(resolved.target)
        ? [resolved.target] : [];
    }));
    for (const raw of array(item.assets ?? [], "assets")) {
      const asset = object(raw, "asset");
      const path = required(asset.source, "asset.source");
      if (!attachmentPaths.delete(path) || sources.has(path)) throw new Error(`Attachment is duplicate or not linked: ${path}`);
      const bytes = readAsset(root, path);
      const revision = required(asset.source_digest, "asset.source_digest");
      if (digest(bytes) !== revision) throw new Error(`Stale attachment: ${path}`);
      const destination = required(asset.target, "asset.target");
      if (!destination.startsWith("resource/assets/") || /\.md$/iu.test(destination) ||
          ["index.md", "log.md"].includes(posix.basename(destination))) throw new Error("Invalid attachment destination");
      const preserved = archivePath(path);
      reserve(destination);
      reserve(preserved);
      binaries.set(destination, bytes);
      binaries.set(preserved, bytes);
      sources.add(path);
      mapping.set(path, destination);
      assets.push({ source: path, target: destination, archive: preserved, source_digest: revision, bytes: bytes.length });
    }
    if (attachmentPaths.size) throw new Error(`Select every local attachment or defer: ${[...attachmentPaths].sort(compare).join(", ")}`);
    mapping.set(source, target);
    promoted.push({ source, target, archive, source_digest: sourceDigest });
  }
  for (const [path, index] of [...newIndexes].sort(([a], [b]) => a.split("/").length - b.split("/").length)) {
    const dir = posix.dirname(path);
    const parent = posix.join(posix.dirname(dir), "index.md");
    if (!newIndexes.has(parent) && !Object.hasOwn(readSet, parent)) throw new Error(`Read the parent index: ${parent}`);
    const members = promoted.filter(move => posix.dirname(move.target) === dir);
    const hasChildren = [...newIndexes.keys()].some(other => posix.dirname(posix.dirname(other)) === dir);
    if (!members.length && !hasChildren) throw new Error(`Do not create an empty index: ${path}`);
    if (path.split("/").length === 3) {
      if (path.startsWith("project/")) {
        if (!members.some(item => item.target === posix.join(dir, "overview.md"))) throw new Error("A new project needs a source-grounded overview.md");
      } else if (members.length < 3) throw new Error("A new topic folder needs at least 3 notes");
    }
    changes[parent] = append(root, changes[parent] ?? docs[parent], parent, path, String(index.title), String(index.description));
  }
  const notes = new Map(items.map(item => [item.source, item]));
  for (const move of promoted) {
    const { source, target, archive } = move;
    const item = notes.get(source)!;
    let content = replaceLinks(String(item.body), link => {
      const resolved = resolveLink(source, link, files, root);
      if (resolved.status === "external" || resolved.status === "fragment") return undefined;
      if (resolved.status !== "resolved") throw new Error(`Invalid link in ${source}: ${link.raw} (${resolved.status})`);
      return rewritten(root, link, target, mapping.get(resolved.target) ?? resolved.target, resolved);
    });
    const relations = array(item.relations ?? [], "relations");
    if (relations.length) content = content.trimEnd() + "\n\n## 관련 지식\n\n";
    const endpoints = new Set<string>();
    for (const raw of relations) {
      const relation = object(raw, "relation");
      const other = required(relation.target, "relation.target");
      safePath(root, other);
      const original = promoted.find(entry => entry.target === other)?.source ?? other;
      if (other === target || endpoints.has(other) || other.startsWith("inbox/") || docs[original] === undefined ||
          !other.endsWith(".md") || !["explicit", "inferred"].includes(String(relation.kind))) throw new Error(`Invalid relationship: ${other}`);
      endpoints.add(other);
      if (!evidencePaths(relation.evidence, docs, readSet, source).has(original)) throw new Error(`Cite both relationship endpoints: ${other}`);
      content += `- [${labelText(required(relation.label, "relation.label"))}](${relativeUrl(root, target, other)}) — ${required(relation.reason, "relation.reason")}\n`;
    }
    const meta = { ...object(item.metadata, "metadata") };
    const refs = meta.sources ?? [];
    const provenance = [relativeUrl(root, target, archive)];
    for (const input of typeof refs === "string" ? [refs] : array(refs, "metadata.sources")) {
      const raw = required(input, "source ref");
      const resolved = resolveLink(source, { kind: "markdown", raw }, files, root);
      if (resolved.status === "external") provenance.push(raw);
      else if (resolved.status === "resolved") provenance.push(relativeUrl(root, target, mapping.get(resolved.target) ?? resolved.target, resolved.fragment));
      else throw new Error(`Unresolvable additional source: ${raw}`);
    }
    meta.sources = [...new Set(provenance)];
    meta.source_id = move.source_digest;
    changes[target] = serialize(meta, content);
    if (Buffer.byteLength(changes[target]) > maxFile) throw new Error(`Canonical note exceeds 1 MiB: ${target}`);
    changes[archive] = docs[source];
    changes[source] = null;
    const index = posix.join(posix.dirname(target), "index.md");
    changes[index] = append(root, changes[index] ?? docs[index], index, target, String(meta.title), String(meta.description), meta.status === "draft");
  }
  const referenceUpdates: string[] = [];
  for (const [path, text] of Object.entries(docs)) {
    if (mapping.has(path) || path.startsWith("inbox/_processed/")) continue;
    const before = changes[path] ?? text;
    const revised = replaceLinks(before, link => {
      const resolved = resolveLink(path, link, files, root);
      if (resolved.status === "ambiguous" && resolved.candidates.some(candidate => mapping.has(candidate))) {
        throw new Error(`Ambiguous inbound link in ${path}: ${link.raw}`);
      }
      if (resolved.status !== "resolved") return undefined;
      const updated = mapping.get(resolved.target);
      return updated ? rewritten(root, link, path, updated, resolved) : undefined;
    });
    if (revised !== before) { changes[path] = revised; referenceUpdates.push(path); }
  }
  if (promoted.length) changes["log.md"] = (changes["log.md"] ?? docs["log.md"]).trimEnd() +
    `\n\n- ${month}: ingest \`${id}\` — ${promoted.length}건 반영, ${deferred.length}건 보류. 의미 판단 근거와 적용 기록은 해당 계획과 적용 영수증 참조.\n`;
  const final = { ...docs, ...changes };
  const present = new Set([...files, ...Object.keys(changes), ...binaries.keys()]);
  for (const [path, text] of Object.entries(changes)) if (text === null) present.delete(path);
  for (const source of sources) present.delete(source);
  for (const move of promoted) {
    for (const link of links(final[move.target]!)) {
      const resolved = resolveLink(move.target, link, present, root);
      if (!["resolved", "external", "fragment"].includes(resolved.status)) throw new Error(`Invalid canonical link: ${move.target}: ${link.raw}`);
    }
  }
  const temporary = mkdtempSync(join(tmpdir(), "wiki-ingest-preview-"));
  let checked;
  try {
    const stage = join(temporary, "docs", "knowledge");
    mkdirSync(stage, { recursive: true });
    mkdirSync(join(dirname(stage), "inbox"));
    for (const [path, content] of [...Object.entries(final), ...binaries]) {
      if (content !== null) {
        const destination = safePath(stage, path);
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, content);
      }
    }
    checked = validateBundle(stage, true);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
  for (const [path, text] of Object.entries(changes)) if (docs[path] === text) delete changes[path];
  const documentChanges = promoted.map(move => {
    const item = notes.get(move.source)!;
    const finalText = changes[move.target]!;
    return { source: move.source, target: move.target, metadata: item.metadata, final_document: finalText,
      headings: linesOf(body(finalText)).filter(line => /^#{1,6} .+$/u.test(line)),
      links: links(finalText).map(link => ({ kind: link.kind, target: link.raw })),
      placement_reason: object(item.assessment, "assessment").rationale };
  });
  const diff = Object.entries(changes).sort(([a], [b]) => compare(a, b)).filter(([path]) => !path.startsWith("inbox/_processed/"))
    .map(([path, text]) => {
      const old = docs[path] ? linesOf(docs[path]) : [];
      const updated = text ? linesOf(text) : [];
      return [`--- a/${path}`, `+++ b/${path}`, `@@ -${old.length ? 1 : 0},${old.length} +${updated.length ? 1 : 0},${updated.length} @@`,
        ...old.map(line => "-" + line), ...updated.map(line => "+" + line), ""].join("\n");
    }).join("\n");
  const current = snapshot(root, [...sources]);
  if (current.baseline !== initialState || assets.some(asset => current.assets[asset.source] !== asset.source_digest)) {
    throw new Error("Bundle changed while building the ingest preview");
  }
  const preview = { schema, bundle_root: root, plan_id: id, plan_digest: digest(stableJson(plan)),
    state_digest: current.state, change_digest: digest(stableJson({ documents: changes,
      assets: Object.fromEntries([...binaries].map(([path, bytes]) => [path, { digest: digest(bytes), bytes: bytes.length }])),
      asset_deletes: [...sources].sort(compare) })),
    promoted, deferred, assets, reference_updates: referenceUpdates.sort(compare),
    changed_paths: [...new Set([...Object.keys(changes), ...binaries.keys(), ...sources])].sort(compare),
    diff, structural_validation: checked, semantic_review: "agent-recorded, not independently proven by structural validation",
    apply_ready: checked.ok, review: { documents: documentChanges,
      index_changes: Object.fromEntries(Object.entries(changes).filter(([path]) => posix.basename(path) === "index.md")),
      existing_document_changes: Object.fromEntries(Object.entries(changes).filter(([path, text]) =>
        text !== null && !promoted.some(move => move.target === path) && posix.basename(path) !== "index.md" && !path.startsWith("inbox/_processed/"))),
      removed_sources: Object.keys(changes).filter(path => changes[path] === null) },
    rules_context: rulesContext(root, plan.applied_rules ?? []), requires_confirmation: true };
  return { preview: { ...preview, approval_id: approvalId(preview) }, changes, binaries };
}

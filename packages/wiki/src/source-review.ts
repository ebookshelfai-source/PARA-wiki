import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { atomicFile } from "./atomic-file.js";
import { bundleRoot, compare, digest, readDocument, scanBundle, sourceRef } from "./bundle.js";
import { artifact, localState } from "./ingest-plan.js";
import { parseFrontmatterStrict } from "./validate.js";

interface Reference {
  doc_path: string;
  doc_digest: string;
  raw_ref: string;
  locator: Record<string, string>;
}
interface Source {
  source_identity: string;
  path: string;
  revision_digest: string;
  origin: "inbox" | "declared";
  change_status: "new" | "unchanged" | "renamed" | "modified" | "missing";
  previous_paths: string[];
  previous_revisions: { digest: string; replaced_at: string }[];
  referenced_by: Reference[];
  created_at: string;
  updated_at: string;
}

type Status = "open" | "resolved" | "dismissed";
interface Candidate {
  kind: string;
  target: string;
  source_identity: string | null;
  evidence: Record<string, unknown>;
  input_digest: string;
}
interface Review extends Candidate {
  review_id: string;
  status: Status;
  created_at: string;
  updated_at: string;
  note: string | null;
}

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/u, "+00:00");
const stableId = (prefix: string, ...parts: string[]) => prefix + "_" + digest(parts.join("\0")).slice(7, 19);

function sortedJson(value: unknown, ascii = false): string {
  if (Array.isArray(value)) return "[" + value.map(item => sortedJson(item, ascii)).join(", ") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).sort(([a], [b]) => compare(a, b))
      .map(([key, item]) => sortedJson(key, ascii) + ": " + sortedJson(item, ascii)).join(", ") + "}";
  }
  const text = JSON.stringify(value);
  return ascii ? text.replace(/[^\x00-\x7f]/gu, character =>
    character.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join("")) : text;
}

function derivedPaths(root: string, registry?: string, review?: string) {
  const derived = localState(root);
  return { registry: resolve(registry ?? join(derived, "source-registry.json")),
    review: resolve(review ?? join(derived, "review-queue.json")) };
}

function derivedTarget(root: string, file: string) {
  const path = artifact(root, file);
  if (path.split(/[\\/]/u).includes(".git")) throw new Error("Derived files must be outside Git internals");
  return path;
}

function readStore<T>(path: string, key: string, root: string): Record<string, T> {
  if (!lstatSync(path, { throwIfNoEntry: false })) return Object.create(null);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  if (stored.schema_version !== 1 || !stored[key] || typeof stored[key] !== "object" || Array.isArray(stored[key]) ||
      (stored.bundle_root && stored.bundle_root !== root)) {
    throw new Error(`Incompatible derived state: ${path}`);
  }
  return Object.assign(Object.create(null), stored[key]);
}

function save(root: string, path: string, key: string, data: object, now: string) {
  derivedTarget(root, path);
  mkdirSync(dirname(path), { recursive: true });
  atomicFile(path, JSON.stringify({ schema_version: 1, bundle_root: root, updated_at: now, [key]: data }, null, 2) + "\n",
    0o600, !!lstatSync(path, { throwIfNoEntry: false }));
}

function resolveSource(path: string, raw: string, files: Set<string>, sibling: boolean) {
  let value = raw.split(/[?#]/u, 1)[0];
  try { value = decodeURIComponent(value); } catch {}
  let local = posix.normalize(posix.join(posix.dirname(path), value));
  if (sibling && local.startsWith("../inbox/")) local = local.slice(3);
  const matches = [local, local + ".md"].filter(candidate => files.has(candidate));
  if (matches.length === 1 && !value.startsWith("/") && !value.includes("\\")) return matches[0];
  return [raw, "inbox/" + raw.replace(/^\/+/, "")].find(candidate => files.has(candidate));
}

function scanSources(root: string, registry: string) {
  const records = readStore<Source>(registry, "sources", root);
  const scanned = scanBundle(root);
  const paths = [...scanned.files.keys()].sort(compare);
  const pathSet = new Set(paths);
  const found = new Map<string, Pick<Source, "revision_digest" | "origin">>();
  const refs: (Reference & { source_path: string; status: "resolved" | "external" | "unresolvable" })[] = [];
  const readDigest = (path: string) => {
    const file = scanned.files.get(path);
    if (!file) return null;
    const target = join(file.base, file.relative);
    if (realpathSync(target) !== target || !lstatSync(target).isFile()) return null;
    return digest(readFileSync(target));
  };
  const discover = (path: string, origin: Source["origin"]) => {
    if (!found.has(path)) {
      const revision = readDigest(path);
      if (revision) found.set(path, { revision_digest: revision, origin });
    }
  };
  for (const path of paths) {
    if (path.startsWith("inbox/") && /\.md$/iu.test(path)) discover(path, "inbox");
  }
  for (const path of paths) {
    if (path.startsWith("inbox/") || !/\.md$/iu.test(path)) continue;
    const entry = scanned.files.get(path)!;
    let document;
    try { document = readDocument(entry.base, entry.relative); } catch { continue; }
    const rawSources = parseFrontmatterStrict(document.text).fields?.sources ?? [];
    for (const value of typeof rawSources === "string" ? [rawSources] : rawSources) {
      const parsed = sourceRef(value);
      const external = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(parsed.path);
      const resolved = external ? undefined : resolveSource(path, parsed.path, pathSet, scanned.sibling);
      if (resolved) discover(resolved, "declared");
      refs.push({ doc_path: path, doc_digest: document.digest, source_path: resolved ?? parsed.path,
        raw_ref: parsed.raw, locator: parsed.locator, status: resolved ? "resolved" : external ? "external" : "unresolvable" });
    }
  }
  const now = nowIso();
  const ids = new Map(Object.entries(records).map(([id, record]) => [record.path, id]));
  const newPaths = new Set([...found.keys()].filter(path => !ids.has(path)));
  const modified = new Set<string>();
  const missing = new Set<string>();
  let renamed = 0;
  let added = 0;
  for (const [id, source] of Object.entries(records)) {
    if (pathSet.has(source.path)) continue;
    const replacement = [...newPaths].find(path => found.get(path)?.revision_digest === source.revision_digest);
    if (replacement) {
      newPaths.delete(replacement);
      if (!source.previous_paths.includes(source.path)) source.previous_paths.push(source.path);
      source.path = replacement;
      source.change_status = "renamed";
      ids.set(replacement, id);
      renamed++;
    } else {
      source.change_status = "missing";
      missing.add(id);
    }
    source.updated_at = now;
  }
  for (const [path, info] of found) {
    const id = ids.get(path);
    if (!id) {
      let next = stableId("src", path, info.revision_digest, String(Object.keys(records).length));
      while (Object.hasOwn(records, next)) next = stableId("src", path, info.revision_digest, next);
      records[next] = { source_identity: next, path, ...info, change_status: "new", previous_paths: [],
        previous_revisions: [], referenced_by: [], created_at: now, updated_at: now };
      ids.set(path, next);
      added++;
      continue;
    }
    const record = records[id];
    if (record.revision_digest !== info.revision_digest) {
      record.previous_revisions.push({ digest: record.revision_digest, replaced_at: now });
      record.revision_digest = info.revision_digest;
      record.change_status = "modified";
      modified.add(id);
    } else if (record.change_status !== "renamed") record.change_status = "unchanged";
    record.updated_at = now;
  }
  for (const record of Object.values(records)) record.referenced_by = [];
  for (const { source_path, status, ...ref } of refs) {
    const id = ids.get(source_path);
    if (status === "resolved" && id) records[id].referenced_by.push(ref);
  }
  const impacted = new Set([...modified, ...missing].flatMap(id => records[id].referenced_by.map(ref => ref.doc_path)));
  save(root, registry, "sources", records, now);
  return { records, summary: { registry_path: registry, total_sources: Object.keys(records).length, new: added,
    modified: modified.size, renamed, missing: missing.size, impacted_documents: [...impacted].sort(compare),
    unresolvable_references: refs.filter(ref => ref.status === "unresolvable"), excluded: scanned.excluded } };
}

export function sources(project: string, registryPath?: string) {
  const root = bundleRoot(project);
  const registry = derivedTarget(root, derivedPaths(root, registryPath).registry);
  return { ok: true, code: 0, action: "sources", ...scanSources(root, registry).summary };
}

interface ReviewOptions {
  project: string;
  registry?: string;
  reviewFile?: string;
  findings?: string;
  proposedFindings?: Partial<Candidate>[];
  setStatus?: string;
  reviewId?: string;
  note?: string;
}

export function review(options: ReviewOptions) {
  const root = bundleRoot(options.project);
  const paths = derivedPaths(root, options.registry, options.reviewFile);
  const path = derivedTarget(root, paths.review);
  const now = nowIso();
  const items = readStore<Review>(path, "items", root);
  if (options.setStatus !== undefined) {
    const status = options.setStatus;
    if (status !== "open" && status !== "resolved" && status !== "dismissed") throw new Error("Invalid review status");
    if (!options.reviewId || !items[options.reviewId]) throw new Error(`Unknown review_id: ${options.reviewId ?? ""}`);
    const item = items[options.reviewId];
    item.status = status;
    item.updated_at = now;
    if (options.note !== undefined) item.note = options.note;
    save(root, path, "items", items, now);
    return { ok: true, code: 0, action: "review-set-status", review_path: path, item };
  }
  const candidates: Candidate[] = [];
  if (options.findings || options.proposedFindings) {
    const loaded = options.findings ? JSON.parse(readFileSync(options.findings, "utf8")) : options.proposedFindings;
    const findings: Partial<Candidate>[] = Array.isArray(loaded) ? loaded : loaded?.findings;
    if (!Array.isArray(findings)) throw new Error("Expected a findings list");
    for (const finding of findings) {
      const kind = finding.kind ?? "conflict";
      const target = finding.target ?? "";
      const evidence = finding.evidence ?? {};
      candidates.push({ kind, target, evidence, source_identity: finding.source_identity ?? null,
        input_digest: finding.input_digest || digest(`${kind}:${target}:${sortedJson(evidence)}`) });
    }
  }
  const registry = derivedTarget(root, paths.registry);
  if (registry === path) throw new Error("Review queue and registry paths must be distinct");
  const { records, summary } = scanSources(root, registry);
  for (const [id, record] of Object.entries(records)) {
    const active = Object.values(items).some(item => item.kind === "source_modified" &&
      item.source_identity === id && item.status !== "resolved");
    if (record.change_status !== "modified" && record.change_status !== "missing" &&
        !(record.change_status === "unchanged" && active)) continue;
    const status = record.change_status === "missing" ? "missing" : "modified";
    const evidence = { source_path: record.path, revision_digest: record.revision_digest, status };
    const input = `${id}:${status}:${record.revision_digest}`;
    const candidate = { kind: "source_" + status, source_identity: id };
    if (!record.referenced_by.length) {
      candidates.push({ ...candidate, evidence, target: record.path, input_digest: digest(input) });
    }
    for (const ref of record.referenced_by) {
      candidates.push({ ...candidate, target: ref.doc_path, evidence: { ...evidence, raw_ref: ref.raw_ref, locator: ref.locator },
        input_digest: digest(`${ref.doc_path}:${ref.doc_digest}:${input}`) });
    }
  }
  for (const ref of summary.unresolvable_references) {
    candidates.push({ kind: "source_unresolvable", target: ref.doc_path, source_identity: null,
      evidence: { raw_ref: ref.raw_ref, source_path: ref.source_path },
      input_digest: digest(`${ref.doc_path}:${ref.doc_digest}:${ref.raw_ref}`) });
  }
  const seen = new Set<string>();
  let opened = 0;
  let reopened = 0;
  let dismissed = 0;
  let autoResolved = 0;
  for (const candidate of candidates) {
    const evidence = candidate.evidence;
    const key = candidate.kind === "conflict" && evidence.conflict_type
      ? `${evidence.conflict_type}:${evidence.unit || ""}` : evidence.raw_ref || evidence.source_path || sortedJson(evidence, true);
    const id = stableId("rev", candidate.kind, candidate.target, candidate.source_identity ?? "", String(key));
    seen.add(id);
    const existing = items[id];
    if (!existing) {
      items[id] = { ...candidate, review_id: id, status: "open", created_at: now, updated_at: now, note: null };
      opened++;
    } else if (existing.input_digest !== candidate.input_digest) {
      Object.assign(existing, { evidence, input_digest: candidate.input_digest, updated_at: now });
      if (existing.status !== "open") {
        existing.status = "open";
        reopened++;
      }
    } else if (existing.status === "dismissed") dismissed++;
  }
  const byStatus = { open: 0, resolved: 0, dismissed: 0 };
  for (const item of Object.values(items)) {
    if (!seen.has(item.review_id) && item.status === "open" && item.kind.startsWith("source_")) {
      item.status = "resolved";
      item.updated_at = now;
      autoResolved++;
    }
    byStatus[item.status]++;
  }
  save(root, path, "items", items, now);
  const ordered = Object.values(items).sort((a, b) => Number(b.status === "open") - Number(a.status === "open") ||
    compare(a.kind, b.kind) || compare(a.target, b.target));
  return { ok: true, code: 0, action: "review", review_path: path, registry_path: registry,
    total_items: ordered.length, opened, reopened, kept_dismissed: dismissed,
    auto_resolved: autoResolved, by_status: byStatus, items: ordered };
}

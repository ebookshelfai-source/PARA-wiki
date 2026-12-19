import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { atomicFile } from "./atomic-file.js";
import { bundleRoot, compare, digest, readDocument } from "./bundle.js";
import { stableJson } from "./canonical.js";
import { readCompatibility } from "./compatibility.js";
import { git } from "./git.js";
import { artifact as planArtifact } from "./ingest-plan.js";
import { inspect, type FileRecord } from "./inspect.js";

const policyVersion = "okf-project-policy/1";
const hash = (value: unknown) => digest(stableJson(value));
const tokens = (value: string) => new Set(value.toLowerCase().normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []);
const tagText = (record: FileRecord) => Array.isArray(record.tags) ? record.tags.join(" ") : "";
const linkText = (record: FileRecord) => (record.links ?? []).flatMap(link =>
  link.internal && typeof link.bundle_path === "string" ? [link.bundle_path] : []).join(" ");
function similarity(a: Set<string>, b: Set<string>) {
  const union = new Set([...a, ...b]).size;
  return union ? [...a].filter(token => b.has(token)).length / union : 0;
}

interface Move {
  id: string;
  source: string;
  source_digest: string | null;
  destination: string | null;
  approved: boolean;
  item_digest: string;
  confidence: string;
  evidence: string[];
  reason: string;
}

function itemDigest(item: Move) {
  return hash({ confidence: item.confidence, destination: item.destination, evidence: item.evidence,
    id: item.id, policy_version: policyVersion, reason: item.reason, schema_version: 1,
    source: item.source, source_digest: item.source_digest });
}

function identity(root: string) {
  let directory = root;
  while (directory !== dirname(directory) && !existsSync(join(directory, ".git"))) directory = dirname(directory);
  const get = (...args: string[]) => {
    const result = git(directory, "rev-parse", ...args);
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const head = get("HEAD");
  const common = get("--git-common-dir");
  return { target_git_common_dir_identity: common ? digest(common) : null, target_head: head ? `git:${head}` : null,
    target_repo_identity: hash({ head, path: root }) };
}

function inventory(files: FileRecord[]) {
  return hash(files.map(file => ({ digest: file.digest ?? null, path: file.path, reserved: file.reserved,
    tags: file.tags ?? null, title: file.title ?? null, type: file.type ?? null })).sort((a, b) => compare(a.path, b.path)));
}

function generate(root: string, files: FileRecord[], artifact: string) {
  const folders = new Map<string, FileRecord[]>();
  for (const file of files) {
    const folder = posix.dirname(file.path);
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder)!.push(file);
  }
  const folderTokens = [...folders].sort(([a], [b]) => compare(a, b)).map(([path, records]) => {
    const docs = records.filter(file => !file.reserved);
    return { path, names: new Set(records.map(file => posix.basename(file.path))), pathTokens: tokens(path),
      title: tokens(docs.map(file => file.title ?? "").join(" ") + " " + path),
      tags: tokens(docs.map(tagText).join(" ")), links: tokens(docs.map(linkText).join(" ")) };
  });
  const concepts = files.filter(file => !file.error && !file.reserved && !file.template_exempt &&
    file.frontmatter_error === null).sort((a, b) => compare(a.path, b.path));
  const items = concepts.map((file, index) => {
    const current = posix.dirname(file.path);
    const name = posix.basename(file.path);
    const title = tokens(String(file.title ?? ""));
    const tags = tokens(tagText(file));
    const links = tokens(linkText(file));
    const stem = tokens(posix.basename(file.path, ".md"));
    let best = 0;
    let folder: string | undefined;
    for (const candidate of folderTokens) {
      if (candidate.path === current || candidate.names.has(name)) continue;
      const score = Math.round(10_000 * (similarity(title, candidate.title) * 0.35 +
        similarity(tags, candidate.tags) * 0.30 + similarity(links, candidate.links) * 0.25 +
        similarity(stem, candidate.pathTokens) * 0.10)) / 10_000;
      if (score > best) { folder = candidate.path; best = score; }
    }
    const score = best.toFixed(4);
    const evidence = [file.path, `score:${score}`];
    let destination = folder !== undefined && best >= 0.8 ? posix.join(folder, name) : null;
    if (!destination) {
      const tag = (Array.isArray(file.tags) ? file.tags : []).find(value => /^(topic|domain)\//u.test(value));
      const topic = typeof tag === "string" ? tag.split("/")[1] : "";
      const parts = current.split("/");
      const purpose = parts[0] === "resource" ? parts.slice(0, 2).join("/") : parts[0];
      const cluster = ["area", "project", "resource"].includes(parts[0]) && /^[\p{L}\p{N}_-]+$/u.test(topic) &&
        (parts[0] !== "resource" || parts.length >= 2) ? posix.join(purpose, topic) : "";
      if (cluster && cluster !== current) {
        destination = posix.join(cluster, name);
        evidence.push("new-cluster-suggested");
      } else evidence.push("below-threshold");
    }
    const item = { approved: false, approved_at: null, approved_by: null, approved_item_digest: null,
      approval_key_id: null, approval_signature: null, approval_signature_algorithm: null,
      approval_signed_payload_digest: null, confidence: "review", destination, evidence,
      id: `move-${String(index + 1).padStart(3, "0")}`, index_updates: [], item_digest: "",
      manual_required: false, reason: `Jaccard-weighted score ${score} against existing folder groups`,
      source: file.path, source_digest: typeof file.digest === "string" ? file.digest : null };
    item.item_digest = itemDigest(item);
    return item;
  });
  const affected = items.map(item => ({ image_kind: item.destination ? "both" : "pre", operation_id: item.id,
    post_digest: null, post_path: item.destination, pre_digest: item.source_digest, pre_path: item.source }));
  const inv = inventory(files);
  const shared = { affected_files: affected, baseline_findings: [], baseline_mappings: [], bundle_root: root,
    candidate_affected_files_digest: hash(affected),
    candidate_graph_digest: hash({ cycle_free: true, edges: items.map(({ destination, id, source }) => ({ destination, id, source })) }),
    created_directories: [], created_files: [], created_from: inv, evidence_artifact_digest: artifact,
    evidence_gate_commit: null, external_scope_ack: null, inventory_digest: inv, items,
    options: { strict: false }, parser_policy: { extensions: ["autolink", "strikethrough", "table", "tagfilter", "tasklist"],
      implementation: "stdlib-regex-subset", name: "cmark-gfm", percent_decoding: "path-only",
      slug_algorithm: "github-gfm", unicode_normalization: "NFC", version: "0.29.0.gfm.13" },
    policy_version: policyVersion, project_root: root, schema_version: 1, tool_version: "knowledge-curator/0.1",
    ...identity(root) };
  const plan = { ...shared, approval_set_digest: hash({}), base_plan_digest: hash(shared),
    effective_affected_files: [], effective_affected_files_digest: hash([]),
    effective_graph_digest: hash({ cycle_free: true, edges: [] }), effective_items: [], plan_digest: "sha256:pending" };
  return { ...plan, plan_digest: hash(plan) };
}

function safePath(root: string, path: string) {
  if (!path || path.includes("\\") || path.includes("\0") || path.includes(":") ||
      path.split("/").some(part => !part || part === "." || part === ".." || part === ".git")) throw new Error(`Unsafe path: ${path}`);
  const full = join(root, path);
  for (let current = full; current !== root; current = dirname(current)) {
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Unsafe path: ${path}`);
  }
  return full;
}

function verifyMoves(root: string, moves: Move[]) {
  const targets = new Set<string>();
  const sources = new Set<string>();
  for (const move of moves) {
    const destination = move.destination!;
    const target = safePath(root, destination);
    const source = safePath(root, move.source);
    if (!/\.md$/u.test(destination) || !/\.md$/u.test(move.source) || readDocument(root, move.source).digest !== move.source_digest ||
        ["index.md", "log.md", "_template.md"].includes(posix.basename(move.source)) ||
        ["index.md", "log.md", "_template.md"].includes(posix.basename(destination)) ||
        !lstatSync(source).isFile() || targets.has(target) || sources.has(source) ||
        lstatSync(target, { throwIfNoEntry: false })) throw new Error(`Conflicting or stale move: ${move.source} -> ${destination}`);
    targets.add(target);
    sources.add(source);
  }
}

interface Options {
  project: string;
  plan?: string;
  approve?: boolean;
  approveDiff?: boolean;
  apply?: boolean;
  applyToProject?: boolean;
}

export function reorganize(options: Options) {
  const root = bundleRoot(options.project);
  const contract = readCompatibility(root);
  if (!contract.compatible) return { ...contract, action: "reorganize" };
  const result = (code: number, changed: boolean, message: string, details = {}) =>
    ({ action: "reorganize", ok: code === 0, code, changed, message, ...details });
  if (Number(!!options.approve) + Number(!!options.apply) + Number(!!options.applyToProject) > 1) {
    return result(2, false, "Approval and apply options are mutually exclusive.");
  }
  if (options.approveDiff) return result(1, false, "approve-diff is not yet implemented.");
  if (!options.plan) return result(2, false, "--plan FILE is required.");
  const planPath = planArtifact(root, options.plan);
  if (planPath.split(/[\\/]/u).includes(".git")) return result(2, false, "Plan cannot be stored in Git internals.");
  const inspected = inspect(root, false);
  const artifact = inspected.payload.evidence_artifact_digest;
  if (!artifact) return result(1, false, "Evidence gate must be verified first.");
  const stat = lstatSync(planPath, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || realpathSync(planPath) !== planPath)) return result(2, false, "Unsafe plan path.");
  if (!options.approve && !options.apply && !options.applyToProject) {
    if (stat) return result(2, false, "Plan output already exists. Use a new path.");
    const plan = generate(root, inspected.payload.files, artifact);
    atomicFile(planPath, JSON.stringify(plan, null, 2), 0o600, false);
    return result(0, false, `Plan written to ${planPath}.`,
      { plan_digest: plan.plan_digest, items: plan.items.length, plan_path: planPath });
  }
  try {
    const plan = JSON.parse(readFileSync(planPath, "utf8"));
    const target = plan.bundle_root ?? plan.project_root;
    const matches = typeof target === "string" && realpathSync(target) === root &&
      (!plan.project_root || realpathSync(plan.project_root) === root) &&
      Object.entries(identity(root)).every(([key, value]) => plan[key] === value);
    if (!matches || plan.inventory_digest !== inventory(inspected.payload.files) ||
        plan.evidence_artifact_digest !== artifact || !Array.isArray(plan.items) ||
        plan.items.some((item: Move) => item.item_digest !== itemDigest(item))) {
      return result(2, false, "Plan target, inventory, evidence or item digest is stale.");
    }
    const items = plan.items as Move[];
    if (options.approve) {
      for (const item of items) item.approved = true;
      atomicFile(planPath, JSON.stringify(plan, null, 2), 0o600, true);
      return result(0, true, "All items approved.");
    }
    const status = git(root, "status", "--porcelain");
    if (status.status !== 0 || status.stdout.trim()) return result(1, false, "Target repository has uncommitted changes or could not be checked.");
    const moves = items.filter(item => item.approved && item.destination);
    if (!moves.length) return result(0, false, "No approved moves to apply.");
    verifyMoves(root, moves);
    const temporary = mkdtempSync(join(tmpdir(), "wiki-reorganize-"));
    try {
      const staging = join(temporary, "staging");
      cpSync(root, staging, { recursive: true, filter: path => path !== join(root, ".git") });
      for (const move of moves) {
        const destination = safePath(staging, move.destination!);
        mkdirSync(dirname(destination), { recursive: true });
        renameSync(safePath(staging, move.source), destination);
      }
      const staged = inspect(staging, true);
      if (staged.code) return result(1, false, "Staging validation failed after applying moves.", { findings: staged.payload.findings });
      if (options.apply) return result(0, false, "Staging apply successful and validated.", { staged_items: moves.length });
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
    verifyMoves(root, moves);
    const recheck = git(root, "status", "--porcelain");
    if (recheck.status !== 0 || recheck.stdout.trim() || identity(root).target_head !== plan.target_head) {
      return result(2, false, "Repository changed while staging the approved moves.");
    }
    const journalParent = join(homedir(), ".cache", "knowledge-curator", "transactions");
    mkdirSync(journalParent, { recursive: true, mode: 0o700 });
    const journal = join(mkdtempSync(join(journalParent, "reorganize-")), "journal.json");
    const moved: Move[] = [];
    const log = (phase: string) => atomicFile(journal, JSON.stringify({ phase, root, moves, completed: moved.map(move => move.id) }),
      0o600, !!lstatSync(journal, { throwIfNoEntry: false }));
    log("APPLY_START");
    try {
      for (const move of moves) {
        mkdirSync(dirname(safePath(root, move.destination!)), { recursive: true });
        const applied = git(root, "mv", "--", move.source, move.destination!);
        if (applied.status !== 0) throw new Error(applied.error?.message || applied.stderr);
        moved.push(move);
        log("APPLY_START");
      }
      log("APPLY_COMPLETE");
    } catch (cause) {
      const failed = moved.slice().reverse().filter(move => git(root, "mv", "--", move.destination!, move.source).status !== 0);
      log(failed.length ? "RECOVERY_REQUIRED" : "APPLY_FAILED");
      return result(1, failed.length > 0, String(cause), { journal, recovery_required: failed.length > 0 });
    }
    return result(0, true, "Project apply successful.", { applied_items: moves.length });
  } catch (cause) {
    return result(1, false, cause instanceof Error ? cause.message : String(cause));
  }
}

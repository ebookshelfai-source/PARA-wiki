import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, extname, relative, sep } from "node:path";
import { atomicFile } from "./atomic-file.js";
import { compare, digest } from "./bundle.js";
import { stableJson } from "./canonical.js";
import { inbox, readText, safePath } from "./ingest-graph.js";
import { approvalId, artifact, buildPlan, object, readAsset, readJson, requireContract, required, rulesContext,
  schema, snapshot, writeJson, type Asset } from "./ingest-plan.js";
import { validateBundle } from "./validate.js";

type Images = Record<string, string | null>;
interface Journal {
  schema: string;
  bundle_root: string;
  plan_digest: string;
  status: string;
  before: Images;
  after: Images;
  modes: Record<string, number>;
  assets: Asset[];
  new_binary: string[];
  new_directories: string[];
  receipt_path: string;
}

function currentText(root: string, path: string) {
  return lstatSync(safePath(root, path), { throwIfNoEntry: false }) ? readText(root, path) : null;
}

function assetDigest(root: string, path: string) {
  return lstatSync(safePath(root, path), { throwIfNoEntry: false }) ? digest(readAsset(root, path)) : null;
}

function write(root: string, path: string, content: string | Buffer, mode: number, replace: boolean) {
  const file = safePath(root, path);
  mkdirSync(dirname(file), { recursive: true });
  atomicFile(safePath(root, path), content, mode, replace);
}

function restore(root: string, journal: Journal) {
  for (const [path, before] of Object.entries(journal.before)) {
    const current = currentText(root, path);
    if (current !== before && current !== journal.after[path]) throw new Error(`Recovery would overwrite a later edit: ${path}`);
  }
  for (const asset of journal.assets) {
    const source = assetDigest(root, asset.source);
    const archived = assetDigest(root, asset.archive);
    const target = assetDigest(root, asset.target);
    if ((source !== null && source !== asset.source_digest) ||
        (archived !== null && archived !== asset.source_digest) ||
        (target !== null && target !== asset.source_digest) ||
        (source === null && archived !== asset.source_digest)) throw new Error(`Cannot safely restore attachment: ${asset.source}`);
  }
  for (const [path, before] of Object.entries(journal.before)) {
    const current = currentText(root, path);
    if (current === before) continue;
    if (before === null) unlinkSync(safePath(root, path));
    else write(root, path, before, journal.modes[path] ?? 0o600, current !== null);
  }
  for (const { source, archive } of journal.assets) {
    if (assetDigest(root, source) === null) write(root, source, readAsset(root, archive), 0o600, false);
  }
  for (const path of journal.new_binary) {
    if (lstatSync(safePath(root, path), { throwIfNoEntry: false })) unlinkSync(safePath(root, path));
  }
  for (const directory of [...journal.new_directories].sort((a, b) => b.split("/").length - a.split("/").length)) {
    const path = safePath(root, directory);
    if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && !readdirSync(path).length) rmdirSync(path);
  }
}

function assertAfter(root: string, values: Record<string, unknown>) {
  for (const [path, expected] of Object.entries(values)) {
    if (assetDigest(root, path) !== expected) throw new Error(`Applied file differs from its receipt: ${path}`);
  }
}

function imagesDigest(images: Images, assets: Asset[]) {
  return Object.fromEntries([...Object.entries(images).map(([path, text]) => [path, text === null ? null : digest(text)]),
    ...assets.flatMap(asset => [[asset.archive, asset.source_digest], [asset.target, asset.source_digest], [asset.source, null]])]);
}

function verifyJournal(root: string, raw: Record<string, unknown>): Journal {
  if (raw.schema !== schema || raw.bundle_root !== root || !["prepared", "committed"].includes(String(raw.status))) {
    throw new Error("Recovery journal does not match this bundle or does not need recovery");
  }
  const before = object(raw.before, "before image");
  const after = object(raw.after, "after image");
  if (stableJson(Object.keys(before).sort(compare)) !== stableJson(Object.keys(after).sort(compare))) throw new Error("Journal image paths disagree");
  for (const path of Object.keys(before)) {
    safePath(root, path);
    if (!path.endsWith(".md") || (!/^(area|project|resource|inbox)\//u.test(path) && !["log.md", "index.md"].includes(path)) ||
        [before[path], after[path]].some(value => value !== null && typeof value !== "string")) throw new Error(`Invalid journal path: ${path}`);
  }
  if (!Array.isArray(raw.assets ?? []) || !Array.isArray(raw.new_binary ?? []) || !Array.isArray(raw.new_directories ?? [])) {
    throw new Error("Invalid journal asset or directory list");
  }
  const assets = (raw.assets ?? []) as Asset[];
  const binary = new Set<string>();
  for (const asset of assets) {
    for (const key of ["source", "target", "archive"] as const) safePath(root, required(asset[key], "asset." + key));
    if (!asset.source.startsWith("inbox/") || !/^(?:resource\/)?assets\//u.test(asset.target) ||
        !asset.archive.startsWith("inbox/_processed/") || !/^sha256:[0-9a-f]{64}$/u.test(asset.source_digest)) {
      throw new Error("Recovery journal asset is outside the ingest surface");
    }
    binary.add(asset.target);
    binary.add(asset.archive);
  }
  const newBinary = (raw.new_binary ?? []) as string[];
  if (newBinary.some(path => !binary.has(path))) throw new Error("Journal binary paths disagree");
  const directories = (raw.new_directories ?? []) as string[];
  const files = [...Object.keys(before), ...newBinary];
  for (const directory of directories) {
    safePath(root, required(directory, "directory"));
    if (!files.some(file => file.startsWith(directory + "/"))) throw new Error(`Invalid journal directory: ${directory}`);
  }
  return { schema, bundle_root: root, plan_digest: required(raw.plan_digest, "plan_digest"), status: String(raw.status),
    before: before as Images, after: after as Images, modes: object(raw.modes ?? {}, "file modes") as Record<string, number>,
    assets, new_binary: newBinary, new_directories: directories, receipt_path: required(raw.receipt_path, "receipt_path") };
}

function ownerIsLive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("Invalid lock owner");
  try { process.kill(pid, 0); return true; }
  catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function recover(root: string, path: string) {
  const guard = safePath(root, ".curator-ingest-recovery.lock");
  atomicFile(guard, String(process.pid), 0o600, false);
  try { return recoverLocked(root, path); }
  finally { unlinkSync(guard); }
}

function recoverLocked(root: string, path: string) {
  const journalPath = artifact(root, path);
  const journal = verifyJournal(root, readJson(root, journalPath));
  const receipt = artifact(root, journal.receipt_path);
  const lock = safePath(root, ".curator-ingest.lock");
  const lockImage = currentText(root, ".curator-ingest.lock");
  if (lockImage?.startsWith("{")) {
    const owner = object(JSON.parse(lockImage), "ingest lock");
    if (owner.journal !== journalPath) throw new Error("Lock belongs to another transaction");
    if (ownerIsLive(Number(owner.pid))) throw new Error("The ingest transaction is still active");
  } else if (lockImage !== null && lockImage !== journalPath) throw new Error("Lock belongs to another transaction");
  if (lstatSync(receipt, { throwIfNoEntry: false })) {
    const committed = readJson(root, receipt);
    if (committed.status !== "committed" || committed.bundle_root !== root || committed.plan_digest !== journal.plan_digest) {
      throw new Error("Receipt differs from the interrupted transaction");
    }
    assertAfter(root, imagesDigest(journal.after, journal.assets));
    writeJson(journalPath, { ...journal, status: "committed" }, true);
    if (lockImage !== null) unlinkSync(lock);
    return { status: "committed", changed: false, recovered_lock: true };
  }
  if (journal.status === "committed") throw new Error("Committed journal has no receipt; inspect before recovery");
  restore(root, journal);
  writeJson(journalPath, { ...journal, status: "rolled_back" }, true);
  if (lockImage !== null) unlinkSync(lock);
  return { status: "rolled_back", changed: true, restored_paths: Object.keys(journal.before).sort(compare) };
}

export function apply(root: string, plan: Record<string, unknown>, expected: Record<string, unknown>, confirmed: string, output: string) {
  requireContract(root);
  if (confirmed !== expected.approval_id || confirmed !== approvalId(expected)) throw new Error("Approval does not match this dry-run result");
  if (object(expected.structural_validation, "structural validation").ok !== true) throw new Error("Dry-run has validation blockers");
  const receiptPath = artifact(root, output);
  if (lstatSync(receiptPath, { throwIfNoEntry: false })) {
    const receipt = readJson(root, receiptPath);
    if (receipt.schema !== schema || receipt.status !== "committed" || receipt.bundle_root !== root ||
        receipt.plan_digest !== digest(stableJson(plan))) throw new Error("Receipt already exists for a different operation");
    assertAfter(root, object(receipt.after_digests, "receipt digests"));
    return { ...receipt, changed: false, already_applied: true };
  }
  const journalPath = artifact(root, receiptPath.slice(0, receiptPath.length - extname(receiptPath).length) + ".journal.json");
  if (journalPath === receiptPath) throw new Error("Receipt and journal paths must differ");
  const lock = safePath(root, ".curator-ingest.lock");
  if (lstatSync(safePath(root, ".curator-ingest-recovery.lock"), { throwIfNoEntry: false })) {
    throw new Error("An ingest recovery is currently running");
  }
  atomicFile(lock, JSON.stringify({ journal: journalPath, pid: process.pid }), 0o600, false);
  let preserveLock = false;
  try {
    if (lstatSync(safePath(root, ".curator-ingest-recovery.lock"), { throwIfNoEntry: false })) {
      throw new Error("An ingest recovery is currently running");
    }
    const { preview, changes, binaries } = buildPlan(root, plan);
    for (const key of ["schema", "bundle_root", "plan_digest", "state_digest", "change_digest", "rules_context"] as const) {
      if (stableJson(preview[key]) !== stableJson(expected[key])) throw new Error(`Preview is stale or does not match the plan: ${key}`);
    }
    if (!preview.apply_ready) throw new Error("Staged OKF validation failed");
    const before: Images = Object.create(null);
    const modes: Record<string, number> = Object.create(null);
    const directories = new Set<string>();
    for (const path of new Set([...Object.keys(changes), ...binaries.keys()])) {
      const target = safePath(root, path);
      if (Object.hasOwn(changes, path)) {
        before[path] = currentText(root, path);
        if (before[path] !== null) modes[path] = lstatSync(target).mode & 0o777;
      }
      const capture = path.startsWith("inbox/") ? inbox(root) : null;
      const stop = capture ?? root;
      for (let parent = dirname(target); parent !== stop && !lstatSync(parent, { throwIfNoEntry: false }); parent = dirname(parent)) {
        directories.add((capture ? "inbox/" : "") + relative(stop, parent).split(sep).join("/"));
      }
    }
    const journal: Journal = { schema, bundle_root: root, plan_digest: preview.plan_digest, status: "prepared",
      before, after: changes, modes, assets: preview.assets, new_binary: [...binaries.keys()].sort(compare),
      new_directories: [...directories].sort(compare), receipt_path: receiptPath };
    writeJson(journalPath, journal);
    let started = false;
    let receipt;
    try {
      requireContract(root);
      if (stableJson(rulesContext(root, plan.applied_rules ?? [])) !== stableJson(preview.rules_context) ||
          snapshot(root, preview.assets.map(asset => asset.source)).state !== preview.state_digest) {
        throw new Error("Bundle or rules changed while verifying the preview");
      }
      started = true;
      const ordered = Object.keys(changes).sort((a, b) =>
        Number(!a.startsWith("inbox/_processed/")) - Number(!b.startsWith("inbox/_processed/")) || compare(a, b));
      for (const path of ordered) {
        const text = changes[path];
        if (text !== null) write(root, path, text, modes[path] ?? 0o600, before[path] !== null);
      }
      for (const [path, bytes] of binaries) write(root, path, bytes, 0o600, false);
      for (const [path, text] of Object.entries(changes)) if (text === null) unlinkSync(safePath(root, path));
      for (const asset of preview.assets) unlinkSync(safePath(root, asset.source));
      const after = imagesDigest(changes, preview.assets);
      assertAfter(root, after);
      const checked = validateBundle(root, true);
      if (!checked.ok) throw new Error("Post-apply structural validation failed");
      receipt = { schema, status: "committed", bundle_root: root, plan_id: preview.plan_id,
        plan_digest: preview.plan_digest, changed: Object.keys(changes).length > 0, promoted: preview.promoted,
        deferred: preview.deferred, reference_updates: preview.reference_updates, structural_validation: checked,
        semantic_review: preview.semantic_review, journal: journalPath, after_digests: after, journal_update_pending: false };
      writeJson(receiptPath, receipt);
    } catch (cause) {
      try {
        if (started) restore(root, journal);
        writeJson(journalPath, { ...journal, status: "rolled_back" }, true);
      } catch (failure) {
        preserveLock = true;
        throw new Error(`Apply failed and automatic rollback needs recovery: ${journalPath}: ${failure}`, { cause });
      }
      throw cause;
    }
    try { writeJson(journalPath, { ...journal, status: "committed" }, true); }
    catch { receipt.journal_update_pending = true; }
    return receipt;
  } finally {
    if (!preserveLock) unlinkSync(lock);
  }
}

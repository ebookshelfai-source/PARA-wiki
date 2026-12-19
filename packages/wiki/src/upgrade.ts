import { atomicFile } from "./atomic-file.js";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCompatibility } from "./compatibility.js";
import { validateBundle, type Diagnostic } from "./validate.js";

export function previewUpgrade(project: string) {
  const status = readCompatibility(project);
  const supported = status.upgrade_available;
  return {
    ok: status.compatible || supported, code: status.compatible || supported ? 0 : 2,
    action: "upgrade", changed: false, bundle_root: status.bundle_root, current: status.actual,
    target: status.expected, upgrade_available: supported, requires_approval: supported,
    changes: supported ? ["Store contract 1 in .knowledge-contract.json and normalize root index metadata"] : [],
    next: supported ? "Review the change and run upgrade --apply; confirm yes when prompted." :
      status.compatible ? "Already current." : status.next,
  };
}

export function applyUpgrade(project: string) {
  const preview = previewUpgrade(project);
  if (!preview.upgrade_available) return preview;
  const root = preview.bundle_root;
  const index = join(root, "index.md");
  const sidecar = join(root, ".knowledge-contract.json");
  const stat = lstatSync(index);
  const fail = (next: string, diagnostics: Diagnostic[] = []) =>
    ({ ...preview, ok: false, code: 2, next, diagnostics });
  if (lstatSync(project).isSymbolicLink() || !stat.isFile()) {
    return fail("Use a real bundle and index file; symlinks are refused.");
  }
  const validation = validateBundle(root, true);
  if (validation.diagnostics.some(d => d.path !== "index.md" || d.code !== "OKF_INDEX_FRONTMATTER")) {
    return fail("Resolve strict validation findings before upgrading.", validation.diagnostics);
  }
  const original = readFileSync(index);
  const front = /^---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*(?:\r?\n|$)/mu.exec(original.toString("utf8"));
  if (!front || front.index !== 0 || [...front[1].matchAll(/^knowledge_contract:/gmu)].length > 1) {
    return fail("Invalid or duplicate contract fields require manual review.");
  }
  if (lstatSync(sidecar, { throwIfNoEntry: false })) {
    return fail("Existing sidecar requires manual review; no files changed.");
  }
  const backupBase = process.env.WIKI_UPGRADE_BACKUPS ?? join(tmpdir(), "wiki-upgrade-backups");
  mkdirSync(backupBase, { recursive: true, mode: 0o700 });
  const backup = join(mkdtempSync(join(backupBase, "index-")), "index.md.before");
  writeFileSync(backup, original, { mode: 0o600, flag: "wx" });
  let indexReplaced = false;
  let sidecarCreated = false;
  let diagnostics: Diagnostic[] = [];
  const changed = '---\nokf_version: "0.2"\n---\n' +
    original.toString("utf8").slice(front[0].length).replace(/^[\r\n]+/u, "");
  try {
    if (!readFileSync(index).equals(original)) throw new Error("index.md changed during upgrade");
    atomicFile(sidecar, JSON.stringify({ knowledge_contract: "1", legacy_index_frontmatter: "\n" + front[1] }, null, 2) + "\n",
      0o600, false);
    sidecarCreated = true;
    atomicFile(index, changed, stat.mode & 0o777, true);
    indexReplaced = true;
    const after = validateBundle(root, true);
    diagnostics = after.diagnostics;
    if (!after.ok || !readCompatibility(root).compatible) throw new Error("Post-upgrade validation failed");
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    try {
      if (indexReplaced) atomicFile(index, original, stat.mode & 0o777, true);
      if (sidecarCreated) unlinkSync(sidecar);
    } catch (restore) {
      return { ...fail(`${reason}; automatic restore failed: ${restore}`, diagnostics),
        backup, code: 3, changed: true, index_state: "unknown" };
    }
    return { ...fail(`${reason}; original index.md was preserved.`, diagnostics), backup, index_state: "original" };
  }
  return { ...preview, changed: true, upgrade_available: false, requires_approval: false, backup,
    next: "Contract upgraded; run check-compatibility and review the index.md diff." };
}

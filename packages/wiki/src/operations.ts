import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { compatibilityFromText, readCompatibility } from "./compatibility.js";
import { git, remoteVisibility } from "./git.js";
import { defaultDatabase, digest } from "./bundle.js";
import { starterFiles } from "./starter.js";
import { validateBundle } from "./validate.js";

type GitAction = "status" | "backup" | "sync";
type Action = GitAction | "init";
type Details = Record<string, unknown>;
type Result = { ok: boolean; code: number; action: Action; changed: boolean; next: string } & Details;

function success(action: Action, changed: boolean, next: string, details: Details = {}): Result {
  return { ok: true, code: 0, action, changed, next, ...details };
}

class OperationError extends Error {
  constructor(message: string, readonly next: string, readonly code = 2, readonly details: Details = {}) {
    super(message);
  }
}

function checkedGit(cwd: string, args: string[], message: string, next: string, details?: Details): string {
  const result = git(cwd, ...args);
  if (result.status !== 0) {
    const error = result.error?.message || result.stderr?.trim() || `exit ${result.status}`;
    throw new OperationError(`${message} ${error}`, next, 3, details);
  }
  return result.stdout.trim();
}

function checkoutPath(project: string, db = defaultDatabase): string {
  const host = resolve(project);
  if (!lstatSync(host, { throwIfNoEntry: false })) {
    throw new OperationError("Project directory does not exist.", "Choose an existing --project directory.");
  }
  const base = realpathSync(host);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(db)) {
    throw new OperationError("Invalid database name.", "Use a lowercase name such as team-notes.");
  }
  let parent = base;
  for (const name of ["wiki", db]) {
    parent = join(parent, name);
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) {
      throw new OperationError("Knowledge checkout parent must be a real directory.", "Choose another host or database name.");
    }
  }
  const root = join(parent, "knowledge");
  if (lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink() ||
      (lstatSync(root, { throwIfNoEntry: false }) && realpathSync(root) !== root)) {
    throw new OperationError("Knowledge checkout must not be a symlink.", "Choose a real knowledge directory.");
  }
  return root;
}

function verifyGitRoot(root: string) {
  const top = git(root, "rev-parse", "--show-toplevel");
  if (top.status !== 0 || realpathSync(top.stdout.trim()) !== root) {
    throw new OperationError("Git repository root is outside the knowledge checkout.",
      "Initialize or repair the dedicated knowledge checkout before retrying.");
  }
}

function checkout(project: string, db?: string): string {
  const root = checkoutPath(project, db);
  const dotGit = join(root, ".git");
  if (!lstatSync(dotGit, { throwIfNoEntry: false })?.isDirectory()) {
    throw new OperationError("Knowledge checkout is not initialized.", "Run init with --project <project-root> first.");
  }
  verifyGitRoot(root);
  const markers = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"];
  if (markers.some(marker => existsSync(join(dotGit, marker)))) {
    throw new OperationError("Git operation is already in progress; no change was made.",
      "Finish or abort the existing Git operation, then run status.");
  }
  return root;
}

function policy(root: string) {
  const value = git(root, "config", "--local", "--get", "knowledge-curator.sync-policy").stdout?.trim();
  return value === "auto" || value === "manual" ? value : "local";
}

function branch(root: string): string {
  const head = git(root, "symbolic-ref", "--quiet", "--short", "HEAD").stdout?.trim();
  if (!head || git(root, "check-ref-format", "--branch", head).status !== 0) {
    throw new OperationError("Knowledge branch is invalid; no network action was taken.",
      "Reinitialize the checkout with a valid branch name.");
  }
  return head;
}

function sync(root: string, action: Action, saved: boolean): Result {
  const state = (phase: string, published = false) => ({
    phase, local_backup_saved: saved, remote_published: published,
  });
  const statusNext = "Run status after fixing Git.";
  if (checkedGit(root, ["status", "--porcelain"], "Git status failed.", statusNext, state("preflight"))) {
    throw new OperationError("Knowledge checkout is dirty; no sync was started.",
      "Run backup first, then rerun sync.", 2, state("preflight"));
  }
  const name = branch(root);
  const visibility = remoteVisibility(root);
  if (!visibility.remote_configured) {
    throw new OperationError("Knowledge remote is not configured; no network action was taken.",
      "Run init with a credential-free --remote URL.", 2, state("preflight"));
  }
  if (visibility.is_private !== true) {
    throw new OperationError(visibility.warning ?? "Remote repository privacy could not be verified; sync refused.",
      "Configure a private remote repository before running sync.", 2,
      { ...state("remote-visibility"), remote_visibility: visibility });
  }
  const pushUrls = git(root, "remote", "get-url", "--push", "--all", "origin");
  if (pushUrls.status !== 0 || pushUrls.stdout.trim() !== visibility.remote_url) {
    throw new OperationError("Effective push destination differs from the verified origin.",
      "Configure a single push destination matching the verified fetch URL.", 2, state("remote-visibility"));
  }
  checkedGit(root, ["fetch", "--no-tags", "origin"], "Remote fetch failed; local knowledge files were not changed.",
    "Check the remote and its credential helper.", state("fetch"));
  const head = (ref: string) => {
    const result = git(root, "rev-parse", "--verify", ref);
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const local = head("HEAD");
  const remote = head(`refs/remotes/origin/${name}`);
  const push = (): Result => {
    const pushUrls = git(root, "remote", "get-url", "--push", "--all", "origin");
    if (pushUrls.status !== 0 || pushUrls.stdout.trim() !== visibility.remote_url) {
      throw new OperationError("Effective push destination changed during sync.", "Check the Git remote configuration.",
        2, state("remote-visibility"));
    }
    const pushed = git(root, "push", "origin", `HEAD:${name}`);
    if (pushed.status !== 0) {
      return { ok: false, code: 3, action, changed: true, next: "Run sync after reconciling the remote.",
        message: `Local commit retained; remote publication failed. ${pushed.error?.message || pushed.stderr.trim()}`,
        ...state("push") };
    }
    return success(action, true, "Knowledge changes are published to the remote.", state("push", true));
  };
  if (!remote) {
    if (local) return push();
    throw new OperationError("Remote and local branch are empty; no sync was started.",
      "Add knowledge files and run backup before sync.", 2, state("bootstrap"));
  }
  const remoteIndex = git(root, "show", `${remote}:index.md`);
  const sidecar = git(root, "show", `${remote}:.knowledge-contract.json`);
  const compatible = compatibilityFromText(root, `${remote}:index.md`,
    remoteIndex.status === 0 ? remoteIndex.stdout : "", sidecar.status === 0 ? sidecar.stdout : undefined);
  if (!compatible.compatible) {
    throw new OperationError("Remote knowledge contract is incompatible; no merge or push was started.",
      compatible.next, 2, { ...compatible, ...state("remote-preflight") });
  }
  if (local === remote) {
    return success(action, saved, "Local and remote knowledge are already synchronized.", state("complete", true));
  }
  const ancestor = (a: string, b: string) => git(root, "merge-base", "--is-ancestor", a, b).status === 0;
  const mergeNext = "Inspect the normal Git checkout, then rerun sync.";
  if (!local || ancestor(local, remote)) {
    checkedGit(root, ["merge", "--ff-only", remote], "Fast-forward failed.", mergeNext, state("merge"));
    return success(action, true, "Remote knowledge was fast-forwarded locally.", state("merge", true));
  }
  if (!ancestor(remote, local)) {
    const preflight = git(root, "merge-tree", "--write-tree", local, remote);
    if (preflight.status !== 0) {
      throw new OperationError("Remote knowledge conflicts or merge preflight failed; no merge was started.",
        "Resolve the competing knowledge edits in a normal Git checkout, then rerun sync.", 2, state("conflict"));
    }
    checkedGit(root, ["merge", "--no-edit", "-m", `knowledge-curator sync: merge ${name}`, remote],
      "Safe merge failed.", mergeNext, state("merge"));
  }
  return push();
}

export function runOperation(action: GitAction, project: string, message?: string, db?: string): Result {
  try {
    if (action === "backup" && !message) {
      throw new OperationError("Backup requires --message.", "Run backup --message '<summary>'.");
    }
    const root = checkout(project, db);
    const syncPolicy = policy(root);
    if (action === "status") {
      const dirty = !!checkedGit(root, ["status", "--porcelain"], "Git status failed.", "Run status after fixing Git.");
      const visibility = remoteVisibility(root);
      return success(action, false, dirty ? "Run backup to create a local commit." : "Knowledge checkout is clean.",
        { message: dirty ? "dirty" : "clean", sync_policy: syncPolicy, branch: branch(root),
          remote_visibility: visibility, ...(visibility.warning ? { remote_warning: visibility.warning } : {}) });
    }
    const compatibility = readCompatibility(root);
    if (!compatibility.compatible) {
      throw new OperationError("Knowledge contract is incompatible; write operation was refused.",
        compatibility.next, 2, compatibility);
    }
    if (action === "sync") {
      if (syncPolicy === "local") {
        throw new OperationError("Sync policy is local; no network action was taken.",
          "Reinitialize with --sync-policy manual or auto to enable remote sync.", 2,
          { phase: "policy", local_backup_saved: false, remote_published: false });
      }
      return sync(root, action, false);
    }
    if (existsSync(join(root, "log.md"))) {
      const validation = validateBundle(root, true);
      if (!validation.ok) throw new OperationError("Knowledge validation failed; no backup was created.",
        validation.next, 2, { diagnostics: validation.diagnostics });
    }
    const dirty = checkedGit(root, ["status", "--porcelain"], "Git status failed.", "Run status after fixing Git.");
    if (!dirty) return success(action, false, "Nothing to back up; add or edit a knowledge file first.");
    const backupNext = "Check the Git index and configure local Git user.name/user.email before retrying.";
    checkedGit(root, ["add", "--all"], "Local backup staging failed.", backupNext);
    checkedGit(root, ["commit", "-m", message!], "Local backup commit failed.", backupNext);
    return syncPolicy === "auto" ? sync(root, action, true) :
      success(action, true, "Run status to verify the local checkout is clean.",
        { local_backup_saved: true, remote_published: false });
  } catch (cause) {
    if (!(cause instanceof OperationError)) throw cause;
    return { ...cause.details, ok: false, code: cause.code, action, changed: cause.details.local_backup_saved === true,
      next: cause.next, message: cause.message };
  }
}

function safeRemote(remote: string): boolean {
  if (/^git@[A-Za-z0-9][A-Za-z0-9.-]*:[^\s:@?#]+$/u.test(remote)) return true;
  if (!remote || /\s/u.test(remote)) return false;
  try {
    const url = new URL(remote);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === "file:") return /^file:\/\/\//u.test(remote) && !!url.pathname;
    return (url.protocol === "https:" || url.protocol === "ssh:") && !!url.hostname;
  } catch {
    return false;
  }
}

function restoreStarter(root: string, journal: string, files: unknown) {
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error("Invalid starter journal.");
  const remove: string[] = [];
  for (const [path, hash] of Object.entries(files)) {
    if (!Object.hasOwn(starterFiles, path) || typeof hash !== "string" || !/^[a-f0-9]{64}$/u.test(hash)) {
      throw new Error("Invalid starter journal entry.");
    }
    const destination = join(root, path);
    const stat = lstatSync(destination, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || realpathSync(destination) !== destination ||
        digest(readFileSync(destination)) !== `sha256:${hash}`) {
      throw new Error(`OKF_STARTER_RECOVERY_REQUIRED: ${path} digest mismatch or unsafe file.`);
    }
    remove.push(destination);
  }
  for (const path of remove) unlinkSync(path);
  const reference = join(root, "reference");
  if (lstatSync(reference, { throwIfNoEntry: false })?.isDirectory() && !readdirSync(reference).length) {
    rmdirSync(reference);
  }
  unlinkSync(journal);
}

export interface InitOptions {
  db?: string;
  project: string;
  remote?: string;
  branch?: string;
  syncPolicy?: string;
  adopt?: boolean;
  starter?: boolean;
}

export function initialize({ project, remote = "", branch: name = "main", syncPolicy = "local",
  adopt, starter, db }: InitOptions): Result {
  const action = "init";
  const retry = "Correct the checkout and rerun init.";
  try {
    if (!safeRemote(remote)) throw new OperationError("Unsafe or missing remote URL; credentials are not accepted.",
      "Use a credential-free --remote URL.");
    if (!["local", "manual", "auto"].includes(syncPolicy)) {
      throw new OperationError("Invalid sync policy; no checkout was created.", "Use --sync-policy local, manual, or auto.");
    }
    if (git(process.cwd(), "check-ref-format", "--branch", name).status !== 0 || name.startsWith("@{")) {
      throw new OperationError("Invalid branch name; no checkout was created.", "Use a valid Git branch name.");
    }
    if (adopt && starter) throw new OperationError("--okf-starter cannot be combined with --adopt-existing.", retry);
    const root = checkoutPath(project, db);
    const gitDir = join(root, ".git");
    const initialized = lstatSync(gitDir, { throwIfNoEntry: false });
    if (initialized && !initialized.isDirectory()) throw new OperationError("Unsafe Git directory.", retry);
    if (initialized) verifyGitRoot(root);
    const journal = join(gitDir, "knowledge-curator-starter-state.json");
    if (starter && lstatSync(journal, { throwIfNoEntry: false })) {
      const currentRemote = git(root, "remote", "get-url", "origin").stdout?.trim();
      if (currentRemote !== remote || branch(root) !== name || policy(root) !== syncPolicy) {
        throw new OperationError("Starter journal does not match the requested Git configuration.", retry);
      }
      if (realpathSync(journal) !== journal || !lstatSync(journal).isFile()) {
        throw new OperationError("Unsafe starter journal.", retry);
      }
      restoreStarter(root, journal, JSON.parse(readFileSync(journal, "utf8")).created);
    }
    const entries = existsSync(root) ? readdirSync(root) : [];
    if ((starter && entries.some(entry => entry !== ".git")) || (!starter && !adopt && entries.length)) {
      throw new OperationError("Knowledge checkout already contains files; no overwrite was performed.",
        "Use an empty checkout or use --adopt-existing.");
    }
    if (adopt && entries.length) {
      const contract = readCompatibility(root);
      if (!contract.compatible) throw new OperationError("Knowledge contract is incompatible; adoption was refused.",
        contract.next, 2, contract);
      if (initialized) return success(action, false, "Run status to inspect the adopted checkout.");
    }
    if (!initialized) {
      mkdirSync(root, { recursive: true });
      checkedGit(root, ["init", "--initial-branch", name], "Git initialization failed.", retry);
      checkedGit(root, ["remote", "add", "origin", remote], "Git remote setup failed.", retry);
      checkedGit(root, ["config", "--local", "knowledge-curator.sync-policy", syncPolicy], "Git configuration failed.", retry);
    } else if (git(root, "remote", "get-url", "origin").stdout?.trim() !== remote ||
               branch(root) !== name || policy(root) !== syncPolicy) {
      throw new OperationError("Existing Git configuration does not match the requested starter configuration.", retry);
    }
    if (starter) {
      const date = new Intl.DateTimeFormat("sv-SE").format(new Date());
      const files = Object.entries(starterFiles).map(([path, text]) => [path, text.replace("{today}", date)] as const);
      const hashes = Object.fromEntries(files.map(([path, text]) => [path, digest(text).slice(7)]));
      writeFileSync(journal, JSON.stringify({ created: hashes }), { flag: "wx" });
      const created: Record<string, string> = {};
      try {
        for (const [path, text] of files) {
          const destination = join(root, path);
          mkdirSync(dirname(destination), { recursive: true });
          if (realpathSync(dirname(destination)) !== dirname(destination)) throw new Error("Unsafe starter directory.");
          writeFileSync(destination, text, { flag: "wx" });
          created[path] = hashes[path];
        }
      } catch (cause) {
        restoreStarter(root, journal, created);
        throw cause;
      }
      unlinkSync(journal);
    }
    return success(action, true, "Add reviewed knowledge files, then run backup.");
  } catch (cause) {
    if (cause instanceof OperationError) {
      return { ...cause.details, ok: false, code: cause.code, action, changed: false, next: cause.next, message: cause.message };
    }
    return { ok: false, code: 3, action, changed: false, next: retry,
      message: cause instanceof Error ? cause.message : String(cause) };
  }
}

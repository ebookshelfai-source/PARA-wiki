import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

function gitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"]) delete (env as NodeJS.ProcessEnv)[key];
  return env;
}

export function git(cwd: string, ...args: string[]) {
  return spawnSync("git", args, { cwd, env: gitEnvironment(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function remoteVisibility(checkout: string) {
  const origin = git(checkout, "remote", "get-url", "origin");
  const url = origin.status === 0 ? origin.stdout.trim() : "";
  if (!url) return { remote_configured: false, remote_url: null, visibility: "none", is_private: null, warning: null };
  if (url.startsWith("file:///") || (!url.includes(":") && existsSync(resolve(checkout, url)))) {
    return { remote_configured: true, remote_url: url, visibility: "local", is_private: true, warning: null };
  }
  const slug = /^(?:git@github\.com:|(?:https|ssh):\/\/github\.com\/)([^/\s]+\/[^/\s]+?)((?:\.git)?)$/u.exec(url)?.[1];
  const checked = slug ? spawnSync("gh", ["repo", "view", slug, "--json", "isPrivate,visibility"],
    { cwd: checkout, env: gitEnvironment(), encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] }) : null;
  if (checked?.status === 0) {
    try {
      const data = JSON.parse(checked.stdout);
      if (data?.isPrivate === true) {
        return { remote_configured: true, remote_url: url, visibility: "private", is_private: true, warning: null };
      }
      if (data?.isPrivate === false) {
        const visibility = String(data.visibility || "UNKNOWN").toLowerCase();
        return { remote_configured: true, remote_url: url, visibility, is_private: false,
          warning: `WARNING: Remote repository '${slug}' is NOT private (visibility: ${visibility.toUpperCase()}). Do not push sensitive knowledge documents.` };
      }
    } catch {}
  }
  return { remote_configured: true, remote_url: url, visibility: "unknown", is_private: null,
    warning: slug
      ? `WARNING: Could not verify whether GitHub remote '${slug}' is private. Confirm repository visibility before pushing.`
      : `WARNING: Remote '${url}' is not a GitHub repository; verify it is private before pushing.` };
}

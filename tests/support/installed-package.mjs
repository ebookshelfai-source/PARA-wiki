import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(new URL("../../", import.meta.url));

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 120_000, ...options });
  if (result.error) throw result.error;
  return result;
}

export function checked(command, args, options) {
  const result = run(command, args, options);
  assert.equal(result.status, 0, (result.stderr ?? "") + (result.stdout ?? ""));
  return result.stdout;
}

export function install(workspace) {
  const source = join(repo, "packages", "wiki");
  const npm = (args, cwd) => checked(process.execPath, [process.env.npm_execpath, ...args], { cwd });
  npm(["ci", "--no-audit", "--no-fund"], source);
  process.stdout.write(npm(["test"], source));
  const [pack] = JSON.parse(npm(["pack", "--json", "--pack-destination", workspace], source));
  const prefix = join(workspace, "installed prefix");
  npm(["install", "--prefix", prefix, "--no-audit", "--no-fund", "--ignore-scripts", join(workspace, pack.filename)], workspace);
  const installed = join(prefix, "node_modules", "llm-kms-wiki");
  assert.equal(lstatSync(installed).isSymbolicLink(), false);
  for (const entry of ["cli", "mcp"]) {
    const target = realpathSync(join(installed, "dist", entry + ".js"));
    const local = relative(realpathSync(prefix), target);
    assert(!local.startsWith("..") && !isAbsolute(local));
  }
  const bin = join(workspace, "node only");
  mkdirSync(bin);
  copyFileSync(process.execPath, join(bin, process.platform === "win32" ? "node.exe" : "node"));
  return { prefix, installed, bin, files: pack.files.map(file => file.path) };
}

export const cli = () => join(process.env.WIKI_TEST_INSTALLED, "dist", "cli.js");
export const mcp = () => join(process.env.WIKI_TEST_INSTALLED, "dist", "mcp.js");

export function productEnv(fixture) {
  return {
    PATH: process.env.WIKI_TEST_BIN,
    HOME: fixture.base,
    USERPROFILE: fixture.base,
    SystemRoot: process.env.SystemRoot,
    KNOWLEDGE_ROOT: fixture.root,
  };
}

export function invoke(fixture, query, ...args) {
  return run(process.execPath, [cli(), "search", "--query", query, ...args], {
    cwd: fixture.base, env: productEnv(fixture), timeout: 15_000,
  });
}

export function search(fixture, query, ...args) {
  const result = invoke(fixture, query, ...args);
  assert.equal(result.status, 0, (result.stderr ?? "") + (result.stdout ?? ""));
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.returned, payload.hits.length);
  return payload;
}

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checked, repo } from "../../tests/support/installed-package.mjs";

const [cli, mcp] = process.argv.slice(2);
assert(cli, "Pass the path to the wiki CLI.");

const bundle = join(repo, "wiki/personal/knowledge");
const query = "팀 위키 첫 적용";
const expected = "project/team-wiki/overview.md";
const runWiki = (...args) => checked(process.execPath, [resolve(cli), ...args], { cwd: repo });

if (mcp) assert.match(runWiki("--help"), /wiki search/);
runWiki("validate", "--project", bundle, "--strict");
const search = JSON.parse(runWiki("search", "--project", bundle, "--query", query));
assert(search.hits.some(hit => hit.path === expected), `CLI search did not find ${expected}`);
console.log("Public OKF example passed strict validation and CLI search.");

if (mcp) {
  process.env.WIKI_TEST_INSTALLED = dirname(dirname(realpathSync(mcp)));
  process.env.WIKI_TEST_BIN = dirname(process.execPath);
  const { timeout, withMcp } = await import("../../tests/support/mcp-client.mjs");
  const home = mkdtempSync(join(tmpdir(), "wiki-release-mcp-"));
  try {
    await withMcp({ base: home, root: bundle }, async client => {
      const { tools } = await client.listTools(undefined, timeout);
      assert(tools.some(tool => tool.name === "wiki_search" && tool.annotations?.readOnlyHint));
      const response = await client.callTool({ name: "wiki_search", arguments: { query } }, undefined, timeout);
      assert(!response.isError, JSON.stringify(response.content));
      assert(response.structuredContent?.hits.some(hit => hit.path === expected), `MCP search did not find ${expected}`);
    });
    console.log("Installed MCP server discovered and ran wiki_search.");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

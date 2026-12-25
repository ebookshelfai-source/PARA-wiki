import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fixture, guide, paths, query } from "./support/fixture.mjs";
import { search } from "./support/installed-package.mjs";

test("PKG-01 pack contains precisely the distributable files", () => {
  assert.deepEqual(JSON.parse(process.env.WIKI_TEST_PACK_FILES).sort(), [
    "README.md", "assets/graph/okf-graph-2d.js", "assets/graph/styles.css", "assets/graph/template.html",
    "dist/atomic-file.js", "dist/benchmark.js", "dist/bundle.js", "dist/canonical.js", "dist/cli.js", "dist/compatibility.js", "dist/connectivity.js", "dist/convert.js", "dist/git.js", "dist/graph.js", "dist/ingest-audit.js", "dist/ingest-graph.js", "dist/ingest-plan.js",
    "dist/ingest-transaction.js", "dist/ingest.js", "dist/inspect.js", "dist/mcp.js", "dist/okf-v0.2-evidence.json",
    "dist/operations.js", "dist/placement.js", "dist/prompts.js", "dist/reorganize.js", "dist/search.js", "dist/source-review.js", "dist/starter.js", "dist/synthesis.js", "dist/upgrade.js",
    "dist/validate.js", "dist/verified.js", "package.json",
  ]);
});

test("PKG-02–04 npm links both bins and search works from a Korean cwd with Node only", t => {
  const data = fixture(t);
  for (const bin of ["wiki", "wiki-mcp"]) {
    assert(existsSync(join(process.env.WIKI_TEST_PREFIX, "node_modules", ".bin",
      bin + (process.platform === "win32" ? ".cmd" : ""))));
  }
  const options = ["--type", "type/guide"];
  const result = search(data, query, ...options);
  assert.deepEqual(paths(result), [guide]);
  assert.deepEqual(search(data, query, ...options, "--project", data.root).hits, result.hits);
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { scanBundle } from "../dist/bundle.js";
import { runGraph } from "../dist/graph.js";

function makeWikiFixture(useDocsParent = false) {
  const dir = mkdtempSync(join(tmpdir(), "wiki-graph-test-"));
  const parent = useDocsParent ? join(dir, "docs") : join(dir, "wiki", "personal");
  const corpus = join(parent, "knowledge");
  const inbox = join(parent, "inbox");
  mkdirSync(corpus, { recursive: true });
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(corpus, ".knowledge-contract.json"), '{"knowledge_contract":"1"}\n');
  writeFileSync(
    join(corpus, "index.md"),
    '---\nokf_version: "0.2"\n---\n# Home\n\n- [Note](note.md) - Example note.\n',
  );
  writeFileSync(join(corpus, "log.md"), "# Log\n");
  writeFileSync(
    join(corpus, "note.md"),
    '---\ntype: guide\ndescription: Example\ntags:\n  - type/guide\n  - topic/testing\n---\n# Note\n',
  );
  writeFileSync(join(inbox, "capture.md"), "# Raw capture\n");
  return { dir, corpus, inbox };
}

test("scanBundle recognizes sibling inbox under wiki/<db>/{knowledge,inbox} without docs/", () => {
  const { dir, corpus } = makeWikiFixture(false);
  try {
    const scanned = scanBundle(corpus, false);
    assert.equal(scanned.sibling, true);
    assert.equal(scanned.files.has("inbox/capture.md"), true);
    assert.equal(scanned.files.has("note.md"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runGraph validates, builds portable per-db HTML, and preserves previous HTML on failure", () => {
  const { dir, corpus } = makeWikiFixture(false);
  try {
    const publishPath = join(dir, "knowledge-graph", "personal.html");
    const outDir = join(dir, "run-out");
    const bridgesPath = join(dir, "bridges.json");
    writeFileSync(bridgesPath, JSON.stringify([{ from: "index.md", to: "note.md", relation: "explains" }]));

    const okResult = runGraph({
      project: corpus,
      publish: publishPath,
      out: outDir,
      bridges: bridgesPath,
      scopeLabel: "wiki/personal/knowledge/",
      noBrowser: true,
    });
    assert.equal(okResult.ok, true);
    assert.equal(okResult.code, 0);

    const html = readFileSync(publishPath, "utf-8");
    const match = html.match(/<script id="okf-graph-data" type="application\/json">(.*?)<\/script>/s);
    assert.ok(match, "embedded graph JSON should exist");
    const embedded = JSON.parse(match[1]);
    assert.equal(embedded.schema_version, 1);
    assert.equal("vault_path" in embedded, false);
    const noteNode = embedded.nodes.find((n) => n.id === "note.md");
    assert.ok(noteNode?.path);
    assert.equal(resolve(dirname(publishPath), noteNode.path), join(corpus, "note.md"));
    assert.ok(embedded.edges.some((e) => e.type === "semantic" && e.relation === "explains"));

    const previousBytes = readFileSync(publishPath);
    writeFileSync(bridgesPath, "{}");
    assert.throws(() =>
      runGraph({
        project: corpus,
        publish: publishPath,
        bridges: bridgesPath,
        noBrowser: true,
      }),
    );
    assert.deepEqual(readFileSync(publishPath), previousBytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

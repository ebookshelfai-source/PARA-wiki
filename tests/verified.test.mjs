import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { digest, fixture, guide, query, quote, snapshot, write } from "./support/fixture.mjs";
import { search } from "./support/installed-package.mjs";
import { timeout, withMcp } from "./support/mcp-client.mjs";

test("VER-01 publishes only registered current lines and keeps MCP on FTS", async t => {
  const data = fixture(t);
  const evidence = join(data.base, "reviewed.json");
  const raw = readFileSync(join(data.root, guide));
  const line = raw.toString().split(/\r?\n/u).indexOf(quote) + 1;
  const fact = { queries: [query], path: guide, digest: digest(raw), line_start: line, quote };
  const register = (...facts) => write(evidence, JSON.stringify({ version: 1, facts }));
  const verified = (term = query) => search(data, term, "--verified", "--evidence", evidence);
  function empty(status, term) {
    const result = verified(term);
    assert.equal(result.verification_status, status);
    assert.equal(result.evidence_sufficient, false);
    assert.deepEqual(result.hits, []);
  }
  const before = snapshot(join(data.base, "docs"));
  empty("verification_unavailable");
  register(fact);
  const result = verified();
  assert.equal(result.verification_status, "verified");
  assert.equal(result.returned, 1);
  assert.equal(result.hits[0].excerpt, quote);
  assert.equal(result.hits[0].digest, fact.digest);
  assert.deepEqual(result.hits[0].locator, { line_start: line, line_end: line, heading: "검색 절차" });
  empty("not_reviewed", "하이브리드 검색");
  register({ ...fact, line_start: line - 1 });
  empty("verification_unavailable");
  register({ ...fact, digest: "sha256:" + "0".repeat(64) });
  empty("index_stale");
  register(fact, { ...fact, quote: "다른 근거" });
  empty("no_verified_evidence");
  write(evidence, "{");
  empty("verification_unavailable");
  await withMcp(data, async client => {
    const response = await client.callTool({ name: "wiki_search", arguments: { query } }, undefined, timeout);
    assert.deepEqual(response.structuredContent.hits, search(data, query).hits);
  });
  assert.deepEqual(snapshot(join(data.base, "docs")), before);
});

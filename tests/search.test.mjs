import assert from "node:assert/strict";
import { readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { digest, fixture, guide, marker, paths, query, quote, report, snapshot, write } from "./support/fixture.mjs";
import { cli, invoke, productEnv, search } from "./support/installed-package.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";

test("SRCH-01–04 ranks Korean and English terms, filters, and locates CRLF evidence", t => {
  const data = fixture(t);
  const result = search(data, query);
  assert.equal(result.tokenizer_id, "bigram/1");
  assert.deepEqual(paths(result), [guide, report]);
  assert.deepEqual(paths(search(data, "하이브리드 검색")), [guide, report]);
  assert.deepEqual(paths(search(data, "hybridalias search")), [guide, report]);
  const automatic = search(data, "guide hybridalias");
  assert.equal(automatic.search_stage, "tag_first_backfill");
  assert.deepEqual(paths(automatic), [guide, report]);
  const filtered = search(data, query, "--tag", "topic/search", "--type", "type/guide", "--top-k", "1");
  const [hit] = filtered.hits;
  assert.equal(hit.path, guide);
  assert.equal(filtered.search_stage, "explicit_tag_filter");
  assert.deepEqual(paths(search(data, query, "--tag", "topic/missing")), []);
  const raw = readFileSync(join(data.root, guide));
  assert.equal(hit.digest, digest(raw));
  assert.equal(hit.locator.heading, "검색 절차");
  const lines = raw.toString().split(/\r?\n/u);
  const { line_start: start, line_end: end } = hit.locator;
  assert(start >= 1 && end >= start && end <= lines.length);
  assert(lines.slice(start - 1, end).includes(quote));
  assert.equal(hit.excerpt, lines.slice(start - 1, end).join("\n"));
  assert.deepEqual(paths(search(data, query, "--timeseries", "only")), [report]);
  assert.deepEqual(paths(search(data, query, "--timeseries", "exclude")), [guide]);
  const recent = search(data, query, "--recency");
  assert.deepEqual(paths(recent), [report, guide]);
  assert(recent.hits.some(hit => hit.match_reasons.some(reason => reason.startsWith("recency:"))));
});

function assertInputError(result) {
  assert.equal(result.status, 2);
  const { ok, code, changed } = JSON.parse(result.stdout);
  assert.deepEqual({ ok, code, changed }, { ok: false, code: 2, changed: false });
}

test("SRCH-05 and DATA-01–03 preserve reviewed originals and report empty results and input errors", t => {
  const data = fixture(t);
  write(join(data.inbox, "index.md"), marker);
  const before = snapshot(join(data.base, "docs"));
  for (const term of ["unmatchableword", "privateinbox", "privatearchive"]) {
    const result = search(data, term, "--cache-path", data.cache);
    assert.deepEqual(result.hits, []);
    assert.equal(result.evidence_sufficient, false);
    assert.equal(result.insufficient_evidence_reason, "no_matching_documents");
  }
  assertInputError(invoke(data, " "));
  assertInputError(invoke(data, query, "--top-k", "0"));
  assertInputError(invoke(data, query, "--unknown"));
  assertInputError(invoke(data, query, "--project", data.base));
  assertInputError(invoke(data, query, "--project", join(data.root, "..", "..")));
  assert.deepEqual(snapshot(join(data.base, "docs")), before);
});

test("DATA-02 excludes linked files and directories outside the bundle", t => {
  const data = fixture(t);
  try {
    symlinkSync(data.outside, join(data.root, "linked.md"), "file");
    symlinkSync(join(data.outside, ".."), join(data.root, "linked-dir"), "dir");
  } catch (error) {
    if (process.platform === "win32" && ["EPERM", "EACCES"].includes(error.code)) {
      t.skip(error.code);
      return;
    }
    throw error;
  }
  assert.deepEqual(paths(search(data, "privateoutside")), []);
});

test("CACHE-01–02 recreates the cache and detects content changes, moves and deletion", t => {
  const data = fixture(t);
  const cached = (term, ...options) => search(data, term, "--cache-path", data.cache, ...options);
  const memory = search(data, query, "--no-cache");
  assert.deepEqual(cached(query).hits, memory.hits);
  rmSync(data.cache);
  assert.equal(cached(query).cache_rebuilt, true);
  const path = join(data.root, "added.md");
  write(path, "# Added\ncacheoriginal\n");
  const date = new Date("2025-01-01T00:00:00Z");
  utimesSync(path, date, date);
  const before = statSync(path);
  assert.deepEqual(paths(cached("cacheoriginal")), ["added.md"]);
  write(path, "# Added\ncachereplaced\n");
  utimesSync(path, date, date);
  assert.equal(statSync(path).mtimeMs, before.mtimeMs);
  assert.equal(statSync(path).size, before.size);
  assert.deepEqual(paths(cached("cacheoriginal")), []);
  assert.deepEqual(paths(cached("cachereplaced")), ["added.md"]);
  renameSync(path, join(data.root, "moved.md"));
  assert.deepEqual(paths(cached("cachereplaced")), ["moved.md"]);
  rmSync(join(data.root, "moved.md"));
  assert.deepEqual(paths(cached("cachereplaced")), []);
});

test("CACHE-03 concurrent readers, a locked cache, and corruption preserve evidence", async t => {
  const data = fixture(t);
  const expected = search(data, query).hits;
  const args = ["--cache-path", data.cache];
  const run = () => promisify(execFile)(process.execPath, [cli(), "search", "--query", query, ...args], {
    env: productEnv(data), cwd: data.base, timeout: 15_000,
  });
  for (const response of await Promise.all([run(), run()])) {
    assert.deepEqual(JSON.parse(response.stdout).hits, expected);
  }
  const database = new DatabaseSync(data.cache);
  try {
    database.exec("BEGIN EXCLUSIVE");
    try {
      assert.deepEqual(JSON.parse((await run()).stdout).hits, expected);
    } catch (error) {
      assert.equal(error.code, 2, String(error));
      assertInputError({ status: error.code, stdout: error.stdout });
    }
  } finally {
    database.close();
  }
  write(data.cache, "invalid sqlite");
  const fallback = search(data, query, ...args);
  assert.equal(fallback.cache_diagnostic, "corrupt_cache_memory_fallback");
  assert.deepEqual(fallback.hits, expected);
  rmSync(data.cache);
  assert.deepEqual(search(data, query, ...args).hits, expected);
});

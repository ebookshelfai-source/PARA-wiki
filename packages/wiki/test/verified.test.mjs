import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { digest } from "../dist/bundle.js";
import { searchBundle } from "../dist/search.js";
import { sealSplade, verifiedSearch } from "../dist/verified.js";

const path = "facts.md";
const question = "2025년 종료 보고서";
const wrongQuestion = "2025년 연장 보고서";
const quote = "2025년: 프로젝트 종료";
const document = `---\r\ntags: [type/reference]\r\n---\r\n# 종료 보고서\r\n${quote}\r\n`;

function setup(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "wiki-verify-")));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const project = join(workspace, "wiki");
  const evidence = join(workspace, "facts.json");
  mkdirSync(project);
  writeFileSync(join(project, "index.md"), '---\nokf_version: "0.2"\n---\n# Wiki\n');
  writeFileSync(join(project, path), document);
  const fact = { queries: [question], path, digest: digest(document), line_start: 5, quote };
  const register = (...facts) => writeFileSync(evidence, JSON.stringify({ version: 1, facts }));
  register(fact);
  return { options: { query: question, project }, evidence, fact, register };
}

test("verified search returns reviewed evidence from the current original", async t => {
  const { options, evidence } = setup(t);
  const result = await verifiedSearch(options, evidence);
  assert.equal(result.verification_status, "verified");
  assert.equal(result.returned, 1);
  assert.equal(result.hits[0].excerpt, quote);
  assert.deepEqual(result.hits[0].locator, { line_start: 5, line_end: 5, heading: "종료 보고서" });
  assert.deepEqual((await verifiedSearch({ ...options, tags: ["type/plan"] }, evidence)).hits, []);
});

test("an unreviewed near match stays private even if lexical search returns it", async t => {
  const { options, evidence } = setup(t);
  const query = wrongQuestion;
  assert.equal(searchBundle({ ...options, query }).hits[0].path, path);
  const result = await verifiedSearch({ ...options, query }, evidence);
  assert.equal(result.verification_status, "not_reviewed");
  assert.deepEqual(result.hits, []);
});

test("changes or conflicts cannot publish evidence", async t => {
  const { options, evidence, fact, register } = setup(t);
  register(fact, { ...fact, quote: "2025년: 프로젝트 연장" });
  assert.deepEqual((await verifiedSearch(options, evidence)).hits, []);
  register(fact);
  writeFileSync(join(options.project, path), document.replace("종료", "연장"));
  const stale = await verifiedSearch(options, evidence);
  assert.equal(stale.verification_status, "index_stale");
  assert.deepEqual(stale.hits, []);
});

test("unavailable verification is distinguishable from absent evidence", async t => {
  const { options, evidence } = setup(t);
  const result = await verifiedSearch(options, evidence, "/missing-splade-config.json");
  assert.equal(result.verification_status, "verification_unavailable");
  assert.deepEqual(result.hits, []);
});


test("a moved registered document is stale and a wrong registered quote is unavailable", async t => {
  const { options, evidence, register, fact } = setup(t);
  register({ ...fact, line_start: 4 });
  assert.equal((await verifiedSearch(options, evidence)).verification_status, "verification_unavailable");
  register(fact);
  renameSync(join(options.project, path), join(options.project, "moved.md"));
  const result = await verifiedSearch(options, evidence);
  assert.equal(result.verification_status, "index_stale");
  assert.deepEqual(result.hits, []);
});

test("an unreadable cache falls back to memory without replacing the file", t => {
  const { options, evidence } = setup(t);
  const broken = join(evidence, "..", "corrupt.sqlite");
  writeFileSync(broken, "not a database");
  const result = searchBundle({ ...options, cachePath: broken });
  assert.equal(result.cache_diagnostic, "corrupt_cache_memory_fallback");
  assert.equal(result.cache_used, false);
  assert.equal(result.hits[0].path, path);
  assert.equal(readFileSync(broken, "utf8"), "not a database");
});


test("sealed SPLADE recognizes exhausted filters and stale snapshot or index", { skip: process.platform !== "darwin" }, async t => {
  const { options, evidence, fact, register } = setup(t);
  const base = join(evidence, "..");
  const other = "---\ntags: [type/guide]\n---\n# Another document\n";
  writeFileSync(join(options.project, "other.md"), other);
  const snapshot = join(base, "snapshot");
  cpSync(options.project, snapshot, { recursive: true });
  const workspace = join(base, "workspace");
  const state = join(workspace, ".autorag", "minsync", ".minsync");
  const part = join(state, "store", "sparse-index", "part");
  mkdirSync(join(part, ".."), { recursive: true });
  for (const file of [join(workspace, ".autorag", "refresh-complete.json"), join(state, "config.toml"),
    join(state, "manifest.json"), part]) writeFileSync(file, "{}");
  const backend = join(base, "fixture.mjs");
  writeFileSync(backend, `console.log(JSON.stringify({ok:true,stale:false,results:Array.from({length:Number(process.argv[process.argv.indexOf("--top-k")+1])},()=>({source:${JSON.stringify(join(snapshot, "other.md"))},method:"minsync-sparse"}))}));`);
  const config = join(base, "engine.json");
  writeFileSync(config, JSON.stringify({ searchPaths: [snapshot], workspacePath: workspace,
    minSync: { autoInstall: false, sparse: { id: "native:nlpai-lab/KURE-Sparse-nano" }, embedder: { id: "none" } } }));
  const fingerprint = createHash("sha256");
  for (const filename of ["facts.md", "index.md", "other.md"]) {
    fingerprint.update(filename + "\0").update(createHash("sha256").update(readFileSync(join(snapshot, filename))).digest());
  }
  const descriptor = join(base, "descriptor.json");
  writeFileSync(descriptor, JSON.stringify({ argv: [process.execPath, backend], config, snapshot,
    bundle_sha256: fingerprint.digest("hex") }));
  writeFileSync(descriptor, JSON.stringify(await sealSplade(descriptor)));
  const query = "unmatchablealias";
  register({ ...fact, queries: [query] });
  const strict = { ...options, query, tags: ["type/reference"] };
  assert.equal((await verifiedSearch(strict, evidence, descriptor)).verification_status, "partial_search");
  writeFileSync(join(snapshot, "index.md"), "# Changed wiki");
  assert.equal((await verifiedSearch(strict, evidence, descriptor)).verification_status, "index_stale");
  cpSync(join(options.project, "index.md"), join(snapshot, "index.md"));
  writeFileSync(part, "changed");
  assert.equal((await verifiedSearch(strict, evidence, descriptor)).verification_status, "index_stale");
});

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleRoot, digest, linesOf, lower } from "./bundle.js";
import { artifact, localState, object, required, writeJson } from "./ingest-plan.js";
import { listPaths, metadata, readText } from "./ingest-graph.js";
import { searchBundle, type Locator } from "./search.js";
import { verifiedSearch } from "./verified.js";

type Hit = { path: string; locator?: Locator; excerpt?: string };
type Response = { hits: Hit[]; verification?: string; methods?: string[]; diagnostics?: string[]; unsearched?: number };
type Search = (query: string) => Response | Promise<Response>;
interface Options {
  project: string;
  cases?: string;
  output?: string;
  topK: number;
  repeats: number;
  timeout: number;
  wikiCli?: string;
  evidence?: string;
  splade?: string;
  autorag?: string;
  autoragEntry?: string;
  tiers: string[];
  modelCache?: string;
  toolDirs: string[];
}
interface Case {
  id: string;
  query: string;
  expected: string[];
  expectedEvidence: { path: string; line_start: number; line_end: number }[];
}

function offlineAutoRag(options: Options, run: string, snapshot: string, tier: string, count: number) {
  const sandbox = "/usr/bin/sandbox-exec";
  if (process.platform !== "darwin" || !existsSync(sandbox)) throw new Error("AutoRAG comparison requires macOS sandbox-exec for network isolation");
  const root = join(run, `autorag-${tier}`);
  mkdirSync(root, { mode: 0o700 });
  const config = join(root, "config.json");
  const env = { PATH: [...options.toolDirs.map(dir => resolve(dir)), "/usr/bin", "/bin"].join(delimiter),
    HOME: root, AUTORAG_HOME: root, AUTORAG_CONFIG: config, XDG_CACHE_HOME: join(root, ".cache"), LANG: "en_US.UTF-8" };
  if (options.modelCache) symlinkSync(resolve(options.modelCache), env.XDG_CACHE_HOME, "dir");
  const argv = ["-p", "(version 1) (allow default) (deny network*)", resolve(options.autorag!),
    ...(options.autoragEntry ? [resolve(options.autoragEntry)] : [])];
  const call = (...args: string[]) => {
    const result = spawnSync(sandbox, [...argv, ...args, "--config", config, "--json"], {
      cwd: root, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: options.timeout * 1000,
    });
    if (result.status !== 0) {
      writeFileSync(join(root, "error.log"), `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
      throw new Error(`AutoRAG ${args[1]}: ${result.error?.message ?? `exit ${result.status}`}`);
    }
    return result.stdout;
  };
  call("lite", "init", "--search-paths", snapshot, "--workspace", join(root, "workspace"), "--skip-probes");
  const configuration = JSON.parse(readFileSync(config, "utf8"));
  configuration.minSync = { ...configuration.minSync, autoInstall: false,
    embedder: { id: tier === "full" ? "native:google/embeddinggemma-2" : "none" },
    sparse: { id: tier === "bm25-only" ? "none" : "native:nlpai-lab/KURE-Sparse-nano" } };
  configuration.excludeExactDuplicates = false;
  writeFileSync(config, JSON.stringify(configuration), { mode: 0o600 });
  const start = performance.now();
  const refresh = call("lite", "refresh", "--tier", tier, "--method", "parsed,minsync");
  writeFileSync(join(root, "refresh.json"), refresh);
  const indexed = JSON.parse(refresh);
  if (indexed.ok !== true || indexed.tier !== tier || indexed.minsync?.ok !== true ||
      indexed.counts?.scanned !== count || indexed.counts?.skipped) throw new Error("AutoRAG did not build the requested snapshot index");
  const setup = performance.now() - start;
  const search: Search = query => {
    if (query.startsWith("-")) throw new Error("AutoRAG query resembles a CLI flag");
    const response = JSON.parse(call("lite", "retrieve", "--top-k", String(options.topK * 4), "--strict", query));
    if (!response.ok || response.stale) throw new Error("AutoRAG returned an unsuccessful or stale response");
    const rows = response.results as { source: string; method: string }[];
    return { hits: rows.map(row => {
      const path = row.source.startsWith("file://") ? fileURLToPath(row.source) : row.source;
      return { path: (isAbsolute(path) ? relative(snapshot, path) : path).split(sep).join("/") };
    }), methods: rows.map(row => row.method), diagnostics: response.diagnostics?.map((item: { code: string }) => item.code),
      unsearched: response.unsearched?.length };
  };
  return { setup, search };
}

function loadCases(path: string, documents: Map<string, string>): Case[] {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(raw) || !raw.length) throw new Error("Expected a nonempty case array");
  const ids = new Set<string>();
  return raw.map(value => {
    const item = object(value, "case");
    const id = required(item.id, "case.id");
    const query = required(item.query, "case.query");
    if (ids.has(id) || !Array.isArray(item.expected) || item.expected.some(path => !documents.has(path))) {
      throw new Error(`Invalid, duplicate, or out-of-corpus label: ${id}`);
    }
    ids.add(id);
    const expected = item.expected as string[];
    const evidence = item.expected_evidence ?? [];
    if (!Array.isArray(evidence) || evidence.some(location => !expected.includes(location?.path) ||
        !Number.isInteger(location.line_start) || !Number.isInteger(location.line_end) || location.line_start < 1 ||
        location.line_end < location.line_start || location.line_end > linesOf(documents.get(location.path)!).length)) {
      throw new Error(`Invalid evidence range: ${id}`);
    }
    return { id, query, expected, expectedEvidence: evidence };
  });
}

function tally(counts: Record<string, number>, items: string[] = []) {
  for (const item of items) counts[item] = (counts[item] ?? 0) + 1;
}

async function evaluate(cases: Case[], docs: Map<string, string>, search: Search, options: Options) {
  const timings: number[] = [];
  const rows = [];
  const methods: Record<string, number> = Object.create(null);
  const diagnostics: Record<string, number> = Object.create(null);
  let unsearched = 0;
  for (const item of cases) {
    let first: Response | undefined;
    let hits: Hit[] = [];
    for (let i = 0; i < options.repeats; i++) {
      const start = performance.now();
      const result = await search(item.query);
      timings.push(performance.now() - start);
      if (result.hits.some(hit => !docs.has(hit.path))) throw new Error("Backend returned a hit outside the manifest");
      const ranked = [...new Map(result.hits.map(hit => [hit.path, hit])).values()].slice(0, options.topK);
      if (first && (first.verification !== result.verification || JSON.stringify(hits) !== JSON.stringify(ranked))) {
        throw new Error(`Repeated query produced different hits or evidence: ${item.id}`);
      }
      if (!first) {
        first = result; hits = ranked;
        tally(methods, result.methods);
        tally(diagnostics, result.diagnostics);
        unsearched += result.unsearched ?? 0;
      }
    }
    const rank = hits.findIndex(hit => item.expected.includes(hit.path)) + 1;
    const status = first?.verification;
    const failure = status !== undefined && !["verified", "no_verified_evidence", "not_reviewed"].includes(status);
    const evidence = item.expectedEvidence.some(location => {
      const hit = hits.find(candidate => candidate.path === location.path);
      if (!hit?.locator || hit.excerpt === undefined) return false;
      const start = hit.locator.line_start;
      if (start > location.line_start || hit.locator.line_end < location.line_end) return false;
      return linesOf(hit.excerpt).slice(location.line_start - start, location.line_end - start + 1).join("\n") ===
        linesOf(docs.get(location.path)!).slice(location.line_start - 1, location.line_end).join("\n");
    });
    rows.push({ id: item.id, rank: rank || null, answerable: item.expected.length > 0, returned: hits.map(hit => hit.path),
      ...(status === undefined ? {} : { verification_status: status, operational_failure: failure }),
      ...(item.expectedEvidence.length ? { evidence_hit: evidence } : {}) });
  }
  const positive = rows.filter(row => row.answerable);
  const negative = rows.filter(row => !row.answerable);
  const time = timings.sort((a, b) => a - b);
  const midpoint = Math.floor(time.length / 2);
  const round = (number: number) => Math.round(number * 100) / 100;
  const evidenceRows = rows.filter(row => row.evidence_hit !== undefined);
  return { hit_at_1: positive.filter(row => row.rank === 1).length,
    [`hit_at_${options.topK}`]: positive.filter(row => row.rank).length,
    [`mrr_at_${options.topK}`]: positive.length ? Number((positive.reduce((sum, row) => sum + (row.rank ? 1 / row.rank : 0), 0) / positive.length).toFixed(4)) : null,
    answerable: positive.length, unanswerable: negative.length,
    empty_unanswerable: negative.filter(row => !row.returned.length &&
      (!row.verification_status || row.verification_status === "no_verified_evidence")).length,
    median_ms: round(time.length % 2 ? time[midpoint] : (time[midpoint - 1] + time[midpoint]) / 2),
    p90_ms: round(time[Math.ceil(time.length * 0.9) - 1]), samples: time.length, returned_methods: methods,
    diagnostics, unsearched_count: unsearched, operational_failures: rows.filter(row => row.operational_failure).length,
    unsupported_public_hits: negative.filter(row => row.returned.length && !row.operational_failure).length,
    evidence_cases: evidenceRows.length, evidence_hit: evidenceRows.filter(row => row.evidence_hit).length, cases: rows };
}

export async function benchmark(options: Options) {
  const root = bundleRoot(options.project);
  if (metadata(readText(root, "index.md")).okf_version !== "0.2") throw new Error("Expected an OKF v0.2 bundle");
  if (![options.repeats, options.topK, options.timeout].every(value => Number.isSafeInteger(value) && value > 0) ||
      options.topK > 50) throw new Error("Require positive repeats and timeout and top-k in 1..50");
  if (!options.autorag && (options.autoragEntry || options.tiers.length || options.modelCache || options.toolDirs.length)) {
    throw new Error("AutoRAG options require --autorag");
  }
  if (!options.evidence && options.splade) throw new Error("--wiki-splade requires --wiki-evidence");
  if (options.tiers.some(tier => !["bm25-only", "sparse+bm25", "full"].includes(tier))) throw new Error("Invalid AutoRAG tier");
  const caseFile = required(options.cases, "--cases");
  const { paths } = listPaths(root, false);
  const documents = new Map(paths.filter(path => !path.startsWith("inbox/") && /\.md$/iu.test(path)).map(path => [path, readText(root, path)]));
  const cases = loadCases(caseFile, documents);
  const parent = dirname(artifact(root, options.output ?? join(localState(root), "benchmarks", "result.json")));
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const run = mkdtempSync(join(parent, new Intl.DateTimeFormat("sv-SE").format(new Date()) + "-search-"));
  const snapshot = join(run, "snapshot");
  for (const [path, text] of documents) {
    const target = join(snapshot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, { mode: 0o600 });
  }
  const caseJson = JSON.stringify(cases.map(({ expectedEvidence, ...item }) => ({ ...item, expected_evidence: expectedEvidence })), null, 2) + "\n";
  writeFileSync(join(run, "cases.json"), caseJson, { mode: 0o600 });
  const cache = join(run, "wiki.sqlite");
  const searchOptions = (query: string) => ({ project: snapshot, query, topK: options.topK });
  const init = performance.now();
  searchBundle({ ...searchOptions(cases[0].query), cachePath: cache });
  const setup = performance.now() - init;
  const normalized = [...documents].map(([path, text]) => ({ path, text: lower(text.normalize("NFC")).replace(/\s+/gu, " ") }));
  const evaluators = new Map<string, { search: Search; setup: number | null }>([
    ["wiki_cached", { search: query => searchBundle({ ...searchOptions(query), cachePath: cache }), setup }],
    ["wiki_no_cache", { search: query => searchBundle(searchOptions(query)), setup: null }],
    ["literal_phrase", { search: query => ({ hits: normalized.filter(doc =>
      doc.text.includes(lower(query.normalize("NFC")).trim().replace(/\s+/gu, " "))).map(doc => ({ path: doc.path })) }), setup: null }],
  ]);
  const runWiki = async (query: string, evidence?: string, splade?: string): Promise<Response> => {
    let result;
    if (options.wikiCli) {
      const argv = JSON.parse(options.wikiCli);
      if (!Array.isArray(argv) || !argv.length || argv.some(item => typeof item !== "string" || !item)) {
        throw new Error("--wiki-cli must be a nonempty JSON string array");
      }
      const processResult = spawnSync(argv[0], [...argv.slice(1), "search", "--project", snapshot, `--query=${query}`,
        "--top-k", String(options.topK), ...(evidence ? ["--verified", "--evidence", resolve(evidence)] : []),
        ...(splade ? ["--splade", resolve(splade)] : [])], { encoding: "utf8", timeout: options.timeout * 1000 });
      if (processResult.status !== 0) throw new Error(processResult.error?.message || processResult.stderr || "wiki CLI failed");
      result = JSON.parse(processResult.stdout);
      if (!result.ok) throw new Error("wiki CLI returned an unsuccessful response");
    } else {
      result = evidence ? await verifiedSearch(searchOptions(query), evidence, splade) : searchBundle(searchOptions(query));
    }
    return { hits: result.hits, verification: result.verification_status };
  };
  if (options.wikiCli) evaluators.set("typescript_fts5", { search: query => runWiki(query), setup: null });
  if (options.evidence) evaluators.set("typescript_verified_fts5", { search: query => runWiki(query, options.evidence), setup: null });
  if (options.splade) evaluators.set("typescript_verified_splade", { search: query => runWiki(query, options.evidence, options.splade), setup: null });
  const results: Record<string, Record<string, unknown>> = Object.create(null);
  if (options.autorag) {
    for (const tier of new Set(options.tiers.length ? options.tiers : ["bm25-only"])) {
      const name = "autorag_" + tier;
      try { evaluators.set(name, offlineAutoRag(options, run, snapshot, tier, documents.size)); }
      catch (cause) { results[name] = { status: "unavailable", reason: String(cause) }; }
    }
  }
  for (const [name, { search, setup }] of evaluators) {
    try { results[name] = { status: "ok", setup_ms: setup, ...await evaluate(cases, documents, search, options) }; }
    catch (cause) { results[name] = { status: "error", reason: String(cause) }; }
  }
  const ok = Object.values(results).every(result => result.status === "ok" && !result.operational_failures);
  const report = { ok, code: ok ? 0 : 1, action: "benchmark", changed: false,
    bundle_sha256: digest(JSON.stringify([...documents].map(([path, text]) => [path, digest(text)]))),
    documents: documents.size, case_count: cases.length, cases_sha256: digest(caseJson), top_k: options.topK,
    repeats: options.repeats, platform: process.platform, node: process.version, backend_results: results };
  const resultPath = join(run, "result.json");
  writeJson(resultPath, report);
  if (options.output) writeJson(artifact(root, options.output), report);
  return { ...report, local_result: resultPath, backend_results: Object.fromEntries(Object.entries(results).map(([name, { cases, ...result }]) =>
    [name, result])) };
}

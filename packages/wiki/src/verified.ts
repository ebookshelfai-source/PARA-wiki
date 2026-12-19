import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { compare, headingPattern, linesOf, lower, readDocument, reviewedBundleRoot, type WikiDocument } from "./bundle.js";
import { prepareSearch, publicHit, type Candidate, type SearchOptions } from "./search.js";

const execute = promisify(execFile);
const reviewed = z.object({
  version: z.literal(1),
  facts: z.array(z.object({
    queries: z.array(z.string().trim().min(1)).min(1),
    path: z.string().min(1),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
    line_start: z.number().int().positive(),
    quote: z.string().min(1),
  }).strict()),
}).strict();
const localEngine = z.object({
  argv: z.array(z.string().min(1)).min(1),
  config: z.string().min(1),
  snapshot: z.string().min(1),
  bundle_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  toolPaths: z.array(z.string().min(1)).default([]),
  index_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
}).strict();
const retrieveEnvelope = z.object({
  ok: z.literal(true),
  stale: z.literal(false),
  results: z.array(z.object({ source: z.string(), method: z.string() })),
  diagnostics: z.array(z.object({ code: z.string(), severity: z.string() })).default([]),
  unsearched: z.array(z.unknown()).default([]),
});
const normalize = (query: string) => lower(query.normalize("NFC").trim().replace(/\s+/gu, " "));
const jsonFile = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

function fingerprint(documents: Pick<WikiDocument, "path" | "digest">[]) {
  const hash = createHash("sha256");
  for (const document of documents) hash.update(document.path + "\0").update(Buffer.from(document.digest.slice(7), "hex"));
  return hash.digest("hex");
}

class SearchFailure extends Error {
  constructor(readonly status: "index_stale" | "verification_unavailable" | "partial_search") { super(status); }
}

function treeFiles(root: string, directory = ""): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = directory ? directory + "/" + entry.name : entry.name;
    if (entry.isDirectory()) return treeFiles(root, path);
    if (entry.isFile()) return [path];
    throw new SearchFailure("index_stale");
  });
}

function snapshotFingerprint(snapshot: string) {
  const paths = treeFiles(snapshot).sort(compare);
  if (paths.some(path => !path.toLowerCase().endsWith(".md") ||
      path.split("/").some(part => part.startsWith(".") || ["inbox", "_processed"].includes(part.toLowerCase())))) {
    throw new SearchFailure("index_stale");
  }
  return fingerprint(paths.map(path => ({ path, digest: readDocument(snapshot, path).digest })));
}

function enginePaths(backend: Omit<z.infer<typeof localEngine>, "index_sha256">) {
  const config = realpathSync(backend.config);
  const snapshot = realpathSync(backend.snapshot);
  const trusted = z.object({
    searchPaths: z.array(z.string()), workspacePath: z.string(),
    minSync: z.object({
      autoInstall: z.literal(false),
      sparse: z.object({ id: z.literal("native:nlpai-lab/KURE-Sparse-nano") }),
      embedder: z.object({ id: z.literal("none") }),
    }),
  }).parse(jsonFile(config));
  if (trusted.searchPaths.length !== 1 || realpathSync(trusted.searchPaths[0]) !== snapshot) {
    throw new SearchFailure("verification_unavailable");
  }
  const workspace = realpathSync(trusted.workspacePath);
  return { config, snapshot, workspace };
}

async function indexFingerprint(backend: Omit<z.infer<typeof localEngine>, "index_sha256">,
  config: string, workspace: string) {
  const index = join(workspace, ".autorag", "minsync", ".minsync");
  if (realpathSync(index) !== index) throw new SearchFailure("index_stale");
  const paths = treeFiles(index).filter(path => path !== "lock").sort(compare);
  if (!paths.includes("manifest.json") || !paths.includes("config.toml") ||
      !paths.some(path => path.startsWith("store/sparse-index/"))) throw new SearchFailure("index_stale");
  const hash = createHash("sha256").update(JSON.stringify(backend)).update(readFileSync(config))
    .update(readFileSync(join(workspace, ".autorag", "refresh-complete.json")));
  for (const path of paths) {
    const fileHash = createHash("sha256");
    for await (const chunk of createReadStream(join(index, path))) fileHash.update(chunk);
    hash.update(path + "\0").update(fileHash.digest());
  }
  return hash.digest("hex");
}

export async function sealSplade(path: string) {
  const backend = localEngine.omit({ index_sha256: true }).parse(jsonFile(path));
  const { config, snapshot, workspace } = enginePaths(backend);
  if (snapshotFingerprint(snapshot) !== backend.bundle_sha256) throw new SearchFailure("index_stale");
  return { ...backend, index_sha256: await indexFingerprint(backend, config, workspace) };
}

async function sparseCandidates(query: string, path: string, root: string,
  documents: WikiDocument[], limit: number) {
  if (process.platform !== "darwin") throw new SearchFailure("verification_unavailable");
  const { index_sha256, ...backend } = localEngine.parse(jsonFile(path));
  const { config, snapshot, workspace } = enginePaths(backend);
  if (fingerprint(documents) !== backend.bundle_sha256 || snapshotFingerprint(snapshot) !== backend.bundle_sha256 ||
      await indexFingerprint(backend, config, workspace) !== index_sha256) throw new SearchFailure("index_stale");
  const [binary, ...args] = backend.argv;
  if (!isAbsolute(binary) || query.startsWith("-")) throw new SearchFailure("verification_unavailable");
  const env = {
    PATH: [...backend.toolPaths.map(directory => realpathSync(directory)), "/usr/bin", "/bin"].join(":"),
    HOME: dirname(config), AUTORAG_HOME: dirname(config), AUTORAG_CONFIG: config, LANG: "en_US.UTF-8",
  };
  let raw: string;
  try {
    const output = await execute("/usr/bin/sandbox-exec", [
      "-p", [
        "(version 1) (allow default) (deny network*)",
        `(deny file-write* (subpath ${JSON.stringify(root)}) (subpath ${JSON.stringify(snapshot)}))`,
      ].join(" "), binary, ...args, "lite", "retrieve",
      "--top-k", String(limit), "--strict", query, "--config", config, "--json",
    ], { cwd: dirname(config), timeout: 2500, maxBuffer: 8 * 1024 * 1024, env });
    raw = output.stdout;
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: string };
    if (failure.code === 2 && failure.stdout?.includes("index-not-ready")) throw new SearchFailure("index_stale");
    throw new SearchFailure("verification_unavailable");
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed === "object" && parsed !== null && "stale" in parsed && parsed.stale) throw new SearchFailure("index_stale");
  const response = retrieveEnvelope.parse(parsed);
  if (response.unsearched.length || response.diagnostics.some(item => item.severity === "error" || /fallback|stale|unavailable/u.test(item.code))) {
    throw new SearchFailure("partial_search");
  }
  const available = new Map(documents.map(document => [document.path, document.digest]));
  const selected = new Set<string>();
  for (const hit of response.results) {
    if (hit.method !== "minsync-sparse") throw new SearchFailure("partial_search");
    const source = hit.source.startsWith("file://") ? fileURLToPath(hit.source) : hit.source;
    if (!isAbsolute(source)) throw new SearchFailure("partial_search");
    const name = relative(snapshot, source);
    const expected = available.get(name);
    if (!expected || readDocument(snapshot, name).digest !== expected) throw new SearchFailure("index_stale");
    selected.add(name);
  }
  if (snapshotFingerprint(snapshot) !== backend.bundle_sha256 ||
      await indexFingerprint(backend, config, workspace) !== index_sha256) throw new SearchFailure("index_stale");
  return { paths: [...selected], saturated: response.results.length >= limit };
}

function currentDocument(root: string, path: string) {
  try { return readDocument(root, path); }
  catch { throw new SearchFailure("index_stale"); }
}

export async function verifiedSearch(options: SearchOptions, evidenceFile?: string, spladeFile?: string) {
  if ((options.corpus && options.corpus !== "knowledge") || options.includeProcessed) {
    throw new Error("verified search accepts only the reviewed knowledge corpus");
  }
  const project = reviewedBundleRoot(options.project);
  const { root, query, topK, maxChars, ranked, eligible, bundle } = prepareSearch({ ...options, project }, true);
  const base = { ok: true, code: 0, action: "search", bundle_root: root, query,
    corpus: "knowledge", search_stage: "verified", top_k: topK };
  let spladeQueried = false;
  const empty = (status: string) => ({ ...base, verification_status: status, splade_queried: spladeQueried,
    hits: [], returned: 0, evidence_sufficient: false, insufficient_evidence_reason: status });
  if (!evidenceFile) return empty("verification_unavailable");
  try {
    const registry = reviewed.parse(jsonFile(resolve(evidenceFile)));
    const facts = registry.facts.filter(fact => fact.queries.some(alias => normalize(alias) === normalize(query)));
    if (!facts.length) return empty("not_reviewed");
    const canonical = new Map(bundle.documents.map(doc => [doc.path, doc]));
    if (facts.some(fact => !canonical.has(fact.path))) return empty("index_stale");
    const documents = new Map(eligible.map(doc => [doc.path, doc]));
    const inScope = facts.filter(fact => documents.has(fact.path));
    if (!inScope.length || new Set(inScope.map(fact => fact.quote)).size > 1) return empty("no_verified_evidence");
    if (inScope.some(fact => documents.get(fact.path)?.digest !== fact.digest)) return empty("index_stale");
    for (const fact of inScope) {
      const document = documents.get(fact.path)!;
      const start = fact.line_start - 1;
      if (linesOf(document.text).slice(start, start + linesOf(fact.quote).length).join("\n") !== fact.quote) {
        return empty("verification_unavailable");
      }
    }
    const pool = Math.max(30, topK * 2);
    const sparse = spladeFile ? await sparseCandidates(query, spladeFile, root, bundle.documents, pool * 4) :
      { paths: [], saturated: false };
    spladeQueried = !!spladeFile;
    const scopedSparse = sparse.paths.filter(path => documents.has(path));
    const scores = new Map<string, number>();
    for (const paths of [ranked.slice(0, pool).map(item => item.document.path), scopedSparse.slice(0, pool)]) {
      for (const [index, path] of paths.entries()) scores.set(path, (scores.get(path) ?? 0) + 1 / (60 + index + 1));
    }
    const ordered = [...scores].sort((a, b) => b[1] - a[1] || compare(a[0], b[0]));
    const hits: ReturnType<typeof publicHit>[] = [];
    let remaining = maxChars;
    for (const [path, score] of ordered) {
      const document = documents.get(path)!;
      const current = currentDocument(root, document.path);
      if (current.digest !== document.digest) return empty("index_stale");
      const lines = linesOf(current.text);
      for (const fact of inScope.filter(fact => fact.path === path && fact.digest === current.digest)) {
        const length = linesOf(fact.quote).length;
        const end = fact.line_start + length - 1;
        const quote = lines.slice(fact.line_start - 1, end).join("\n");
        const size = [...quote].length;
        if (quote !== fact.quote || size > remaining) continue;
        const heading = lines.slice(0, fact.line_start).reverse().map(line => headingPattern.exec(line.trim())?.[2]).find(Boolean);
        const candidate: Candidate = { document, score, reasons: ["reviewed_evidence"] };
        hits.push(publicHit(candidate, { line_start: fact.line_start, line_end: end, heading: heading ?? null }, quote));
        remaining -= size;
        break;
      }
      if (hits.length === topK) break;
    }
    if (hits.some(hit => currentDocument(root, hit.path).digest !== hit.digest)) return empty("index_stale");
    if (hits.length) return { ...base, verification_status: "verified", splade_queried: spladeQueried,
      hits, returned: hits.length, evidence_sufficient: true, insufficient_evidence_reason: null };
    const incomplete = inScope.some(fact => !scores.has(fact.path)) &&
      (sparse.saturated || scopedSparse.length > pool || ranked.length > pool);
    return empty(incomplete ? "partial_search" : "no_verified_evidence");
  } catch (error) {
    return empty(error instanceof SearchFailure ? error.status : "verification_unavailable");
  }
}

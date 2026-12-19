import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bundleRoot, compare, headingPattern, linesOf, loadBundle, lower, type WikiDocument } from "./bundle.js";

export interface SearchOptions {
  project: string;
  query: string;
  corpus?: "knowledge" | "sources" | "both";
  tags?: string[];
  type?: string;
  topK?: number;
  maxChars?: number;
  includeProcessed?: boolean;
  recency?: boolean;
  timeseries?: "all" | "only" | "exclude";
  cachePath?: string;
}

export interface Locator { line_start: number; line_end: number; heading: string | null }
export interface Candidate { document: WikiDocument; score: number; reasons: string[] }

const hints = {
  "type/report": ["리포트", "보고서", "report", "weekly", "주간"],
  "type/guide": ["가이드", "원칙", "guide", "guideline"],
  "type/plan": ["계획", "기획", "plan", "roadmap"],
  "type/pipeline": ["파이프라인", "워크플로우", "pipeline", "workflow"],
  "type/prompt": ["프롬프트", "prompt"],
  "type/reference": ["참조", "레퍼런스", "reference"],
};

function tokens(text: string) {
  const primary = new Set(lower(text).match(/[a-z0-9][a-z0-9_.-]*|[가-힣]+/gu) ?? []);
  const shingles = new Set<string>();
  for (const word of primary) {
    if (!/^[가-힣]{3,}$/u.test(word)) continue;
    for (let offset = 0; offset < word.length - 1; offset++) {
      const pair = word.slice(offset, offset + 2);
      if (!primary.has(pair)) shingles.add(pair);
    }
  }
  return { primary: [...primary], shingles: [...shingles] };
}

function ftsText(text: string) {
  const { primary, shingles } = tokens(text);
  return [...primary, ...shingles].join(" ");
}

function inferTags(query: string, primary: string[], tags: string[]) {
  const text = lower(query);
  const words = new Set(primary);
  const result = new Set(tags.filter(tag => {
    const value = lower(tag);
    if (text.includes(value)) return true;
    const suffix = value.split("/").slice(1).join("/");
    const parts = suffix.split(/[-_]+/u).filter(part => part.length >= 2);
    return !!suffix && (words.has(suffix) || (parts.length >= 2 && parts.every(part => words.has(part))));
  }));
  for (const [tag, terms] of Object.entries(hints)) {
    if (tags.includes(tag) && terms.some(term => text.includes(term))) result.add(tag);
  }
  return [...result];
}

export function matchesFilters(document: WikiDocument, options: SearchOptions) {
  const corpus = options.corpus ?? "knowledge";
  return (corpus === "both" || (corpus === "sources" ? document.corpus_kind === "source" : document.corpus_kind === "knowledge"))
    && (!document.processed || !!options.includeProcessed)
    && (!options.type || options.type === document.type || document.tags.includes(options.type))
    && (options.timeseries !== "only" || document.is_timeseries)
    && (options.timeseries !== "exclude" || !document.is_timeseries)
    && (options.tags ?? []).every(filter => {
      const tag = filter.trim();
      return !tag || document.tags.some(value => value === tag || value.startsWith(tag.replace(/\*+$/u, "") + "/") || value.startsWith(tag));
    });
}

function allowedForFts(document: WikiDocument, options: SearchOptions) {
  return matchesFilters(document, { ...options, type: undefined, tags: undefined });
}

function isInside(root: string, file: string): boolean {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith("../") && !path.startsWith("..\\");
}

interface LexicalIndex {
  scores: Map<string, number>;
  cacheRebuilt: boolean;
  cachePath: string | null;
  cacheDiagnostic?: string;
}

function lexicalIndex(root: string, documents: WikiDocument[], options: SearchOptions, allTokens: string[]): LexicalIndex {
  const file = options.cachePath && resolve(options.cachePath);
  if (file) {
    let directory = dirname(file);
    while (!existsSync(directory)) directory = dirname(directory);
    if (realpathSync(directory) !== directory || isInside(root, file) ||
        (basename(root) === "knowledge" && basename(dirname(root)) === "docs" && isInside(resolve(root, "..", "inbox"), file)) ||
        (existsSync(file) && !lstatSync(file).isFile())) {
      throw new Error("cache path must be a regular file outside the wiki and inbox without symlinks");
    }
    mkdirSync(dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file || ":memory:");
  const scores = new Map<string, number>();
  let rebuilt = false;
  try {
    db.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE;");
    const application = db.prepare("PRAGMA application_id").get()!.application_id;
    const appId = 1263358807;
    if (application !== appId) {
      if (application !== 0 || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
        throw new Error("cache belongs to another application");
      }
      db.exec(`PRAGMA application_id=${appId};
        CREATE TABLE manifest(path TEXT PRIMARY KEY, digest TEXT NOT NULL);
        CREATE VIRTUAL TABLE search_docs USING fts5(path UNINDEXED, title, path_tokens, tags_aliases, description, headings, body, tokenize='unicode61');`);
      rebuilt = true;
    }
    const existing = new Map(db.prepare("SELECT path, digest FROM manifest").all()
      .map(row => [String(row.path), String(row.digest)]));
    const remove = db.prepare("DELETE FROM search_docs WHERE path=?");
    const removeManifest = db.prepare("DELETE FROM manifest WHERE path=?");
    const insert = db.prepare("INSERT INTO search_docs VALUES (?,?,?,?,?,?,?)");
    const remember = db.prepare("INSERT OR REPLACE INTO manifest VALUES (?,?)");
    for (const document of documents) {
      const previous = existing.get(document.path);
      existing.delete(document.path);
      if (previous === document.digest) continue;
      if (previous) remove.run(document.path);
      insert.run(document.path, ftsText(document.title), ftsText(document.path),
        ftsText(document.tags.join(" ") + " " + document.aliases), ftsText(document.description),
        ftsText(document.headings), ftsText(document.body));
      remember.run(document.path, document.digest);
    }
    for (const path of existing.keys()) {
      remove.run(path);
      removeManifest.run(path);
    }
    const filter = db.prepare("CREATE TEMP TABLE eligible(path TEXT PRIMARY KEY)");
    filter.run();
    const allow = db.prepare("INSERT INTO eligible VALUES (?)");
    for (const document of documents) if (allowedForFts(document, options)) allow.run(document.path);
    if (allTokens.length) {
      const match = allTokens.map(term => '"' + term + '"').join(" OR ");
      const rows = db.prepare(`SELECT s.path, bm25(search_docs, 0, 5, 3, 3.5, 2, 2, 1) AS rank
        FROM search_docs s JOIN eligible ON eligible.path=s.path
        WHERE search_docs MATCH ? ORDER BY rank, s.path LIMIT 250`).all(match);
      for (const row of rows) scores.set(String(row.path), Number(row.rank));
    }
    db.exec("COMMIT");
  } catch (error) {
    const errcode = (error as { errcode?: number }).errcode;
    if (file && errcode !== undefined && [11, 26].includes(errcode & 255)) {
      return { ...lexicalIndex(root, documents, { ...options, cachePath: undefined }, allTokens),
        cacheDiagnostic: "corrupt_cache_memory_fallback" };
    }
    throw error;
  } finally {
    db.close();
  }
  return { scores, cacheRebuilt: rebuilt, cachePath: file || null };
}

function score(document: WikiDocument, query: string, primary: string[], shingles: string[],
  bm25: number | undefined, recency: boolean): Candidate | undefined {
  const [title, path, tags, description, headings, body] = [
    document.title, document.path, document.tags.join(" ") + " " + document.aliases,
    document.description, document.headings, document.body,
  ].map(lower);
  const reasons: string[] = [];
  let weight = 0;
  if (title.includes(query)) { weight += 6; reasons.push("title_exact"); }
  if (body.includes(query)) { weight += 2.5; reasons.push("body_exact"); }
  let matchedPrimary = 0;
  for (const term of primary) {
    const count = body.split(term).length - 1;
    const contribution = (title.includes(term) ? 3 : 0) + (path.includes(term) ? 2 : 0) +
      (tags.includes(term) ? 2.5 : 0) + (description.includes(term) ? 1.8 : 0) +
      (headings.includes(term) ? 1.5 : 0) + (count ? 1.5 * count / (count + 1.2) : 0);
    if (contribution) matchedPrimary++;
    weight += contribution;
  }
  let matchedShingles = 0;
  for (const term of shingles) {
    const contribution = title.includes(term) || path.includes(term) || headings.includes(term)
      ? 0.6 : body.includes(term) ? 0.35 : 0;
    if (contribution) matchedShingles++;
    weight += contribution;
  }
  const shingleCoverage = shingles.length ? matchedShingles / shingles.length : 0;
  if (!reasons.length && !matchedPrimary && shingleCoverage < 0.5) return;
  const boost = bm25 === undefined ? 0 : Math.min(4, Math.max(0, -bm25) * 0.15);
  if (boost) { weight += boost; reasons.push(`fts5_bm25:${Number(boost.toFixed(3))}`); }
  if (primary.length) weight *= 0.5 + 0.5 * Math.max(matchedPrimary / primary.length, shingleCoverage);
  reasons.push(`primary:${matchedPrimary}/${primary.length}`, `shingle:${matchedShingles}/${shingles.length}`);
  if (basename(document.path) === "index.md") weight *= 0.65;
  if (recency && document.doc_date) {
    const when = new Date(document.doc_date + "T00:00:00Z");
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    if (Number.isFinite(when.getTime()) && when.toISOString().slice(0, 10) === document.doc_date) {
      const factor = 1 + 0.35 * Math.exp(-Math.max(0, (today - when.getTime()) / 86400000) / 180);
      weight *= factor;
      reasons.push(`recency:${Number(factor.toFixed(4))}x:${document.doc_date}`);
    }
  }
  if (weight >= 0.5) return { document, score: Number(weight.toFixed(4)), reasons };
}

export function excerptFor(text: string, allTokens: string[], budget: number) {
  const lines = linesOf(text);
  let best = 0, hits = -1, heading: string | null = null;
  let current: string | null = null;
  for (const [index, line] of lines.entries()) {
    current = headingPattern.exec(line.trim())?.[2]?.trim() ?? current;
    const found = allTokens.filter(term => lower(line).includes(term)).length;
    if (found > hits) { hits = found; best = index; heading = current; }
  }
  if (hits <= 0 && lines[0]?.trim() === "---") {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (end > 0) best = Math.min(end + 1, lines.length - 1);
  }
  const start = Math.max(0, best - 2);
  const snippet: string[] = [];
  let used = 0;
  for (const line of lines.slice(start, best + 6)) {
    if (used + [...line].length + 1 > budget && snippet.length) break;
    snippet.push(line);
    used += [...line].length + 1;
  }
  const chars = [...snippet.join("\n")];
  const excerpt = chars.length > budget ? chars.slice(0, Math.max(0, budget - 3)).join("") + "..." : chars.join("");
  const locator: Locator = { line_start: start + 1, line_end: Math.max(start + 1, start + snippet.length), heading };
  return { locator, excerpt };
}

export function prepareSearch(options: SearchOptions, knowledgeOnly = false) {
  const root = bundleRoot(options.project);
  const query = options.query.trim();
  if (!query) throw new Error("query must not be empty");
  const topK = options.topK ?? 5;
  const maxChars = options.maxChars ?? 6000;
  if (!Number.isInteger(topK) || topK < 1 || topK > 50) throw new Error("top_k must be between 1 and 50");
  if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > 65536) throw new Error("max_chars must be between 200 and 65536");
  const bundle = loadBundle(root, knowledgeOnly);
  const { primary, shingles } = tokens(query);
  const allTokens = [...primary, ...shingles];
  const index = lexicalIndex(root, bundle.documents, options, allTokens);
  const eligible = bundle.documents.filter(document => matchesFilters(document, options));
  const ranked = eligible.flatMap(document => score(document, lower(query), primary, shingles,
    index.scores.get(document.path), options.recency ?? false) ?? []);
  ranked.sort((a, b) => b.score - a.score ||
    Number(a.document.corpus_kind !== "knowledge") - Number(b.document.corpus_kind !== "knowledge") ||
    compare(a.document.path, b.document.path));
  return { root, query, topK, maxChars, allTokens, eligible, ranked, index, bundle };
}

export function publicHit(candidate: Candidate, locator: Locator, excerpt: string) {
  const d = candidate.document;
  return {
    path: d.path, corpus_kind: d.corpus_kind, digest: d.digest,
    title: d.title || basename(d.path).replace(/\.md$/iu, ""), description: d.description,
    tags: d.tags, status: d.status, doc_date: d.doc_date, is_timeseries: d.is_timeseries,
    score: candidate.score, match_reasons: candidate.reasons, sources: d.sources,
    outbound_links: d.outbound_links, locator, excerpt,
  };
}

export function searchBundle(options: SearchOptions, knowledgeOnly = false) {
  const { root, query, topK, maxChars, allTokens, eligible, ranked, index, bundle } = prepareSearch(options, knowledgeOnly);
  const explicit = options.tags?.some(tag => tag.trim()) ?? false;
  const inferred = explicit ? [] : inferTags(query, tokens(query).primary, [...new Set(eligible.flatMap(d => d.tags))].sort(compare));
  const tagged = inferred.length ? ranked.filter(item => item.document.tags.some(tag => inferred.includes(tag))) : [];
  const backfill = !!inferred.length && tagged.length < topK;
  const ordered = inferred.length ? (backfill ? [...tagged, ...ranked.filter(item => !tagged.includes(item))] : tagged) : ranked;
  let remaining = maxChars;
  const budget = Math.max(200, Math.floor(maxChars / Math.max(1, Math.min(topK, ordered.length))));
  const hits = ordered.slice(0, topK).map(candidate => {
    const { locator, excerpt } = excerptFor(candidate.document.text, allTokens, Math.min(budget, Math.max(120, remaining)));
    remaining = Math.max(0, remaining - [...excerpt].length);
    return publicHit(candidate, locator, excerpt);
  });
  return {
    ok: true, code: 0, action: "search", bundle_root: root, query, corpus: options.corpus ?? "knowledge",
    include_processed: options.includeProcessed ?? false, top_k: topK, max_chars: maxChars,
    timeseries: options.timeseries ?? "all", recency: options.recency ?? false,
    search_stage: explicit ? "explicit_tag_filter" : inferred.length ? (backfill ? "tag_first_backfill" : "tag_first") : "full_bm25",
    inferred_tags: inferred, fallback_used: backfill, tokenizer_id: "bigram/1",
    ...(index.cacheDiagnostic ? { cache_diagnostic: index.cacheDiagnostic } : {}),
    cache_used: !!index.cachePath, cache_path: index.cachePath, cache_rebuilt: index.cacheRebuilt,
    total_matches: ordered.length, returned: hits.length, evidence_sufficient: !!hits.length,
    insufficient_evidence_reason: hits.length ? null : "no_matching_documents", hits, excluded: bundle.excluded,
  };
}

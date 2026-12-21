import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateBundle } from "./validate.js";

export type GraphNodeCategory = "document" | "moc" | "concept";
export type GraphConceptType = "project" | "topic" | "entity";
export type GraphDocStatus = "draft" | "stable" | "deprecated" | "active" | "completed" | "archived" | "unspecified";
export type GraphEdgeType = "explicit" | "tag_edge" | "semantic";

export interface GraphNode {
  id: string;
  label: string;
  category: GraphNodeCategory;
  concept_type?: GraphConceptType;
  tags: string[];
  sources?: string[];
  path?: string;
  type?: string;
  status?: GraphDocStatus;
  description?: string;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  type: GraphEdgeType;
  description?: string;
  provenance?: string;
}

export interface KnowledgeGraph {
  schema_version: 1;
  vault_path?: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphOptions {
  project: string;
  publish?: string;
  out?: string;
  bridges?: string;
  scopeLabel?: string;
  noBrowser?: boolean;
  skipValidate?: boolean;
}

interface CorpusDoc {
  id: string;
  title: string;
  folder: string;
  is_moc: boolean;
  type: string;
  status: GraphDocStatus;
  description: string;
  tags: string[];
  sources: string[];
  path: string;
  raw_text: string;
}

interface ExplicitLink {
  source: string;
  target: string;
  relation: "routes_to" | "references";
}

interface SemanticBridge {
  from: string;
  to: string;
  relation: string;
  description?: string;
}

const CONCEPT_NAMESPACES = new Set<GraphConceptType>(["project", "topic", "entity"]);
const ALLOWED_TAG_PREFIXES = ["topic", "project", "type", "entity", "output", "status", "scope"];
const VALID_STATUSES = new Set<GraphDocStatus>(["draft", "stable", "deprecated", "active", "completed", "archived"]);
const LINK_RE = /(?<!!)\[[^\]]+\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g;
const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g;
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GRAPH_ASSETS_DIR = join(PACKAGE_ROOT, "assets", "graph");

function toPosix(p: string): string {
  return p.split(sep).join("/");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function localIsoTimestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function walkMarkdownFiles(dir: string, relBase = ""): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMarkdownFiles(full, rel));
    } else if (entry.isFile() && extname(entry.name).toLowerCase() === ".md") {
      results.push(rel);
    }
  }
  return results.sort();
}

export function readGraphCorpus(corpusDir: string): { docs: Map<string, CorpusDoc>; explicit: ExplicitLink[] } {
  const root = resolve(corpusDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Corpus directory does not exist: ${corpusDir}`);
  }

  const docs = new Map<string, CorpusDoc>();
  for (const rel of walkMarkdownFiles(root)) {
    const parts = rel.split("/");
    const fileName = parts[parts.length - 1];
    if (fileName === "log.md" || fileName === "_template.md" || parts.includes("inbox")) {
      continue;
    }

    const fullPath = join(root, ...parts);
    const text = readFileSync(fullPath, "utf-8");

    const fm = {
      tags: [] as string[],
      sources: [] as string[],
      type: "type/reference",
      status: "unspecified",
      description: "",
      title: "",
    };

    if (text.startsWith("---\n") || text.startsWith("---\r\n")) {
      const normalized = text.replace(/\r\n/g, "\n");
      const end = normalized.indexOf("\n---", 4);
      if (end !== -1) {
        const fmText = normalized.slice(4, end);
        let currentListKey: string | null = null;
        for (const line of fmText.split("\n")) {
          const stripped = line.trim();
          if (!stripped || stripped.startsWith("#")) continue;
          if (line.startsWith("  - ") || line.startsWith("- ")) {
            const val = line.slice(line.indexOf("-") + 1).trim().replace(/^["']|["']$/g, "");
            if (currentListKey === "tags") {
              if ((val.includes("/") || ALLOWED_TAG_PREFIXES.some(p => val.startsWith(p))) && !val.startsWith("http")) {
                fm.tags.push(val);
              }
            } else if (currentListKey === "sources" && val) {
              fm.sources.push(val);
            }
            continue;
          }
          const colonIdx = line.indexOf(":");
          if (colonIdx !== -1) {
            const k = line.slice(0, colonIdx).trim();
            const v = line.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, "");
            currentListKey = k;
            if (k === "title" && v) fm.title = v;
            else if (k === "type" && v) fm.type = v.startsWith("type/") ? v : `type/${v}`;
            else if (k === "status" && v) fm.status = v.toLowerCase();
            else if (k === "description" && v) fm.description = v;
          }
        }
      }
    }

    let title = fm.title;
    if (!title) {
      for (const line of text.split(/\r?\n/)) {
        if (line.startsWith("# ")) {
          title = line.slice(2).trim();
          break;
        }
      }
    }
    if (!title) {
      title = basename(fileName, extname(fileName));
    }

    const folder = parts.length > 1 ? parts[0] : "root";
    const isMoc = fileName === "index.md";

    let statusVal = fm.status as GraphDocStatus;
    if (statusVal === "unspecified") {
      const taggedStatuses = new Set<GraphDocStatus>();
      for (const tag of fm.tags) {
        if (tag.startsWith("status/")) {
          const candidate = tag.slice(7) as GraphDocStatus;
          if (VALID_STATUSES.has(candidate)) taggedStatuses.add(candidate);
        }
      }
      if (taggedStatuses.size === 1) {
        statusVal = [...taggedStatuses][0];
      }
    }
    if (!VALID_STATUSES.has(statusVal)) {
      statusVal = "unspecified";
    }

    docs.set(rel, {
      id: rel,
      title,
      folder,
      is_moc: isMoc,
      type: fm.type,
      status: statusVal,
      description: fm.description,
      tags: fm.tags,
      sources: fm.sources,
      path: rel,
      raw_text: text,
    });
  }

  const resolveTarget = (sourceRel: string, rawUrl: string): string | null => {
    if (rawUrl.startsWith("#") || rawUrl.includes("://") || rawUrl.startsWith("mailto:")) {
      return null;
    }
    let cleanPath = rawUrl.split("#")[0].split("?")[0];
    try {
      cleanPath = decodeURIComponent(cleanPath);
    } catch {
      return null;
    }
    const sourceParent = posix.dirname(sourceRel);
    const combined = sourceParent === "." ? cleanPath : `${sourceParent}/${cleanPath}`;
    const partsNorm: string[] = [];
    for (const part of combined.split("/")) {
      if (part === "..") {
        if (partsNorm.length > 0) partsNorm.pop();
      } else if (part !== "." && part !== "") {
        partsNorm.push(part);
      }
    }
    const resolved = partsNorm.join("/");
    for (const cand of [resolved, `${resolved}.md`, `${resolved}/index.md`]) {
      if (docs.has(cand)) return cand;
    }
    return null;
  };

  const explicit: ExplicitLink[] = [];
  const seenPairs = new Set<string>();
  for (const [rel, doc] of docs.entries()) {
    for (const line of doc.raw_text.split(/\r?\n/)) {
      const targets: string[] = [];
      for (const m of line.matchAll(LINK_RE)) {
        const matched = m[1] || m[2];
        if (matched) targets.push(matched);
      }
      for (const m of line.matchAll(WIKILINK_RE)) {
        if (m[1]) targets.push(m[1]);
      }
      for (const targetRaw of targets) {
        const target = resolveTarget(rel, targetRaw);
        if (target && target !== rel) {
          const pairKey = `${rel}\0${target}`;
          if (!seenPairs.has(pairKey)) {
            seenPairs.add(pairKey);
            explicit.push({
              source: rel,
              target,
              relation: doc.is_moc ? "routes_to" : "references",
            });
          }
        }
      }
    }
  }

  return { docs, explicit };
}

function loadBridges(bridgesPath?: string): SemanticBridge[] {
  if (!bridgesPath) return [];
  const parsed = JSON.parse(readFileSync(bridgesPath, "utf-8"));
  if (
    !Array.isArray(parsed) ||
    parsed.some(
      edge =>
        typeof edge !== "object" ||
        edge === null ||
        typeof edge.from !== "string" || !edge.from ||
        typeof edge.to !== "string" || !edge.to ||
        typeof edge.relation !== "string" || !edge.relation,
    )
  ) {
    throw new Error("Semantic bridges must be an array of from/to/relation objects");
  }
  return parsed as SemanticBridge[];
}

export function validateGraph(graph: KnowledgeGraph): void {
  if (graph.schema_version !== 1) {
    throw new Error("Unsupported graph schema_version");
  }
  const endpoints = new Set<string>();
  for (const node of graph.nodes) {
    if (!node.id || endpoints.has(node.id)) {
      throw new Error(`Duplicate or empty node ID: ${node.id}`);
    }
    endpoints.add(node.id);
  }
  const edgeIds = new Set<string>();
  for (const edge of graph.edges) {
    if (!endpoints.has(edge.from) || !endpoints.has(edge.to)) {
      throw new Error(`Unknown edge endpoint: ${edge.id}`);
    }
    if (edgeIds.has(edge.id)) {
      throw new Error(`Duplicate edge ID: ${edge.id}`);
    }
    edgeIds.add(edge.id);
  }
}

export function buildGraph(corpusDir: string, bridgesPath?: string): KnowledgeGraph {
  const { docs, explicit } = readGraphCorpus(corpusDir);
  const nodes: GraphNode[] = [];
  const concepts = new Map<string, GraphConceptType>();

  for (const doc of docs.values()) {
    nodes.push({
      id: doc.id,
      label: doc.title,
      category: doc.is_moc ? "moc" : "document",
      path: doc.path,
      type: doc.type,
      status: doc.status,
      description: doc.description,
      tags: doc.tags,
      sources: doc.sources,
    });
    for (const tag of doc.tags) {
      const slash = tag.indexOf("/");
      if (slash !== -1) {
        const ns = tag.slice(0, slash) as GraphConceptType;
        if (CONCEPT_NAMESPACES.has(ns)) {
          concepts.set(tag, ns);
        }
      }
    }
  }

  for (const [tag, ns] of [...concepts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    nodes.push({
      id: `tag:${tag}`,
      label: tag.slice(tag.indexOf("/") + 1),
      category: "concept",
      concept_type: ns,
      tags: [tag],
    });
  }

  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (
    source: string,
    target: string,
    relation: string,
    kind: GraphEdgeType,
    extra?: { description?: string; provenance?: string },
  ) => {
    const id = JSON.stringify([source, target, relation, kind]);
    if (seen.has(id)) return;
    seen.add(id);
    edges.push({ id, from: source, to: target, relation, type: kind, ...extra });
  };

  for (const link of explicit) {
    addEdge(link.source, link.target, link.relation, "explicit");
  }
  for (const doc of docs.values()) {
    for (const tag of doc.tags) {
      if (concepts.has(tag)) {
        addEdge(doc.id, `tag:${tag}`, "tagged_as", "tag_edge");
      }
    }
  }
  for (const bridge of loadBridges(bridgesPath)) {
    if (docs.has(bridge.from) && docs.has(bridge.to)) {
      addEdge(bridge.from, bridge.to, bridge.relation, "semantic", {
        description: bridge.description ?? "",
        provenance: "curated",
      });
    }
  }

  const graph: KnowledgeGraph = {
    schema_version: 1,
    vault_path: resolve(corpusDir),
    nodes,
    edges,
  };
  validateGraph(graph);
  return graph;
}

function renderViewerHtml(
  graph: KnowledgeGraph,
  targetDir: string,
  corpusDir: string,
  generatedAt: string,
  scopeLabel: string,
  portable: boolean,
): string {
  validateGraph(graph);
  const shell = readFileSync(join(GRAPH_ASSETS_DIR, "template.html"), "utf-8");
  const css = readFileSync(join(GRAPH_ASSETS_DIR, "styles.css"), "utf-8");
  const bundle = readFileSync(join(GRAPH_ASSETS_DIR, "okf-graph-2d.js"), "utf-8");
  if (bundle.toLowerCase().includes("</script")) {
    throw new Error("Unsafe script closing sequence in viewer bundle");
  }

  const viewerGraph: KnowledgeGraph = {
    schema_version: graph.schema_version,
    ...(portable ? {} : { vault_path: graph.vault_path }),
    nodes: graph.nodes.map(node => {
      const clone: GraphNode = { ...node };
      if (clone.path) {
        clone.path = toPosix(relative(resolve(targetDir), join(resolve(corpusDir), clone.id)));
      }
      return clone;
    }),
    edges: graph.edges,
  };

  const payload = JSON.stringify(viewerGraph)
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e");
  const marker = "  <!-- Graph app script is injected by build_okf_graph_view. -->";
  if (!shell.includes(marker)) {
    throw new Error("Missing viewer insertion point");
  }

  const injected =
    `<script id="okf-graph-data" type="application/json">${payload}</script>\n` +
    `<script>const graphDataElement = document.getElementById("okf-graph-data");` +
    `const graphData = JSON.parse(graphDataElement.textContent);` +
    `const graphBaseUrl = location.href.startsWith("about:") ? "file:///" : location.href;` +
    `for (const node of graphData.nodes) {` +
    ` if (node.path) node.path = new URL(node.path.split("/").map(encodeURIComponent).join("/"), graphBaseUrl).href;` +
    `}` +
    `graphDataElement.textContent = JSON.stringify(graphData);</script>\n` +
    `<script>${bundle}</script>`;

  const generatedDate = generatedAt.slice(0, 10);
  const statusAside =
    `<aside id="graph-generation" title="생성 시각: ${escapeHtml(generatedAt)}" ` +
    `style="position:fixed;bottom:8px;left:8px;z-index:9999;` +
    `background:#171923;color:white;padding:6px 10px;font:12px sans-serif">` +
    `그래프 생성일: <time datetime="${escapeHtml(generatedAt)}">${escapeHtml(generatedDate)}</time> · ` +
    `입력: ${escapeHtml(scopeLabel)}</aside>`;

  let html = shell.replace("__GRAPH_CSS__", css).replace(marker, injected);
  html = html.replace("</body>", `${statusAside}\n</body>`);
  if (!html.includes('<script id="okf-graph-data" type="application/json">') || !html.includes("</html>")) {
    throw new Error("Generated viewer is incomplete");
  }
  return html;
}

function atomicWriteFile(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = join(dir, `.tmp-graph-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.html`);
  try {
    writeFileSync(tempPath, content, "utf-8");
    renameSync(tempPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function openInBrowser(htmlPath: string): void {
  const url = pathToFileURL(resolve(htmlPath)).href;
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
  child.unref();
}

export function runGraph(options: GraphOptions) {
  const corpusDir = resolve(options.project);
  if (!options.skipValidate) {
    const validation = validateBundle(corpusDir, true);
    if (validation.code !== 0) {
      return {
        ok: false,
        code: validation.code,
        action: "graph",
        changed: false,
        bundle_root: corpusDir,
        diagnostics: validation.diagnostics,
        next: "Fix strict validation diagnostics before building the knowledge graph.",
      };
    }
  }

  const graph = buildGraph(corpusDir, options.bridges);
  const generatedAt = localIsoTimestamp();
  const scopeLabel = options.scopeLabel?.trim() || toPosix(relative(process.cwd(), corpusDir) || options.project);

  let outDir: string | null = null;
  let outHtmlPath: string | null = null;
  if (options.out) {
    outDir = resolve(options.out);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "knowledge-graph.json"), `${JSON.stringify(graph, null, 2)}\n`, "utf-8");
    outHtmlPath = join(outDir, "okf-graph.html");
    const runHtml = renderViewerHtml(graph, outDir, corpusDir, generatedAt, scopeLabel, false);
    atomicWriteFile(outHtmlPath, runHtml);
    writeFileSync(
      join(outDir, "generation.json"),
      `${JSON.stringify({ generated_at: generatedAt, input_scope: scopeLabel }, null, 2)}\n`,
      "utf-8",
    );
  }

  let publishedHtml: string | null = null;
  if (options.publish) {
    publishedHtml = resolve(options.publish);
    const portableHtml = renderViewerHtml(graph, dirname(publishedHtml), corpusDir, generatedAt, scopeLabel, true);
    atomicWriteFile(publishedHtml, portableHtml);
  }

  const openTarget = publishedHtml ?? outHtmlPath;
  if (!options.noBrowser && openTarget) {
    openInBrowser(openTarget);
  }

  return {
    ok: true,
    code: 0,
    action: "graph",
    changed: Boolean(outDir || publishedHtml),
    bundle_root: corpusDir,
    generated_at: generatedAt,
    input_scope: scopeLabel,
    node_count: graph.nodes.length,
    edge_count: graph.edges.length,
    out_dir: outDir,
    published_html: publishedHtml,
  };
}

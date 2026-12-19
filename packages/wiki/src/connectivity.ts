import { posix, relative, resolve, sep } from "node:path";
import { bundleRoot, compare, digest } from "./bundle.js";
import { stableJson } from "./canonical.js";
import { inspect } from "./inspect.js";
import { artifact, object, readJson, required, writeJson } from "./ingest-plan.js";

interface Options {
  project: string;
  graph?: string;
  inspection?: string;
  version?: string;
  output: string;
  graphOutput?: string;
}

export function connectivity(options: Options) {
  const root = bundleRoot(options.project);
  const fresh = inspect(root, false).payload;
  const records = new Map(fresh.files.filter(file => !file.error).map(file => [file.path, file]));
  if (!fresh.evidence_artifact_digest || !records.has("index.md")) throw new Error("Bundle index cannot be inspected");
  if (options.inspection) {
    const saved = readJson(root, options.inspection);
    if (saved.schema_version !== 1 || saved.bundle_root !== root || stableJson(saved.files) !== stableJson(fresh.files)) {
      throw new Error("Inspect artifact is stale or refers to another bundle");
    }
  }
  const markdown = new Map([...records.keys()].map(path => [path, new Set<string>()]));
  const outgoing = new Map([...records.keys()].map(path => [path, new Set<string>()]));
  const extracted = [];
  for (const [source, record] of records) {
    for (const link of record.links ?? []) {
      const target = link.bundle_path;
      if (!link.internal || typeof target !== "string" || target === source || !records.has(target)) continue;
      outgoing.get(source)!.add(target);
      markdown.get(source)!.add(target);
      markdown.get(target)!.add(source);
      extracted.push({ source, target, confidence: "EXTRACTED", confidence_score: 1,
        source_file: source, source_location: `offset:${link.start}` });
    }
  }
  const graph = options.graph ? readJson(root, options.graph) : { schema_version: 1,
    nodes: [...records.keys()].map(path => ({ id: path, source_file: path })), links: extracted };
  if (options.graph && options.version !== "0.9.65") throw new Error("Expected Graphify producer version 0.9.65");
  if ((graph.schema_version ?? 1) !== 1 || !Array.isArray(graph.nodes) || !graph.nodes.length || !Array.isArray(graph.links)) {
    throw new Error("Expected a nonempty node-link graph");
  }
  const graphVersion = options.graph ? options.version : null;
  const inputPath = (input: unknown) => {
    if (typeof input !== "string" || !input || input.split(/[\\/]/u).includes("..")) return null;
    const path = relative(root, resolve(root, input)).split(sep).join("/");
    return records.has(path) ? path : null;
  };
  const mapping = new Map<string, string>();
  const ids = new Set<string>();
  const excluded: { node: string; reason: string }[] = [];
  const communities = new Map<string, Set<string>>();
  const nodes = graph.nodes.map(value => object(value, "node")).sort((a, b) => compare(String(a.id), String(b.id)));
  for (const node of nodes) {
    const id = required(node.id, "node id");
    if (ids.has(id) || typeof node.source_file !== "string") throw new Error("Invalid or duplicated node");
    ids.add(id);
    if (node.community != null && typeof node.community !== "string" && !Number.isInteger(node.community)) {
      throw new Error("Invalid community identifier");
    }
    const file = inputPath(node.source_file);
    if (!file) { excluded.push({ node: id, reason: "unmapped-or-unsafe-source" }); continue; }
    mapping.set(id, file);
    if (node.community != null) {
      const community = String(node.community);
      if (!communities.has(community)) communities.set(community, new Set());
      communities.get(community)!.add(file);
    }
  }
  const mapped = [...new Set(mapping.values())].sort(compare);
  if (!mapped.length) throw new Error("No graph nodes map to readable bundle documents");
  const neighbors = new Map(mapped.map(path => [path, new Set<string>()]));
  const findings: Record<string, unknown>[] = [];
  const recommendations: { id: string; kind: string; source: string; target: string; evidence: unknown[];
    confidence: string; rationale: string; requires_approval: boolean }[] = [];
  const nearest = (path: string) => {
    for (let folder = posix.dirname(path); ; folder = posix.dirname(folder)) {
      const candidate = posix.join(folder, "index.md");
      if (candidate !== path && records.has(candidate)) return candidate;
      if (folder === ".") return null;
    }
  };
  const tags = (path: string) => {
    const raw = records.get(path)?.tags;
    return Array.isArray(raw) ? raw.map(String) : [];
  };
  const recommend = (kind: string, source: string, target: string, evidence: unknown[], confidence: string, rationale: string) =>
    recommendations.push({ id: digest(stableJson([kind, source, target])).slice(7, 27), kind, source, target,
      evidence, confidence, rationale, requires_approval: true });
  const pairs = new Map<string, { source: string; target: string; evidence: unknown[] }>();
  const edges = graph.links.map(value => object(value, "edge")).sort((a, b) => compare(stableJson(a), stableJson(b)));
  for (const edge of edges) {
    const from = required(edge.source, "source id");
    const to = required(edge.target, "target id");
    const score = edge.confidence_score;
    if (!ids.has(from) || !ids.has(to) || !["EXTRACTED", "INFERRED", "AMBIGUOUS"].includes(String(edge.confidence)) ||
        typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 1) throw new Error("Invalid graph edge");
    const source = mapping.get(from);
    const target = mapping.get(to);
    if (!source || !target || source === target) continue;
    neighbors.get(source)!.add(target);
    neighbors.get(target)!.add(source);
    const path = inputPath(edge.source_file);
    const located = typeof edge.source_location === "string" && edge.source_location.trim() && (path === source || path === target);
    const linked = outgoing.get(source)!.has(target) || outgoing.get(target)!.has(source);
    const evidence = { graph_source: from, graph_target: to, confidence: edge.confidence, confidence_score: score,
      source_file: path, source_location: located ? edge.source_location : null, markdown_link_verified: linked,
      source_index: nearest(source), target_index: nearest(target), shared_tags: tags(source).filter(tag => tags(target).includes(tag)).sort(compare) };
    if (edge.confidence === "AMBIGUOUS" || score < 0.7 || !located) {
      findings.push({ kind: "audit-only", source, target, evidence });
    } else if (!linked) {
      const pair = [source, target].sort(compare);
      const key = JSON.stringify(pair);
      if (!pairs.has(key)) pairs.set(key, { source: pair[0], target: pair[1], evidence: [] });
      pairs.get(key)!.evidence.push(evidence);
    }
  }
  for (const item of pairs.values()) recommend("add-link", item.source, item.target, item.evidence, "review-required",
    "Verify the source passages and folder purpose before linking.");
  for (const path of mapped) {
    const degree = neighbors.get(path)!.size;
    if (degree <= 1 && !["index.md", "log.md"].includes(posix.basename(path))) {
      findings.push({ kind: degree ? "low-degree" : "isolated", source: path, graph_degree: degree, markdown_degree: markdown.get(path)!.size });
      const index = nearest(path);
      if (index && !outgoing.get(index)!.has(path)) recommend("moc-review", index, path,
        [{ nearest_index: index, linked_from_index: false, tags: tags(path) }], "structural", "Review placement and the nearest routing index.");
    }
    if (degree >= Math.max(5, Math.ceil(mapped.length * 0.8))) findings.push({ kind: "hub-review", source: path,
      graph_degree: degree, routing_role: posix.basename(path) === "index.md" });
  }
  for (const [community, documents] of communities) {
    const folders = [...new Set([...documents].map(path => posix.dirname(path)))].sort(compare);
    if (folders.length > 1) findings.push({ kind: "cross-folder-community-review", community,
      documents: [...documents].sort(compare), folders });
  }
  const countEdges = (items: Map<string, Set<string>>) => [...items.values()].reduce((sum, set) => sum + set.size, 0) / 2;
  const result = { schema_version: 1, ok: true, code: 0, action: "graph-connectivity-plan", changed: false,
    source: { graphify_version: graphVersion, version_evidence: options.graph ? "caller-declared" : "local TypeScript extraction",
      graph_digest: digest(stableJson(graph)), bundle_root: root, bundle_digest: digest(stableJson(fresh.files)),
      freshness: options.graph ? "Inspect verified; verify external graph freshness before editing." : "Extracted from the current bundle." },
    coverage: { markdown_documents: fresh.files.length, mapped_documents: mapped.length,
      unmapped_documents: fresh.files.map(file => file.path).filter(path => !mapped.includes(path)).sort(compare), excluded_nodes: excluded },
    metrics: { graph_document_edges: countEdges(neighbors), markdown_document_edges: countEdges(markdown),
      documents: Object.fromEntries([...records.keys()].sort(compare).map(path => [path, { graph_degree: neighbors.get(path)?.size ?? null,
        markdown_degree: markdown.get(path)!.size }])) },
    findings: findings.sort((a, b) => compare(stableJson(a), stableJson(b))),
    recommendations: recommendations.sort((a, b) => compare(a.id, b.id)),
    next: "Review evidence and approve selected items before any knowledge edit." };
  const output = artifact(root, options.output);
  if (options.graphOutput) {
    const graphOutput = artifact(root, options.graphOutput);
    if (graphOutput === output) throw new Error("Graph and connectivity plan outputs must differ");
    writeJson(graphOutput, graph);
  }
  writeJson(output, result);
  return result;
}

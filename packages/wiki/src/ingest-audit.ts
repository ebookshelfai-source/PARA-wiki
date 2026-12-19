import { readFileSync } from "node:fs";
import { dirname, isAbsolute, posix, relative, sep } from "node:path";
import { compare, digest } from "./bundle.js";
import { body, links, listPaths, metadata, readText, resolveLink, safePath } from "./ingest-graph.js";

function add(counts: Record<string, number>, key: string) {
  counts[key] = (counts[key] ?? 0) + 1;
}

export function linkAudit(root: string, processed: boolean) {
  const { paths, excluded } = listPaths(root, processed);
  const files = new Set(paths);
  const counts: Record<string, number> = Object.create(null);
  const outside: Record<string, number> = Object.create(null);
  const groups = new Map<string, { kind: string; raw: string; status: string; outside_kind?: string; suggested_url?: string;
    candidates: string[]; occurrences: { path: string; line: number; candidates?: string[] }[] }>();
  let scanned = 0;
  for (const source of paths) {
    if (source.startsWith("inbox/") || !/\.md$/iu.test(source)) continue;
    let content;
    try { content = readText(root, source); } catch (cause) {
      excluded.push({ path: source, reason: String(cause) });
      continue;
    }
    scanned++;
    for (const link of links(content)) {
      const result = resolveLink(source, link, files, root);
      let status: string = result.status;
      let suggested: string | undefined;
      if (result.status === "resolved" && result.target.startsWith("inbox/")) status = "transient-target";
      else if (result.status === "resolved" && link.kind === "markdown") {
        const path = link.raw.split(/[?#]/u, 1)[0];
        if (/%2[6BC]/iu.test(path)) {
          status = "obsidian-encoding";
          if (!/%(?:2[34F]|3[ABDF]|40)/iu.test(path) && !/%(?![0-9a-f]{2})/iu.test(link.raw)) {
            try {
              decodeURIComponent(link.raw);
              const fixed = path.replace(/%2[6BC]/giu, value => decodeURIComponent(value));
              if (!/&[a-z][a-z0-9]+;/iu.test(fixed)) suggested = fixed + link.raw.slice(path.length);
            } catch {}
          }
        }
      }
      if (["resolved", "external", "fragment"].includes(status)) continue;
      const outsideKind = result.status === "outside" ? result.outside_kind : undefined;
      if (outsideKind) add(outside, outsideKind);
      add(counts, status);
      const key = JSON.stringify([status, outsideKind ?? "", link.raw, link.kind]);
      if (!groups.has(key)) groups.set(key, { kind: link.kind, raw: link.raw, status,
        ...(outsideKind ? { outside_kind: outsideKind } : {}), ...(suggested ? { suggested_url: suggested } : {}),
        candidates: [], occurrences: [] });
      const group = groups.get(key)!;
      const candidates = "candidates" in result ? result.candidates : result.status === "resolved" ? [result.target] : [];
      group.candidates = [...new Set([...group.candidates, ...candidates])].sort(compare);
      group.occurrences.push({ path: source, line: link.line, ...(candidates.length ? { candidates } : {}) });
    }
  }
  const issues = [...groups.values()].sort((a, b) => compare(a.status, b.status) ||
    compare(a.outside_kind ?? "", b.outside_kind ?? "") || compare(a.raw, b.raw) || compare(a.kind, b.kind));
  return { bundle_root: root, root_index_digest: digest(readText(root, "index.md")),
    scope: processed ? "canonical Markdown and processed archives (resource/inbox/_processed); active inbox excluded" :
      "canonical Markdown only; inbox and processed archives (inbox/_processed, resource/inbox/_processed) excluded",
    include_processed: processed, summary: { scanned_documents: scanned, unique_issues: issues.length,
      occurrences: Object.values(counts).reduce((a, b) => a + b, 0), by_status: counts,
      ...(Object.keys(outside).length ? { by_outside_kind: outside } : {}) }, issues, excluded };
}

function csv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let column = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { column += char; i++; }
      else if (!column || quoted) quoted = !quoted;
      else column += char;
    } else if (!quoted && (char === "," || char === "\r" || char === "\n")) {
      row.push(column);
      column = "";
      if (char !== ",") {
        if (char === "\r" && text[i + 1] === "\n") i++;
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else column += char;
  }
  if (quoted) throw new Error("Unclosed CSV field");
  if (column || row.length) rows.push([...row, column]);
  return rows;
}

export function auditManifest(root: string, manifest: string, archiveRoot: string) {
  safePath(root, archiveRoot);
  if (!archiveRoot.startsWith("inbox/_processed/")) throw new Error("archive-root must be beneath inbox/_processed/");
  const { paths, excluded } = listPaths(root, true);
  const files = new Set(paths);
  const active = new Set(paths.filter(path => !path.startsWith("inbox/_processed/")));
  const [header = [], ...rows] = csv(readFileSync(manifest, "utf8"));
  const sourceIndex = header.indexOf("source");
  const targetIndex = header.indexOf("destination");
  if (sourceIndex < 0 || targetIndex < 0) throw new Error("Manifest needs source and destination columns");
  const normalize = (input: string) => {
    let path = input;
    if (isAbsolute(path)) path = relative(root, path).split(sep).join("/");
    else {
      for (let parent = dirname(root); parent !== dirname(parent); parent = dirname(parent)) {
        const prefix = relative(parent, root).split(sep).join("/") + "/";
        if (path.startsWith(prefix)) { path = path.slice(prefix.length); break; }
      }
    }
    safePath(root, path);
    return path;
  };
  const folders: Record<string, number> = Object.create(null);
  const descriptions: Record<string, number> = Object.create(null);
  const items = rows.map(row => {
    const source = normalize(row[sourceIndex]);
    const target = normalize(row[targetIndex]);
    if (!source.startsWith("inbox/")) throw new Error("Manifest source is outside inbox");
    const archive = archiveRoot + "/" + source.slice(6);
    safePath(root, archive);
    const canonical = files.has(target);
    const archived = files.has(archive);
    const findings: string[] = [];
    const entry = { original_source: source, canonical: target, archive, canonical_exists: canonical, archive_exists: archived,
      semantic_status: "not_reviewed", findings, ...(archived ? { archive_digest: digest(readText(root, archive)) } : {}) };
    if (!canonical) return { ...entry, status: null, unresolved_links: [] };
    const content = readText(root, target);
    const fields = metadata(content);
    const length = [...body(content).trim()].length;
    add(folders, posix.dirname(target));
    add(descriptions, String(fields.description ?? ""));
    const refs = fields.sources ?? [];
    const resolutions = (typeof refs === "string" ? [refs] : refs).map(raw => ({ value: raw,
      canonical_resolution: resolveLink(target, { kind: "markdown", raw }, files), legacy_inbox_exists: files.has("inbox/" + raw) }));
    if (resolutions.every(item => !["resolved", "external"].includes(item.canonical_resolution.status) && !item.legacy_inbox_exists)) {
      findings.push("unresolvable_declared_sources");
    }
    if (length < 100) findings.push("short_body_review");
    const unresolved = links(content).flatMap(link => {
      const result = resolveLink(target, link, active);
      return ["resolved", "external", "fragment"].includes(result.status) ? [] : [{ raw: link.raw, line: link.line, ...result }];
    });
    return { ...entry, canonical_digest: digest(content), type: fields.type ?? null, status: fields.status ?? null,
      body_chars: length, sources: resolutions, unresolved_links: unresolved };
  });
  return { scope: "structural provenance and retrieval audit; semantic correctness requires reading each note",
    manifest, bundle_root: root, items, excluded, summary: { total: items.length,
      canonical_present: items.filter(item => item.canonical_exists).length, archive_present: items.filter(item => item.archive_exists).length,
      draft: items.filter(item => item.status === "draft").length,
      unresolvable_sources: items.filter(item => item.findings.includes("unresolvable_declared_sources")).length,
      short_body_review: items.filter(item => item.findings.includes("short_body_review")).length,
      unresolved_link_references: items.reduce((n, item) => n + item.unresolved_links.length, 0),
      semantic_reviewed: 0, folders, descriptions } };
}

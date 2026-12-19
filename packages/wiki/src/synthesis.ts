import { existsSync } from "node:fs";
import { posix } from "node:path";
import { digest, linesOf } from "./bundle.js";
import { body, metadata, readText, relativeUrl, safePath } from "./ingest-graph.js";
import { draft } from "./ingest-plan.js";
import { review } from "./source-review.js";

interface Options {
  root: string;
  sources: string[];
  target: string;
  title: string;
  description?: string;
  tags: string[];
  status?: string;
  emitReviews?: boolean;
}

export function synthesize(options: Options) {
  const { root, sources, target, title, tags } = options;
  if (!target.startsWith("resource/") || target.startsWith("resource/reports/") ||
      tags.includes("type/report") || !target.endsWith(".md")) throw new Error("Synthesis requires a non-time-series resource document.");
  if (sources.length < 2 || new Set(sources).size !== sources.length || sources.includes(target)) {
    throw new Error("Synthesis requires at least two distinct sources outside the target.");
  }
  const file = safePath(root, target);
  const existing = existsSync(file) ? readText(root, target) : null;
  const existingMeta = existing === null ? {} : metadata(existing);
  if (existingMeta.type === "type/report" || existingMeta.tags?.includes("type/report")) {
    throw new Error("Cannot synthesize into an existing time-series report");
  }
  const sourceText = new Map(sources.map(path => [path, readText(root, path)]));
  const dates = new Map<string, string[]>();
  const numbers = new Map<string, { source_path: string; source_digest: string; value: string; unit: string; line: number; excerpt: string }[]>();
  const claims: { claim: string; source_path: string; source_digest: string; locator: { line: number } }[] = [];
  for (const [path, text] of sourceText) {
    const found = [...new Set([...text.matchAll(/\b20\d{2}[-./]\d{1,2}[-./]\d{1,2}\b/gu)].map(match => match[0]))].sort();
    if (found.length) dates.set(path, found);
    const revision = digest(text);
    linesOf(text).forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith("#")) return;
      for (const match of line.matchAll(/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|원|만원|억원|명|건|개|MB|GB|ms|초|페이지)(?=\s|$|[.,;:!?\)])/gu)) {
        const [, value, unit] = match;
        if (!numbers.has(unit)) numbers.set(unit, []);
        numbers.get(unit)!.push({ source_path: path, source_digest: revision, value, unit, line: i + 1, excerpt: line.slice(0, 160) });
      }
      if (line.length >= 12) claims.push({ claim: line.slice(0, 240), source_path: path, source_digest: revision, locator: { line: i + 1 } });
    });
  }
  const conflicts: { kind: string; target: string; evidence: Record<string, unknown> }[] = [];
  if (dates.size >= 2 && new Set([...dates.values()].flat()).size >= 2) {
    conflicts.push({ kind: "conflict", target, evidence: { conflict_type: "date_mismatch", by_source: Object.fromEntries(dates) } });
  }
  for (const [unit, entries] of numbers) {
    if (new Set(entries.map(entry => entry.source_path)).size >= 2 && new Set(entries.map(entry => entry.value)).size >= 2) {
      conflicts.push({ kind: "conflict", target, evidence: { conflict_type: "numeric_mismatch", unit, entries } });
    }
  }
  const notes = claims.slice(0, 30).map(claim => `- ${claim.claim} (\`${claim.source_path}\` L${claim.locator.line})`);
  if (conflicts.length) notes.push("", "### 검토 필요한 충돌 항목", "", ...conflicts.map(item => `- \`${item.evidence.conflict_type}\``));
  const markdown = [`# ${title}`, "", "## 합성 요약 (근거 포함)", "", ...notes, ""].join("\n");
  const synthesis = { target_path: target, topic_title: title, source_count: sources.length, claims, conflicts, proposed_markdown: markdown };
  const reviewResult = () => options.emitReviews && conflicts.length ? {
    review_result: review({ project: root, proposedFindings: conflicts }),
  } : {};
  if (existing !== null) {
    const addition = [`## 누적 합성 보강 (${title})`, "", ...notes, ""].join("\n");
    const merged = existing.trimEnd() + "\n\n" + addition;
    const before = linesOf(existing);
    const after = linesOf(merged);
    return { mode: "existing_staged_merge", target_path: target, target_digest: digest(existing),
      proposed_markdown: merged, diff: [`--- a/${target}`, `+++ b/${target}`, `@@ -1,${before.length} +1,${after.length} @@`,
        ...before.map(line => "-" + line), ...after.map(line => "+" + line), ""].join("\n"),
      requires_confirmation: true, conflicts, synthesis, ...reviewResult() };
  }
  const plan = draft(root, sources);
  const index = posix.join(posix.dirname(target), "index.md");
  plan.read_set[index] = digest(readText(root, index));
  const evidence = [...sourceText].map(([path, text]) => {
    const quote = linesOf(body(text)).find(line => !!line.trim())?.trim();
    if (!quote) throw new Error(`Source body is empty: ${path}`);
    plan.read_set[path] = digest(text);
    return { path, quote };
  });
  const primary = sources[0];
  const items = plan.items.map((item, i) => i === 0 ? { ...item, decision: "promote", target,
    metadata: { title, description: options.description || `${title} 다문서 합성 참조 문서`, type: "type/reference",
      status: options.status === "stable" ? "stable" : "draft", tags: [...new Set([...tags, "type/reference"])],
      sources: sources.slice(1).map(path => relativeUrl(root, primary, path)) },
    body: markdown.trim(), assessment: { purpose: "resource", rationale: `${sources.length}개 출처를 합성합니다.`,
      alternative: "개별 노트로 분리 보관.", relations_review: "대상 색인과 원문 출처를 등록합니다." },
    review: { verdict: "ready", reason: "출처별 인용 확인을 위한 합성 초안." }, evidence,
  } : { ...item, decision: "defer", reason: `Synthesized into ${target} via ${primary}.` });
  return { mode: "new_ingest_plan", target_path: target, plan: { ...plan, items }, conflicts, synthesis, ...reviewResult() };
}

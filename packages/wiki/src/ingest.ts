import { lstatSync } from "node:fs";
import { posix } from "node:path";
import { parseArgs } from "node:util";
import { bundleRoot } from "./bundle.js";
import { remoteVisibility } from "./git.js";
import { auditManifest, linkAudit } from "./ingest-audit.js";
import { neighborhood, readLines, retrieveList } from "./ingest-graph.js";
import { approvalId, artifact, buildPlan, directionContext, draft, object, readJson, required,
  writeArtifact, writeJson } from "./ingest-plan.js";
import { apply, recover } from "./ingest-transaction.js";

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function render(preview: Record<string, unknown>, format: string, proposals?: Record<string, unknown>) {
  const review = object(preview.review, "preview review");
  if (!Array.isArray(review.documents) || !Array.isArray(review.removed_sources) || !Array.isArray(preview.assets) ||
      !Array.isArray(preview.deferred)) throw new Error("Invalid preview review records");
  const existing = object(review.existing_document_changes, "existing document changes");
  const indexes = object(review.index_changes, "index changes");
  const documents = review.documents.map(value => object(value, "document"));
  const rows = documents.map(doc => [String(object(doc.metadata, "metadata").title ?? doc.target), "등록", String(doc.placement_reason)]);
  for (const path of Object.keys(existing)) rows.push([posix.basename(path, ".md"), "수정", "본문 또는 연결 변경"]);
  for (const path of Object.keys(indexes)) rows.push([posix.dirname(path) + " 색인", "수정", "문서 연결 갱신"]);
  const summary = [
    `문서 ${documents.length}건 등록, 기존 문서 ${Object.keys(existing).length}건·색인 ${Object.keys(indexes).length}건 변경을 제안합니다.`,
    "", "| 문서 | 처리 | 핵심 변화 |", "|---|---|---|",
    ...rows.slice(0, 5).map(row => "| " + row.map(text => escape(text).replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ") + " |"),
    "", `원문 이동 ${review.removed_sources.length}건, 첨부 ${preview.assets.length}건, 보류 ${preview.deferred.length}건.`,
    preview.apply_ready ? "이 결과의 문서·색인 변경과 원문 보관을 적용할까요?" : "검증 오류를 해결한 새 dry-run이 필요합니다.",
  ].join("\n");
  const details: [string, string][] = [];
  for (const document of documents) {
    const { final_document, ...context } = document;
    details.push([String(document.target), JSON.stringify(context, null, 2) + "\n\n최종 본문\n\n" + String(final_document)]);
  }
  for (const [path, content] of Object.entries({ ...existing, ...indexes })) details.push([path, String(content)]);
  for (const [key, label] of [["promoted", "원문 보관"], ["assets", "첨부 처리"], ["deferred", "보류"],
    ["changed_paths", "전체 변경 경로"], ["rules_context", "적용 규칙"], ["structural_validation", "검증 결과"]]) {
    details.push([label, JSON.stringify(preview[key], null, 2)]);
  }
  details.push(["전체 diff", String(preview.diff)]);
  let proposalText = "";
  if (proposals) {
    if (!Array.isArray(proposals.proposals)) throw new Error("proposals must be a list");
    const rows = proposals.proposals.map(input => {
      const rule = object(input, "rule proposal");
      if (!["분류·배치", "문서 구조", "연결·색인", "표현·표시"].includes(String(rule.category)) ||
          !["추가", "수정"].includes(String(rule.operation))) throw new Error("Invalid rule proposal category or operation");
      if (rule.operation === "수정") required(rule.before, "rule.before");
      return `- ${rule.category} / ${rule.operation}: ${required(rule.statement, "rule.statement")} (${required(rule.scope, "rule.scope")}, ${required(rule.reason, "rule.reason")})`;
    });
    if (rows.length) {
      proposalText = ["규칙 업데이트 제안", ...rows, "규칙 변경도 저장할까요?"].join("\n");
      details.push(["규칙 변경 상세", JSON.stringify(proposals.proposals, null, 2)]);
    }
  }
  if (format === "summary") return [summary, proposalText].filter(Boolean).join("\n\n") + "\n";
  if (format === "html") return '<!doctype html><html lang="ko"><meta charset="utf-8"><title>지식 변경 검토</title><body><pre>' +
    escape(summary) + "</pre>" + details.map(([title, value]) =>
    `<details><summary>${escape(title)}</summary><pre>${escape(value)}</pre></details>`).join("") +
    (proposalText ? "<pre>" + escape(proposalText) + "</pre>" : "") + "</body></html>\n";
  if (format !== "markdown") throw new Error("Unknown review format");
  const fenced = (value: string) => {
    const fence = "`".repeat(Math.max(3, ...[...value.matchAll(/`+/gu)].map(match => match[0].length + 1)));
    return `${fence}\n${value}\n${fence}`;
  };
  return [summary, ...details.map(([title, value]) =>
    `<details>\n<summary>${escape(title)}</summary>\n\n${fenced(value)}\n\n</details>`), proposalText].filter(Boolean).join("\n\n") + "\n";
}

function integer(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`Invalid integer: ${value}`);
  return Number(value);
}

export function ingest(args: string[], defaultBundle: string) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    project: { type: "string" }, offset: { type: "string" }, limit: { type: "string" }, "include-processed": { type: "boolean" },
    query: { type: "string" }, tag: { type: "string" }, path: { type: "string" }, "start-line": { type: "string" },
    "max-chars": { type: "string" }, depth: { type: "string" }, source: { type: "string", multiple: true },
    output: { type: "string" }, "target-dir": { type: "string" }, plan: { type: "string" }, preview: { type: "string" },
    format: { type: "string" }, "rule-proposals": { type: "string" }, receipt: { type: "string" },
    "approved-preview": { type: "string" }, journal: { type: "string" }, manifest: { type: "string" }, "archive-root": { type: "string" },
  } });
  const [operation] = positionals;
  const base = { ok: true, code: 0, action: "ingest-" + (operation ?? "unknown"), changed: false };
  try {
    if (positionals.length !== 1) throw new Error("Expected one ingest operation");
    const project = values.project ?? defaultBundle;
    if (lstatSync(project, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Symlinked bundle roots are not supported");
    const root = bundleRoot(project);
    const path = (input: unknown, key: string) => artifact(root, required(input, "--" + key));
    let result;
    switch (operation) {
      case "inventory":
      case "catalog":
        result = retrieveList(root, operation, values["include-processed"] ?? false, integer(values.offset, 0),
          integer(values.limit, 50), values.query, values.tag);
        break;
      case "read":
        result = readLines(root, required(values.path, "--path"), integer(values["start-line"], 1),
          integer(values.limit, 200), integer(values["max-chars"], 6000));
        break;
      case "graph":
        result = neighborhood(root, required(values.path, "--path"), integer(values.depth, 1), integer(values.limit, 50));
        break;
      case "draft": {
        const plan = draft(root, values.source ?? []);
        const output = path(values.output, "output");
        const direction = directionContext(root, values["target-dir"]);
        writeJson(output, plan);
        result = { plan: output, item_count: plan.items.length, decisions: "pending", direction_context: direction };
        break;
      }
      case "preview":
      case "dry-run": {
        const built = buildPlan(root, readJson(root, required(values.plan, "--plan")));
        const output = path(values.output, "output");
        writeJson(output, built.preview);
        const { diff, ...summary } = built.preview;
        result = { ...summary, preview: output };
        break;
      }
      case "render": {
        const expected = readJson(root, required(values.preview, "--preview"));
        if (expected.bundle_root !== root || expected.approval_id !== approvalId(expected)) throw new Error("Preview bundle or approval digest mismatch");
        const proposals = values["rule-proposals"] ? readJson(root, values["rule-proposals"]) : undefined;
        const output = path(values.output, "output");
        const format = values.format ?? "markdown";
        writeArtifact(output, render(expected, format, proposals));
        result = { report: output, format, approval_id: expected.approval_id, rules_saved: false, requires_confirmation: true };
        break;
      }
      case "apply":
        result = apply(root, readJson(root, required(values.plan, "--plan")), readJson(root, required(values.preview, "--preview")),
          required(values["approved-preview"], "--approved-preview after user confirmation"), path(values.receipt, "receipt"));
        break;
      case "recover":
        result = recover(root, required(values.journal, "--journal"));
        break;
      case "audit": {
        const report = auditManifest(root, path(values.manifest, "manifest"), required(values["archive-root"], "--archive-root"));
        const output = path(values.output, "output");
        writeJson(output, report);
        result = { report: output, summary: report.summary };
        break;
      }
      case "link-audit":
        result = linkAudit(root, values["include-processed"] ?? false);
        break;
      default:
        throw new Error(`Unknown ingest operation: ${operation}`);
    }
    const visibility = remoteVisibility(root);
    return { ...base, ...result, remote_visibility: visibility, ...(visibility.warning ? { remote_warning: visibility.warning } : {}) };
  } catch (cause) {
    return { ...base, ok: false, code: 2, message: cause instanceof Error ? cause.message : String(cause),
      next: "Read the source and context before correcting the plan. Use recover for an interrupted journal." };
  }
}

#!/usr/bin/env node
import { benchmark } from "./benchmark.js";
import { bundleRoot, defaultBundlePath, isHostProject } from "./bundle.js";
import { readCompatibility } from "./compatibility.js";
import { remoteVisibility } from "./git.js";
import { runGraph } from "./graph.js";
import { initialize, runOperation } from "./operations.js";
import { connectivity } from "./connectivity.js";
import { convertFile, pageIndex } from "./convert.js";
import { synthesize } from "./synthesis.js";
import { ingest } from "./ingest.js";
import { inspect } from "./inspect.js";
import { place } from "./placement.js";
import { withPrompts } from "./prompts.js";
import { reorganize } from "./reorganize.js";
import { review, sources } from "./source-review.js";
import { applyUpgrade, previewUpgrade } from "./upgrade.js";
import { parseArgs } from "node:util";
import { searchBundle, type SearchOptions } from "./search.js";
import { validateBundle } from "./validate.js";
import { sealSplade, verifiedSearch } from "./verified.js";

const usage =
  "Usage:\n" +
  "  wiki search --project <OKF bundle> --query <text> [--tag <tag>] [--top-k <n>] [--cache-path <file>] [--verified --evidence <reviewed JSON> [--splade <local configuration JSON>]]\n" +
  "  wiki validate [--project <OKF bundle>] [--strict]\n" +
  "  wiki graph [--project <OKF bundle>] [--publish <html-file>] [--out <dir>] [--bridges <json>] [--scope-label <text>] [--no-browser]\n" +
  "  wiki check-compatibility [--project <OKF bundle>]\n" +
  "  wiki benchmark [--project <OKF bundle>] --cases <file> [--output <file>]\n" +
  "  wiki connectivity --output <plan.json> [--graph <graph.json> --graphify-version 0.9.65]\n" +
  "  wiki convert --path <local document> [--page-index | --markitdown-python <venv python>]\n" +
  "  wiki synthesize --source <path> --source <path> --target <path> --title <title>\n" +
  "  wiki ingest <inventory|catalog|read|graph|draft|dry-run|render|apply|recover|audit|link-audit> [options]\n" +
  "  wiki reorganize --plan <file> [--approve|--apply|--apply-to-project]\n" +
  "  wiki sources|review [--project <OKF bundle>]\n" +
  "  wiki inspect [--project <OKF bundle>] [--strict]\n" +
  "  wiki place [--project <OKF bundle>] [--wizard|--title <title>]\n" +
  "  wiki upgrade [--project <OKF bundle>] [--apply [--yes]]\n" +
  "  wiki init [--project <host project>] [--db <name>] [--remote <URL>|--wizard] [--okf-starter|--adopt-existing]\n" +
  "  wiki status|sync [--project <host project>] [--db <name>]\n" +
  "  wiki backup [--project <host project>] [--db <name>] --message <summary>";

const action = process.argv[2] ?? "unknown";
const defaultBundle = process.env.KNOWLEDGE_ROOT?.trim() || defaultBundlePath;

try {
  if (process.argv.length === 2 || process.argv.includes("--help")) {
    console.log(usage);
  } else if (process.argv[2] === "seal-splade" && process.argv.length === 4) {
    console.log(JSON.stringify(await sealSplade(process.argv[3]), null, 2));
  } else if (action === "check-compatibility") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: { project: { type: "string" } } });
    const project = values.project ?? defaultBundle;
    if (isHostProject(project)) bundleRoot(project);
    const result = readCompatibility(project);
    const visibility = remoteVisibility(result.bundle_root);
    console.log(JSON.stringify({ ...result, remote_visibility: visibility,
      ...(visibility.warning ? { remote_warning: visibility.warning } : {}) }));
    process.exitCode = result.code;
  } else if (action === "benchmark") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, cases: { type: "string" }, output: { type: "string" },
      "top-k": { type: "string" }, repeats: { type: "string" }, timeout: { type: "string" },
      autorag: { type: "string" }, "autorag-entry": { type: "string" }, tier: { type: "string", multiple: true },
      "tool-dir": { type: "string", multiple: true }, "model-cache": { type: "string" }, "wiki-cli": { type: "string" },
      "wiki-evidence": { type: "string" }, "wiki-splade": { type: "string" },
    } });
    const result = await benchmark({ project: values.project ?? defaultBundle,
      cases: values.cases, output: values.output, topK: Number(values["top-k"] ?? 5), repeats: Number(values.repeats ?? 1),
      timeout: Number(values.timeout ?? 180), wikiCli: values["wiki-cli"], evidence: values["wiki-evidence"],
      splade: values["wiki-splade"], autorag: values.autorag, autoragEntry: values["autorag-entry"],
      tiers: values.tier ?? [], modelCache: values["model-cache"], toolDirs: values["tool-dir"] ?? [] });
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "connectivity") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, graph: { type: "string" }, inspect: { type: "string" },
      "graphify-version": { type: "string" }, output: { type: "string" }, "graph-output": { type: "string" },
    } });
    if (!values.output) throw new Error("--output is required");
    console.log(JSON.stringify(connectivity({ project: values.project ?? defaultBundle,
      graph: values.graph, inspection: values.inspect, version: values["graphify-version"], output: values.output,
      graphOutput: values["graph-output"] })));
  } else if (action === "convert") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      path: { type: "string" }, "page-index": { type: "boolean" }, "chunk-pages": { type: "string" },
      "markitdown-python": { type: "string" },
    } });
    if (!values.path) throw new Error("--path is required");
    if (values["markitdown-python"] !== undefined) {
      if (!values["markitdown-python"].trim()) throw new Error("--markitdown-python requires a Python executable path");
      if (values["page-index"] || values["chunk-pages"] !== undefined) {
        throw new Error("--markitdown-python provides document text without page locators and cannot be combined with --page-index or --chunk-pages");
      }
    }
    const result = convertFile(values.path, values["markitdown-python"]);
    console.log(JSON.stringify({ ...result, ...(values["page-index"] ? {
      page_index: pageIndex(result.sections, result.outline, Number(values["chunk-pages"] ?? 5)),
    } : {}) }));
    process.exitCode = result.ok ? 0 : 2;
  } else if (action === "synthesize") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, source: { type: "string", multiple: true }, target: { type: "string" },
      title: { type: "string" }, description: { type: "string" }, tag: { type: "string", multiple: true },
      status: { type: "string" }, "emit-reviews": { type: "boolean" },
    } });
    if (!values.title || !values.target) throw new Error("--target and --title are required");
    const root = bundleRoot(values.project ?? defaultBundle);
    console.log(JSON.stringify(synthesize({ root, sources: values.source ?? [], target: values.target,
      title: values.title, description: values.description, tags: values.tag ?? [], status: values.status,
      emitReviews: values["emit-reviews"] })));
  } else if (action === "ingest") {
    const result = ingest(process.argv.slice(3), defaultBundle);
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "reorganize") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, plan: { type: "string" }, approve: { type: "boolean" },
      "approve-diff": { type: "boolean" }, apply: { type: "boolean" }, "apply-to-project": { type: "boolean" },
      "ack-external-scope": { type: "boolean" }, scope: { type: "string" }, approver: { type: "string" },
    } });
    const result = reorganize({ project: values.project ?? defaultBundle,
      plan: values.plan, approve: values.approve, approveDiff: values["approve-diff"],
      apply: values.apply, applyToProject: values["apply-to-project"] });
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "sources" || action === "review") {
    const args = process.argv.slice(3);
    const options = { project: { type: "string" }, registry: { type: "string" } } as const;
    const project = (input?: string) => input ?? defaultBundle;
    if (action === "sources") {
      const { values } = parseArgs({ args, options });
      console.log(JSON.stringify(sources(project(values.project), values.registry)));
    } else {
      const { values } = parseArgs({ args, options: { ...options, "review-file": { type: "string" },
        findings: { type: "string" }, "set-status": { type: "string" }, "review-id": { type: "string" },
        note: { type: "string" },
      } });
      console.log(JSON.stringify(review({ project: project(values.project), registry: values.registry,
        reviewFile: values["review-file"], findings: values.findings, setStatus: values["set-status"],
        reviewId: values["review-id"], note: values.note })));
    }
  } else if (action === "inspect") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, strict: { type: "boolean", default: false }, json: { type: "boolean" },
    } });
    const result = inspect(values.project ?? defaultBundle, values.strict);
    console.log(JSON.stringify(result.payload));
    process.exitCode = result.code;
  } else if (action === "place") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, title: { type: "string" }, type: { type: "string" }, wizard: { type: "boolean" },
      topic: { type: "string" }, "project-name": { type: "string" }, filename: { type: "string" },
    } });
    const project = values.project ?? defaultBundle;
    const options = { project, title: values.title, type: values.type, topic: values.topic,
      projectName: values["project-name"], filename: values.filename };
    const result = place(values.wizard ? await withPrompts(async ask => {
      const title = await ask("문서 제목", options.title);
      const types = ["report", "reference", "guide", "pipeline", "content", "plan"];
      const choice = await ask("문서 종류 (1: 보고서, 2: 참조, 3: 가이드, 4: 프로세스, 5: 콘텐츠, 6: 프로젝트기획)", "2");
      const topic = await ask("주제 태그", options.topic);
      const projectName = await ask("소속 프로젝트", options.projectName);
      return { ...options, title, type: types[Number(choice) - 1] ?? "reference", topic, projectName };
    }) : options);
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "upgrade") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, apply: { type: "boolean" }, yes: { type: "boolean" },
    } });
    if (values.yes && !values.apply) throw new Error("--yes requires --apply.");
    const project = values.project ?? defaultBundle;
    if (isHostProject(project)) bundleRoot(project);
    const preview = previewUpgrade(project);
    let result = preview;
    if (preview.upgrade_available && values.apply) {
      bundleRoot(project);
      const approved = values.yes || await withPrompts(async ask =>
        (await ask(`Upgrade the knowledge contract in ${preview.bundle_root} to 1? Type yes`)).toLowerCase() === "yes");
      result = approved ? applyUpgrade(project) :
        { ...preview, ok: false, code: 2, next: "Upgrade cancelled; no knowledge files were changed." };
    }
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "init") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      project: { type: "string" }, db: { type: "string" }, remote: { type: "string" }, branch: { type: "string" }, wizard: { type: "boolean" },
      "sync-policy": { type: "string" }, "adopt-existing": { type: "boolean" }, "okf-starter": { type: "boolean" },
    } });
    const options = { project: values.project ?? process.cwd(), db: values.db, remote: values.remote, branch: values.branch,
      syncPolicy: values["sync-policy"], adopt: values["adopt-existing"], starter: values["okf-starter"] };
    const result = initialize(values.wizard ? await withPrompts(async ask => {
      const remote = await ask("Credential-free Git remote URL");
      const branch = await ask("기본 branch", "main");
      const syncPolicy = await ask("동기화 정책 (local/manual/auto)", "local");
      if (syncPolicy === "auto" && (await ask("자동 원격 발행에 동의합니까? (yes/no)", "no")).toLowerCase() !== "yes") {
        throw new Error("Wizard cancelled before creating a checkout.");
      }
      return { ...options, remote, branch, syncPolicy };
    }) : options);
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "status" || action === "backup" || action === "sync") {
    const args = process.argv.slice(3);
    const projectOption = { project: { type: "string" }, db: { type: "string" } } as const;
    const { values } = action === "backup"
      ? parseArgs({ args, options: { ...projectOption, message: { type: "string" } } })
      : parseArgs({ args, options: projectOption });
    const result = runOperation(action, values.project ?? process.cwd(), "message" in values && typeof values.message === "string" ? values.message : undefined, values.db);
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "graph") {
    const { values } = parseArgs({
      args: process.argv.slice(3), options: {
        project: { type: "string" },
        publish: { type: "string" },
        out: { type: "string" },
        bridges: { type: "string" },
        "scope-label": { type: "string" },
        "no-browser": { type: "boolean", default: false },
      },
    });
    const project = values.project ?? defaultBundle;
    if (isHostProject(project)) bundleRoot(project);
    const result = runGraph({
      project,
      publish: values.publish,
      out: values.out,
      bridges: values.bridges,
      scopeLabel: values["scope-label"],
      noBrowser: values["no-browser"],
    });
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else if (action === "validate") {
    const { values } = parseArgs({
      args: process.argv.slice(3), options: {
        project: { type: "string" },
        strict: { type: "boolean", default: false },
      },
    });
    const project = values.project ?? defaultBundle;
    if (isHostProject(project)) bundleRoot(project);
    const result = validateBundle(project, values.strict);
    console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } else {
    if (action !== "search") throw new Error(`Unknown wiki command: ${action}`);
    const { values } = parseArgs({
      args: process.argv.slice(3), options: {
        project: { type: "string" }, query: { type: "string" }, corpus: { type: "string", default: "knowledge" },
        tag: { type: "string", multiple: true }, type: { type: "string" },
        "top-k": { type: "string" }, "max-chars": { type: "string" },
        "include-processed": { type: "boolean" }, recency: { type: "boolean" },
        timeseries: { type: "string", default: "all" }, "cache-path": { type: "string" }, "no-cache": { type: "boolean" },
        verified: { type: "boolean" }, evidence: { type: "string" }, splade: { type: "string" },
      },
    });
    const project = values.project ?? defaultBundle;
    if (values.query == null) throw new Error("--query is required");
    if (values.corpus !== "knowledge" && values.corpus !== "sources" && values.corpus !== "both") throw new Error("invalid corpus");
    if (values.timeseries !== "all" && values.timeseries !== "only" && values.timeseries !== "exclude") throw new Error("invalid timeseries");
    if (!values.verified && (values.evidence || values.splade)) throw new Error("evidence and splade require --verified");
    const options: SearchOptions = {
      project, query: values.query, corpus: values.corpus, tags: values.tag, type: values.type,
      topK: values["top-k"] === undefined ? undefined : Number(values["top-k"]),
      maxChars: values["max-chars"] === undefined ? undefined : Number(values["max-chars"]),
      includeProcessed: values["include-processed"], recency: values.recency, timeseries: values.timeseries,
      cachePath: values["no-cache"] ? undefined : values["cache-path"],
    };
    const result = values.verified ? await verifiedSearch(options, values.evidence, values.splade) : searchBundle(options);
    console.log(JSON.stringify(result));
  }
} catch (error) {
  console.log(JSON.stringify({ ok: false, code: 2, action, changed: false,
    message: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 2;
}

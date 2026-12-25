import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { fixture } from "./support/fixture.mjs";
import { checked, cli, productEnv, run } from "./support/installed-package.mjs";

test("installed compatibility check needs only Node and respects the contract sidecar", t => {
  const data = fixture(t);
  const env = productEnv(data);
  const invoke = () => run(process.execPath, [cli(), "check-compatibility"], { cwd: data.base, env });
  const before = invoke();
  assert.equal(before.status, 2);
  assert.equal(JSON.parse(before.stdout).upgrade_available, true);
  writeFileSync(join(data.root, ".knowledge-contract.json"), '{"knowledge_contract":"1"}\n');
  const after = invoke();
  assert.equal(after.status, 0);
  assert.equal(JSON.parse(after.stdout).actual.knowledge_contract, "1");
});

test("installed Git workflow creates and publishes a new bundle with Node and Git only", { skip: process.platform === "win32" }, t => {
  const data = fixture(t);
  const gitPath = checked("which", ["git"]).trim();
  const gitBin = join(data.base, "git only");
  mkdirSync(gitBin);
  symlinkSync(gitPath, join(gitBin, "git"));
  const env = {
    ...productEnv(data), PATH: [process.env.WIKI_TEST_BIN, gitBin].join(delimiter),
    GIT_AUTHOR_NAME: "Wiki", GIT_COMMITTER_NAME: "Wiki",
    GIT_AUTHOR_EMAIL: "wiki@localhost", GIT_COMMITTER_EMAIL: "wiki@localhost",
  };
  const project = join(data.base, "새 프로젝트");
  const remote = join(data.base, "origin.git");
  mkdirSync(project);
  checked(gitPath, ["init", "--bare", remote], { cwd: project });
  const invoke = (command, flags = [], code = 0) => {
    const result = run(process.execPath, [cli(), command, "--project", project, ...flags], { cwd: data.base, env });
    assert.equal(result.status, code, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(invoke("init", ["--remote", pathToFileURL(remote).href, "--okf-starter", "--sync-policy", "manual"]).changed, true);
  assert.equal(invoke("status").sync_policy, "manual");
  assert.equal(invoke("sync", [], 2).phase, "preflight");
  assert.equal(invoke("backup", ["--message", "Create wiki"]).local_backup_saved, true);
  assert.equal(invoke("sync").remote_published, true);
  assert.equal(invoke("status").message, "clean");
  const checkout = join(project, "wiki", "personal", "knowledge");
  checked(gitPath, ["-C", checkout, "remote", "set-url", "origin", "https://example.test/wiki.git"]);
  assert.equal(invoke("sync", [], 2).phase, "remote-visibility");
  const alternate = join(data.base, "unverified.git");
  checked(gitPath, ["init", "--bare", alternate], { cwd: project });
  checked(gitPath, ["-C", checkout, "remote", "set-url", "origin", pathToFileURL(remote).href]);
  checked(gitPath, ["-C", checkout, "remote", "set-url", "--push", "origin", pathToFileURL(alternate).href]);
  assert.equal(invoke("sync", [], 2).phase, "remote-visibility");
  assert.equal(checked(gitPath, ["--git-dir", alternate, "for-each-ref"]).trim(), "");
  const sidecar = join(checkout, ".knowledge-contract.json");
  assert.equal(JSON.parse(readFileSync(sidecar, "utf8")).knowledge_contract, "1");
  assert.equal(existsSync(join(checkout, ".git", "knowledge-curator-starter-state.json")), false);
});

test("installed upgrade previews and preserves the old index before applying the contract", t => {
  const data = fixture(t);
  const root = join(data.base, "legacy");
  mkdirSync(root);
  const index = join(root, "index.md");
  const original = '---\nokf_version: "0.2"\nknowledge_contract: "0"\n---\n\n# Legacy\n';
  writeFileSync(index, original);
  writeFileSync(join(root, "log.md"), '---\nokf_version: "0.2"\ntype: log\n---\n\n# Activity Log\n');
  const env = { ...productEnv(data), KNOWLEDGE_ROOT: root, WIKI_UPGRADE_BACKUPS: join(data.base, "backups") };
  const invoke = (...args) => run(process.execPath, [cli(), "upgrade", ...args], { cwd: data.base, env, input: "no\n" });
  const preview = invoke();
  assert.equal(preview.status, 0);
  assert.equal(JSON.parse(preview.stdout).requires_approval, true);
  assert.equal(invoke("--apply").status, 2);
  assert.equal(readFileSync(index, "utf8"), original);
  const applied = invoke("--apply", "--yes");
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  const result = JSON.parse(applied.stdout);
  assert.equal(result.changed, true);
  assert.equal(readFileSync(result.backup, "utf8"), original);
  assert.equal(JSON.parse(readFileSync(join(root, ".knowledge-contract.json"), "utf8")).knowledge_contract, "1");
});

test("installed ingest reviews exact bytes, rejects stale previews, and applies without Python", t => {
  const data = fixture(t);
  const docs = join(data.base, "new", "docs");
  const root = join(docs, "knowledge");
  const capture = join(docs, "inbox");
  mkdirSync(join(root, "area"), { recursive: true });
  mkdirSync(capture);
  const index = '---\nokf_version: "0.2"\n---\n\n# Knowledge\n\n- [Area](area/index.md)\n';
  writeFileSync(join(root, "index.md"), index);
  writeFileSync(join(root, "log.md"), '---\nokf_version: "0.2"\ntype: log\n---\n\n# Log\n\n[Capture](../inbox/source.md)\n');
  writeFileSync(join(root, ".knowledge-contract.json"), '{"knowledge_contract":"1"}\n');
  writeFileSync(join(root, "area", "index.md"), "# Area\n");
  const attachment = Buffer.from([0xef, 0x01, 0x00, 0xaa]);
  writeFileSync(join(capture, "asset.png"), attachment);
  const note = "# Source\n\n정확한 원본.\r\n\n![Attachment](asset.png)\n";
  writeFileSync(join(capture, "source.md"), note);
  const output = name => join(data.base, name);
  const env = { ...productEnv(data), KNOWLEDGE_ROOT: root };
  const call = (operation, flags = [], status = 0) => {
    const runResult = run(process.execPath, [cli(), "ingest", operation, ...flags], { cwd: data.base, env });
    assert.equal(runResult.status, status, runResult.stdout + runResult.stderr);
    return JSON.parse(runResult.stdout);
  };
  assert.equal(call("inventory").items[0].path, "inbox/source.md");
  call("draft", ["--source", "inbox/source.md", "--output", output("plan.json")]);
  const plan = JSON.parse(readFileSync(output("plan.json"), "utf8"));
  assert.equal(plan.items[0].decision, "pending");
  plan.read_set["inbox/source.md"] = plan.items[0].source_digest;
  plan.read_set["area/index.md"] = call("read", ["--path", "area/index.md"]).digest;
  Object.assign(plan.items[0], { decision: "promote", target: "area/new.md",
    metadata: { title: "Curated", description: "A reviewed source.", type: "concept", status: "draft",
      tags: ["type/reference", "topic/test", "status/draft"] },
    body: "# Curated\n\n정확한 원본.\n\n![Attachment](asset.png)",
    assets: [{ source: "inbox/asset.png", target: "resource/assets/asset.png",
      source_digest: "sha256:" + createHash("sha256").update(attachment).digest("hex") }],
    assessment: { purpose: "area", rationale: "Reference", alternative: "Resource",
      relations_review: "Read both sides" }, review: { verdict: "ready", reason: "Quoted" },
    evidence: [{ path: "inbox/source.md", quote: "정확한 원본." }],
  });
  writeFileSync(output("plan.json"), JSON.stringify(plan));
  const dry = call("dry-run", ["--plan", output("plan.json"), "--output", output("preview.json")]);
  assert.equal(dry.apply_ready, true, JSON.stringify(dry.structural_validation));
  assert.equal(existsSync(join(root, "area", "new.md")), false);
  const rendered = call("render", ["--preview", output("preview.json"), "--format", "html", "--output", output("review.html")]);
  assert.equal(rendered.approval_id, dry.approval_id);
  const args = ["--plan", output("plan.json"), "--preview", output("preview.json"), "--receipt", output("receipt.json"),
    "--approved-preview", dry.approval_id];
  writeFileSync(join(capture, "source.md"), note + "Drift");
  assert.equal(call("apply", args, 2).changed, false);
  assert.equal(existsSync(join(root, "area", "new.md")), false);
  writeFileSync(join(capture, "source.md"), note);
  const receipt = call("apply", args);
  assert.equal(receipt.status, "committed");
  assert.equal(readFileSync(join(capture, receipt.promoted[0].archive.slice(6)), "utf8"), note);
  assert.equal(existsSync(join(capture, "source.md")), false);
  assert.equal(call("apply", args).already_applied, true);
  assert(readFileSync(join(root, "log.md"), "utf8").includes("](area/new.md)"));
  assert.deepEqual(readFileSync(join(root, "resource", "assets", "asset.png")), attachment);
  const journal = JSON.parse(readFileSync(receipt.journal, "utf8"));
  writeFileSync(receipt.journal, JSON.stringify({ ...journal, status: "prepared" }));
  unlinkSync(output("receipt.json"));
  writeFileSync(join(root, ".curator-ingest.lock"), JSON.stringify({ journal: receipt.journal, pid: process.pid }));
  assert.equal(call("recover", ["--journal", receipt.journal], 2).changed, false);
  writeFileSync(join(root, ".curator-ingest.lock"), receipt.journal);
  assert.equal(call("recover", ["--journal", receipt.journal]).status, "rolled_back");
  assert.equal(readFileSync(join(capture, "source.md"), "utf8"), note);
  assert.deepEqual(readFileSync(join(capture, "asset.png")), attachment);
  assert.equal(existsSync(join(root, "resource", "assets", "asset.png")), false);
  assert.equal(existsSync(join(root, "area", "new.md")), false);
});

test("installed curator inspects, places, tracks revisions, reviews, graphs, benchmarks and converts without Python", t => {
  const data = fixture(t);
  const root = join(data.base, "isolated", "docs", "knowledge");
  const inbox = join(data.base, "isolated", "docs", "inbox");
  const output = name => join(data.base, name);
  mkdirSync(join(root, "resource", "reference"), { recursive: true });
  mkdirSync(inbox);
  writeFileSync(join(root, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Knowledge\n\n- [Resources](resource/index.md)\n');
  writeFileSync(join(root, "resource", "index.md"), "# Resources\n\n- [Reference](reference/index.md)\n");
  writeFileSync(join(root, "resource", "reference", "index.md"), "# Reference\n");
  writeFileSync(join(root, "log.md"), '---\nokf_version: "0.2"\ntype: log\n---\n\n# Log\n');
  const sidecar = join(root, ".knowledge-contract.json");
  writeFileSync(sidecar, '{"knowledge_contract":"1"}\n');
  const path = join(inbox, "source.md");
  writeFileSync(path, "# Source\n\nFirst edition.\n");
  const env = { ...productEnv(data), KNOWLEDGE_ROOT: root };
  const call = (command, flags = [], status = 0) => {
    const result = run(process.execPath, [cli(), command, ...flags], { cwd: data.base, env });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const placed = call("place", ["--title", "Independent Reference", "--topic", "workflow"]);
  assert.equal(placed.target_file, "resource/reference/independent-reference.md");
  const host = dirname(dirname(root));
  const local = join(host, ".wiki", "knowledge");
  const sources = call("sources");
  assert.equal(sources.new, 1);
  assert.equal(sources.registry_path, join(local, "source-registry.json"));
  assert(existsSync(sources.registry_path));
  writeFileSync(path, "# Source\n\nSecond edition.\n");
  const generated = call("review");
  assert.equal(generated.items[0].kind, "source_modified");
  assert.equal(generated.review_path, join(local, "review-queue.json"));
  assert(existsSync(generated.review_path));
  const id = generated.items[0].review_id;
  assert.equal(call("review", ["--review-id", id, "--set-status", "dismissed"]).item.status, "dismissed");
  assert.equal(call("review").kept_dismissed, 1);
  const inspection = call("inspect", ["--strict"]);
  assert.equal(inspection.summary.errors, 0);
  assert.equal(inspection.files.find(file => file.path === placed.target_file).type, "concept");
  const converted = call("convert", ["--path", path, "--page-index"]);
  assert.equal(converted.converter_id, "doc-convert/0.2:text");
  assert.equal(converted.page_index[0].page_start, 1);
  const doc = join(root, placed.target_file);
  const old = readFileSync(doc, "utf8");
  const second = join(inbox, "second.md");
  writeFileSync(second, "# Another\n\nSecond independent source.\n");
  const synthesis = call("synthesize", ["--source", "inbox/source.md", "--source", "inbox/second.md",
    "--target", placed.target_file, "--title", "Synthesis"]);
  assert.equal(synthesis.mode, "existing_staged_merge");
  assert.equal(readFileSync(doc, "utf8"), old);
  const graph = output("graph.json");
  const plan = call("connectivity", ["--graph-output", graph, "--output", output("graph-plan.json")]);
  assert.equal(plan.metrics.markdown_document_edges, 3);
  const imported = call("connectivity", ["--graph", graph, "--graphify-version", "0.9.65", "--output", output("imported.json")]);
  assert.equal(imported.coverage.mapped_documents, plan.coverage.mapped_documents);
  const cases = output("cases.json");
  writeFileSync(cases, JSON.stringify([{ id: "reference", query: "Independent Reference", expected: [placed.target_file] }]));
  assert.match(call("benchmark", [], 2).message, /--cases/u);
  const report = call("benchmark", ["--cases", cases, "--repeats", "2"]);
  assert.equal(dirname(dirname(report.local_result)), join(local, "benchmarks"));
  assert(existsSync(report.local_result));
  assert.equal(existsSync(join(host, ".agents")), false);
  assert.equal(report.backend_results.wiki_cached.hit_at_1, 1);
  assert.equal(report.backend_results.wiki_no_cache.samples, 2);
  call("reorganize", ["--plan", sidecar], 2);
  assert.equal(JSON.parse(readFileSync(sidecar, "utf8")).knowledge_contract, "1");
  const movePlan = output("move-plan.json");
  call("reorganize", ["--plan", movePlan]);
  const draft = JSON.parse(readFileSync(movePlan, "utf8"));
  assert.equal(draft.items[0].approved, false);
  assert.equal(draft.items[0].destination, "resource/reference/workflow/independent-reference.md");
});

test("backup refuses an invalid nested Git directory without staging the host repository", { skip: process.platform === "win32" }, t => {
  const data = fixture(t);
  const gitPath = checked("which", ["git"]).trim();
  const gitBin = join(data.base, "git only");
  mkdirSync(gitBin);
  symlinkSync(gitPath, join(gitBin, "git"));
  const host = join(data.base, "host");
  const root = join(host, "wiki", "personal", "knowledge");
  mkdirSync(join(root, ".git"), { recursive: true });
  checked(gitPath, ["init", host]);
  writeFileSync(join(host, "untracked.txt"), "Preserve me");
  writeFileSync(join(root, "index.md"), '---\nokf_version: "0.2"\nknowledge_contract: "1"\n---\n');
  const result = run(process.execPath, [cli(), "backup", "--project", host, "--message", "invalid"],
    { env: { ...productEnv(data), PATH: [process.env.WIKI_TEST_BIN, gitBin].join(delimiter) } });
  assert.equal(result.status, 2, result.stdout);
  assert.equal(checked(gitPath, ["-C", host, "diff", "--cached", "--name-only"]), "");
  assert.equal(run(gitPath, ["-C", host, "rev-parse", "--verify", "HEAD"]).status, 128);
});

test("installed reorganize binds approval to the inventory and separates staging from a Git move", { skip: process.platform === "win32" }, t => {
  const data = fixture(t);
  const gitPath = checked("which", ["git"]).trim();
  const gitBin = join(data.base, "git only");
  mkdirSync(gitBin);
  symlinkSync(gitPath, join(gitBin, "git"));
  const env = { ...productEnv(data), PATH: [process.env.WIKI_TEST_BIN, gitBin].join(delimiter),
    GIT_AUTHOR_NAME: "Wiki", GIT_COMMITTER_NAME: "Wiki",
    GIT_AUTHOR_EMAIL: "wiki@localhost", GIT_COMMITTER_EMAIL: "wiki@localhost" };
  const root = join(data.base, "move");
  mkdirSync(join(root, "resource", "reference", "workflow"), { recursive: true });
  writeFileSync(join(root, ".knowledge-contract.json"), '{"knowledge_contract":"1"}\n');
  writeFileSync(join(root, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Root\n\n- [Resource](resource/index.md)\n');
  writeFileSync(join(root, "log.md"), '---\nokf_version: "0.2"\ntype: log\n---\n\n# Log\n');
  writeFileSync(join(root, "resource", "index.md"), "# Resource\n\n- [Reference](reference/index.md)\n");
  writeFileSync(join(root, "resource", "reference", "index.md"), "# Reference\n\n- [Workflow](workflow/index.md)\n");
  writeFileSync(join(root, "resource", "reference", "workflow", "index.md"), "# Workflow\n\n- [Note](note.md)\n");
  const source = join(root, "resource", "reference", "note.md");
  const destination = join(root, "resource", "reference", "workflow", "note.md");
  const text = '---\nokf_version: "0.2"\ntype: concept\ntitle: Upstream\ndescription: Original note.\ntags:\n  - type/reference\n  - topic/workflow\n  - status/active\n---\n\n# Upstream\n';
  writeFileSync(source, text);
  const git = (...args) => checked(gitPath, ["-C", root, ...args], { env });
  git("init");
  git("add", "--all");
  git("commit", "-m", "Fixture");
  const plan = join(data.base, "move.json");
  const call = (flags = [], status = 0) => {
    const result = run(process.execPath, [cli(), "reorganize", "--project", root, "--plan", plan, ...flags], { cwd: data.base, env });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(call().items, 1);
  assert.equal(call(["--apply"]).changed, false);
  assert.equal(call(["--approve"]).changed, true);
  writeFileSync(source, text + "Later edit.\n");
  assert.equal(call(["--apply"], 2).changed, false);
  writeFileSync(source, text);
  assert.equal(call(["--apply"]).staged_items, 1);
  assert.equal(existsSync(destination), false);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(call(["--apply-to-project"]).applied_items, 1);
  assert.equal(readFileSync(destination, "utf8"), text);
  assert.equal(existsSync(source), false);
});

test("conversion preserves Office sections and refuses PDF when pdftotext is absent", { skip: process.platform === "win32" }, t => {
  const data = fixture(t);
  const env = productEnv(data);
  const pdf = join(data.base, "local.pdf");
  writeFileSync(pdf, "%PDF-1.4\n");
  const call = path => run(process.execPath, [cli(), "convert", "--path", path, "--page-index"], { cwd: data.base, env });
  assert.equal(JSON.parse(call(pdf).stdout).unsupported_reason, "no_local_pdf_parser");
  const zip = checked("which", ["zip"]).trim();
  const unzip = checked("which", ["unzip"]).trim();
  const bin = join(data.base, "unzip only");
  mkdirSync(bin);
  symlinkSync(unzip, join(bin, "unzip"));
  env.PATH += delimiter + bin;
  mkdirSync(join(data.base, "word"));
  writeFileSync(join(data.base, "word", "document.xml"), '<w:document xmlns:w="word"><w:body><w:p><w:r><w:t>한글 &amp; text</w:t></w:r></w:p></w:body></w:document>');
  const docx = join(data.base, "한글.docx");
  checked(zip, ["-q", docx, "word/document.xml"], { cwd: data.base });
  const word = call(docx);
  assert.equal(word.status, 0, word.stdout + word.stderr);
  assert.deepEqual(JSON.parse(word.stdout).sections[0], { heading: "한글", locator: { section: "body", paragraphs: 1 }, text: "한글 & text" });
  mkdirSync(join(data.base, "xl", "worksheets"), { recursive: true });
  writeFileSync(join(data.base, "xl", "workbook.xml"), '<workbook><sheets><sheet name="원본"/></sheets></workbook>');
  writeFileSync(join(data.base, "xl", "worksheets", "sheet1.xml"), '<worksheet><sheetData><row><c t="inlineStr"><is><t>이름</t></is></c><c><v>42</v></c></row></sheetData></worksheet>');
  const xlsx = join(data.base, "sheet.xlsx");
  checked(zip, ["-q", xlsx, "xl/workbook.xml", "xl/worksheets/sheet1.xml"], { cwd: data.base });
  const sheet = call(xlsx);
  assert.equal(sheet.status, 0, sheet.stdout + sheet.stderr);
  assert.deepEqual(JSON.parse(sheet.stdout).sections[0], { heading: "원본", locator: { sheet: "원본", rows: 1 },
    text: "| 이름 | 42 |\n| --- | --- |" });

  mkdirSync(join(data.base, "ppt", "slides", "_rels"), { recursive: true });
  mkdirSync(join(data.base, "ppt", "notesSlides"), { recursive: true });
  writeFileSync(join(data.base, "ppt", "slides", "slide1.xml"), '<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>첫 슬라이드 &amp; 개요</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  writeFileSync(join(data.base, "ppt", "slides", "slide2.xml"), '<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>둘째 슬라이드</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  writeFileSync(join(data.base, "ppt", "slides", "slide10.xml"), '<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>열번째 슬라이드</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  writeFileSync(join(data.base, "ppt", "notesSlides", "notesSlide1.xml"), '<p:notes xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>발표자 메모</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>');
  writeFileSync(join(data.base, "ppt", "slides", "_rels", "slide1.xml.rels"), '<Relationships><Relationship Target="../notesSlides/notesSlide1.xml"/></Relationships>');
  const pptx = join(data.base, "deck.pptx");
  checked(zip, ["-q", pptx, "ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/slides/slide10.xml", "ppt/notesSlides/notesSlide1.xml", "ppt/slides/_rels/slide1.xml.rels"], { cwd: data.base });
  const deck = call(pptx);
  assert.equal(deck.status, 0, deck.stdout + deck.stderr);
  const deckPayload = JSON.parse(deck.stdout);
  assert.equal(deckPayload.converter_id, "doc-convert/0.2:pptx");
  assert.deepEqual(deckPayload.sections, [
    { locator: { slide: 1 }, heading: "Slide 1", text: "첫 슬라이드 & 개요\n\n[Speaker Notes]\n발표자 메모" },
    { locator: { slide: 2 }, heading: "Slide 2", text: "둘째 슬라이드" },
    { locator: { slide: 10 }, heading: "Slide 10", text: "열번째 슬라이드" },
  ]);
  assert.equal(deckPayload.page_index[0].page_start, 1);
  assert.equal(deckPayload.page_index[0].page_end, 3);

  writeFileSync(join(data.base, "ppt", "slides", "slide1.xml"), '<!DOCTYPE foo><p:sld/>');
  const unsafePptx = join(data.base, "unsafe.pptx");
  checked(zip, ["-q", unsafePptx, "ppt/slides/slide1.xml"], { cwd: data.base });
  assert.notEqual(call(unsafePptx).status, 0);

  const png = join(data.base, "diagram.png");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  writeFileSync(png, pngBytes);
  const image = call(png);
  assert.equal(image.status, 0, image.stdout + image.stderr);
  const imagePayload = JSON.parse(image.stdout);
  assert.equal(imagePayload.ok, true);
  assert.equal(imagePayload.converter_id, "doc-convert/0.2:image");
  assert.equal(imagePayload.needs_ocr_or_vision, true);
  assert.equal(imagePayload.image_format, "png");
  assert.equal(imagePayload.bytes, pngBytes.length);
  assert.match(imagePayload.source_digest, /^sha256:[0-9a-f]{64}$/);
});

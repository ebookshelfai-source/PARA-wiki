import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { digest, fixture, guide, snapshot, write } from "./support/fixture.mjs";
import { checked, cli, productEnv, run, search } from "./support/installed-package.mjs";

function invoke(data, args) {
  const result = run(process.execPath, [cli(), ...args], { cwd: data.base, env: productEnv(data) });
  return { status: result.status, payload: JSON.parse(result.stdout) };
}

function fakePython(data) {
  const python = join(data.base, "venv tools", "fake-python");
  write(python, `#!/bin/sh
exec node -e '
const fs = require("node:fs");
const args = process.argv.slice(1);
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync("python-called.json", JSON.stringify({ args: args.slice(0, 2).concat(args.slice(-2)), input }));
if (input === "missing-module") process.exit(3);
if (input === "failure") process.exit(1);
if (input === "empty") process.stdout.write(" \\n");
else process.stdout.write("# 결과\\n\\n| 항목 | 수량 |\\n| --- | --- |\\n| 첨부 | 42 |\\n");
' -- "$@"
`);
  checked("/bin/chmod", ["+x", python]);
  return python;
}

test("installed CLI passes exact attachment bytes to the selected MarkItDown converter", { skip: process.platform === "win32" }, t => {
  const data = fixture(t);
  const python = fakePython(data);
  const relative = "resource/assets/원본 표.CSV";
  const attachment = join(data.root, relative);
  const raw = "항목,수량\r\n첨부,42\r\n";
  write(attachment, raw);
  const before = snapshot(join(data.base, "docs"));
  const { status, payload } = invoke(data, ["convert", "--path", attachment, "--markitdown-python", python]);
  assert.equal(status, 0);
  assert.equal(payload.ok, true);
  assert.equal(payload.source_path, attachment);
  assert.equal(payload.source_digest, digest(raw));
  assert.match(payload.converter_id, /:markitdown$/u);
  assert.equal(payload.markdown, "# 결과\n\n| 항목 | 수량 |\n| --- | --- |\n| 첨부 | 42 |\n");
  assert.deepEqual(payload.sections, [{ locator: { section: "body" }, heading: "원본 표", text: payload.markdown }]);
  assert.equal(payload.page_count, null);
  assert.equal(Object.hasOwn(payload, "page_index"), false);
  assert.deepEqual(JSON.parse(readFileSync(join(data.base, "python-called.json"), "utf8")),
    { args: ["-I", "-c", ".csv", "CsvConverter"], input: raw });
  assert.deepEqual(snapshot(join(data.base, "docs")), before);
});

test("native conversion and rejected MarkItDown options do not launch Python", { skip: process.platform === "win32" }, t => {
  const data = fixture(t);
  const python = fakePython(data);
  const pdf = join(data.base, "report.pdf");
  const doc = join(data.base, "slides.ppt");
  write(pdf, "%PDF-1.4");
  write(doc, "legacy file");
  const call = (path, ...flags) => invoke(data, ["convert", "--path", path, ...flags]);
  assert.equal(call(pdf, "--page-index").payload.unsupported_reason, "no_local_pdf_parser");
  for (const flags of [["--page-index"], ["--chunk-pages", "2"]]) {
    const { status, payload } = call(pdf, "--markitdown-python", python, ...flags);
    assert.equal(status, 2);
    assert.match(payload.message, /without page locators/u);
  }
  const unsupported = call(doc, "--markitdown-python", python);
  assert.equal(unsupported.status, 2);
  assert.equal(unsupported.payload.unsupported_reason, "unsupported_markitdown_extension:.ppt");
  assert.equal(existsSync(join(data.base, "python-called.json")), false);
});

test("MarkItDown reports missing, failed, and empty extraction separately", { skip: process.platform === "win32" }, t => {
  const data = fixture(t);
  const python = fakePython(data);
  const pdf = join(data.base, "report.pdf");
  for (const [command, input, reason, needsOcr] of [
    [join(data.base, "missing-python"), "", "markitdown_unavailable", false],
    [python, "missing-module", "markitdown_unavailable", false],
    [python, "failure", "markitdown_conversion_failed", false],
    [python, "empty", "no_extractable_text", true],
  ]) {
    write(pdf, input);
    const { status, payload } = invoke(data, ["convert", "--path", pdf, "--markitdown-python", command]);
    assert.equal(status, 2);
    assert.equal(payload.ok, false);
    assert.equal(payload.unsupported_reason, reason);
    assert.equal(payload.needs_ocr_or_vision, needsOcr);
    assert.equal(payload.source_digest, digest(input));
    assert.equal(payload.markdown, "");
  }
});

function textPdf(text) {
  const stream = `BT /F1 14 Tf 20 170 Td (${text}) Tj ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return pdf + `xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

test("linked wiki attachments convert with the actual GitHub MarkItDown installation",
  { skip: !process.env.WIKI_TEST_MARKITDOWN_PYTHON && "set WIKI_TEST_MARKITDOWN_PYTHON to run the real converter" }, t => {
    const data = fixture(t);
    const python = process.env.WIKI_TEST_MARKITDOWN_PYTHON;
    const csv = "resource/assets/가격 표.csv";
    const pdf = "resource/assets/계약 자료.pdf";
    const csvRaw = "항목,단가\n정기권,42000\n";
    const pdfRaw = textPdf("Cancellation notice: 30 days");
    write(join(data.root, csv), csvRaw);
    write(join(data.root, pdf), pdfRaw);
    write(join(data.root, guide), "---\ntype: guide\n---\n# 계약자료\n\n" +
      "[가격표](../assets/가격%20표.csv)\n\n[계약서](../assets/계약%20자료.pdf#page=1)\n");

    assert.deepEqual(search(data, "계약자료").hits.map(hit => hit.path), [guide]);
    const { payload: graph } = invoke(data, ["ingest", "graph", "--path", guide]);
    const links = graph.edges.filter(edge => edge.source === guide).map(edge => edge.target).sort();
    assert.deepEqual(links, [csv, pdf]);
    const before = snapshot(join(data.base, "docs"));
    for (const [path, expectedDigest, expectedContent] of [
      [csv, digest(csvRaw), /\| 정기권 \| 42000 \|/u],
      [pdf, digest(pdfRaw), /Cancellation notice: 30 days/u],
    ]) {
      const { status, payload } = invoke(data, ["convert", "--path", join(data.root, path), "--markitdown-python", python]);
      assert.equal(status, 0, JSON.stringify(payload));
      assert.equal(payload.source_digest, expectedDigest);
      assert.match(payload.markdown, expectedContent);
      assert.deepEqual(payload.sections[0].locator, { section: "body" });
      assert.equal(Object.hasOwn(payload, "page_index"), false);
    }
    assert.deepEqual(snapshot(join(data.base, "docs")), before);
  });

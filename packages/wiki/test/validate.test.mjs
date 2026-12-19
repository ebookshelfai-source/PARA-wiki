import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { validateBundle } from "../dist/validate.js";

function tempBundle(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wiki-validate-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

test("validates a minimal strict OKF v0.2 bundle", t => {
  const root = tempBundle(t);
  write(join(root, "index.md"), '---\nokf_version: "0.2"\n---\n# Knowledge\n- [Note](note.md)\n');
  write(join(root, "log.md"), "# Log\n");
  write(
    join(root, "note.md"),
    "---\ntype: concept\ndescription: Valid note\nstatus: stable\ntags:\n  - type/reference\n---\n# Note\n",
  );
  const result = validateBundle(root, true);
  assert.deepEqual(result, {
    ok: true,
    code: 0,
    action: "validate",
    changed: false,
    diagnostics: [],
    next: "OKF v0.2 bundle is valid.",
  });
});

test("reports structural errors and strict advisory warnings", t => {
  const root = tempBundle(t);
  write(join(root, "index.md"), '---\nokf_version: "0.2"\n---\n# Knowledge\n');
  write(join(root, "log.md"), "# Log\n");
  write(join(root, "unlinked.md"), "---\ntype: concept\ntags:\n  - custom/tag\n---\n# Unlinked\n");

  const nonStrict = validateBundle(root, false);
  assert.equal(nonStrict.ok, false);
  assert.equal(nonStrict.code, 2);
  const codes = nonStrict.diagnostics.map(d => d.code);
  assert(codes.includes("OKF_NOT_LINKED_FROM_INDEX"));
  assert(codes.includes("OKF_DESCRIPTION_MISSING"));
  assert(codes.includes("OKF_TAG_UNKNOWN_NAMESPACE"));
  assert(codes.includes("OKF_TAG_TYPE_MISSING"));

  write(join(root, "index.md"), '---\nokf_version: "0.2"\n---\n# Knowledge\n- [Unlinked](unlinked.md)\n');
  const warnOnly = validateBundle(root, false);
  assert.equal(warnOnly.ok, true);
  assert.equal(warnOnly.code, 0);

  const strict = validateBundle(root, true);
  assert.equal(strict.ok, false);
  assert.equal(strict.code, 2);
});

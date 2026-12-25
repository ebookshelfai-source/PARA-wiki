import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { fixture } from "./support/fixture.mjs";
import { cli, productEnv, run } from "./support/installed-package.mjs";

test("named databases use independent knowledge checkouts and valid project maps", t => {
  const data = fixture(t);
  const remote = pathToFileURL(join(data.base, "remote.git")).href;
  const invoke = (command, flags = [], code = 0) => {
    const result = run(process.execPath, [cli(), command, ...flags], {
      cwd: data.base, env: { ...productEnv(data), PATH: process.env.PATH, KNOWLEDGE_ROOT: "" },
    });
    assert.equal(result.status, code, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(invoke("init", ["--remote", remote, "--okf-starter"]).changed, true);
  assert.equal(invoke("validate", ["--strict"]).ok, true);
  assert.equal(invoke("status").message, "dirty");
  assert.equal(invoke("validate", ["--project", "."], 2).ok, false);
  for (const db of ["team-notes", "reference"]) {
    const flags = ["--db", db];
    assert.equal(invoke("init", [...flags, "--remote", remote, "--okf-starter"]).changed, true);
    assert.equal(invoke("status", flags).message, "dirty");
    const bundle = join(data.base, "wiki", db, "knowledge");
    assert.equal(invoke("validate", ["--project", bundle, "--strict"]).ok, true);
    assert.match(readFileSync(join(bundle, "project", "example", "index.md"), "utf8"), /^# Example project/u);
  }
  assert.equal(invoke("init", ["--db", "../outside", "--remote", remote], 2).message, "Invalid database name.");
});

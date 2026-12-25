import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checked, install, repo } from "./support/installed-package.mjs";

if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Node.js 24 or newer is required");

const workspace = realpathSync(mkdtempSync(join(tmpdir(), "wiki-package-")));
try {
  const installation = install(workspace);
  Object.assign(process.env, {
    WIKI_TEST_PREFIX: installation.prefix,
    WIKI_TEST_INSTALLED: installation.installed,
    WIKI_TEST_BIN: installation.bin,
    WIKI_TEST_PACK_FILES: JSON.stringify(installation.files),
  });
  const suites = ["package", "named-db", "search", "mcp", "curator", "verified", "markitdown"];
  checked(process.execPath, ["--test", ...suites.map(name => join("tests", name + ".test.mjs"))],
    { cwd: repo, stdio: "inherit" });
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

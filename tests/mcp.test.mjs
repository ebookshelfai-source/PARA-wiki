import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { fixture, guide, marker, query, snapshot, write } from "./support/fixture.mjs";
import { mcp, productEnv, search } from "./support/installed-package.mjs";

import { timeout, withMcp } from "./support/mcp-client.mjs";

test("MCP-01–04 installs, discovers, searches, handles invalid calls, and correlates concurrent replies", async t => {
  const data = fixture(t);
  const before = snapshot(join(data.base, "docs"));
  const expected = search(data, query, "--type", "type/guide", "--top-k", "1");
  await withMcp(data, async client => {
    const call = (args, name = "wiki_search") => client.callTool({ name, arguments: args }, undefined, timeout);
    const { tools } = await client.listTools(undefined, timeout);
    assert.deepEqual(tools.map(tool => tool.name), ["wiki_search"]);
    assert.equal(tools[0].annotations.readOnlyHint, true);
    assert.deepEqual(tools[0].inputSchema.required, ["query"]);
    assert.deepEqual(Object.keys(tools[0].inputSchema.properties).sort(), ["query", "tags", "topK", "type"]);
    for (const [args, name] of [[{ query: " " }], [{ query, topK: 0 }], [{ query }, "missing"]]) {
      try {
        assert.equal((await call(args, name)).isError, true);
      } catch (error) {
        assert([-32602, -32601].includes(error.code), String(error));
      }
    }
    const [found, inbox, archive] = await Promise.all([
      call({ query, topK: 1, type: "type/guide" }),
      call({ query: "privateinbox", corpus: "both", project: data.inbox }),
      call({ query: "privatearchive", includeProcessed: true }),
    ]);
    assert.equal(found.isError ?? false, false);
    assert.deepEqual(found.structuredContent.hits, expected.hits);
    assert.deepEqual(JSON.parse(found.content[0].text), found.structuredContent);
    for (const response of [inbox, archive]) {
      if (!response.isError) assert.deepEqual(response.structuredContent.hits, []);
    }
    assert.equal((await call({ query, type: "type/guide" })).structuredContent.hits[0].path, guide);
  });
  assert.deepEqual(snapshot(join(data.base, "docs")), before);
});

test("MCP-04 exits cleanly when stdin reaches EOF and rejects an inbox root", async t => {
  const data = fixture(t);
  write(join(data.inbox, "index.md"), marker);
  for (const [root, status] of [[data.root, 0], [data.inbox, 2]]) {
    const child = spawn(process.execPath, [mcp()], {
      env: productEnv({ ...data, root }), cwd: data.base, timeout: 5000,
    });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.resume();
    const closed = once(child, "close");
    child.stdin.end();
    assert.deepEqual(await closed, [status, null]);
    assert.equal(stdout, "");
  }
});

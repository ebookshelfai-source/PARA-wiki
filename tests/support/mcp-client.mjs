import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mcp, productEnv } from "./installed-package.mjs";

const require = createRequire(mcp());
const sdk = specifier => import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/" + specifier)));
const { Client } = await sdk("client/index.js");
const { StdioClientTransport } = await sdk("client/stdio.js");
export const timeout = { timeout: 5000 };

export async function withMcp(data, fn) {
  const env = Object.fromEntries(Object.entries(productEnv(data)).filter(([, value]) => value !== undefined));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [mcp()], cwd: data.base, env, stderr: "pipe",
  });
  transport.stderr.resume();
  const client = new Client({ name: "wiki-project-test", version: "1.0.0" });
  const errors = [];
  client.onerror = error => errors.push(error);
  let pid;
  try {
    await client.connect(transport, timeout);
    pid = transport.pid;
    assert(pid);
    await fn(client);
    assert.deepEqual(errors, []);
  } finally {
    await client.close();
    if (pid) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
}


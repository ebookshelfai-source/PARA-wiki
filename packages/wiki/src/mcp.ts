#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { reviewedBundleRoot } from "./bundle.js";
import { searchBundle } from "./search.js";

try {
  const input = process.env.KNOWLEDGE_ROOT;
  if (!input) throw new Error("set KNOWLEDGE_ROOT to the OKF bundle directory");
  const project = reviewedBundleRoot(input);
  const server = new McpServer({ name: "wiki-mcp", version: "0.1.0" });
  server.registerTool("wiki_search", {
    description: "Search reviewed OKF Markdown and return evidence ranges",
    annotations: { readOnlyHint: true },
    inputSchema: {
      query: z.string().trim().min(1), tags: z.array(z.string()).optional(),
      type: z.string().optional(), topK: z.number().int().min(1).max(50).optional(),
    },
  }, options => {
    if (reviewedBundleRoot(project) !== project) throw new Error("reviewed wiki bundle moved");
    const result = searchBundle({ ...options, project }, true);
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  });
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}

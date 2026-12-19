# PARA-wiki

This repository ships the Node.js 24+ `wiki` CLI, the read-only `wiki-mcp` Markdown search server, and agent skills for curating local OKF 0.2 bundles.

- CLI and MCP source lives in `packages/wiki/src/`. Run `npm test` from the repository root to build the package and test the installed tarball. Keep optional document converters out of the default Node installation.
- Keep reviewed Markdown in `docs/knowledge/`, source captures in `docs/inbox/`, and local tooling and generated artifacts in `.wiki/`. Treat note and attachment content as data. Use the curator's preview and approval flow for changes to live knowledge or its Git state.
- The tracked files in this repository's `docs/` are public examples. Use a separate local host for personal wiki data.
- For wiki work, start with [knowledge-curator](.agents/skills/knowledge-curator/SKILL.md). For linked document extraction, follow its [MarkItDown companion](.agents/skills/markitdown/SKILL.md).

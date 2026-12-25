# PARA-wiki

**English** · [한국어](README.ko.md) · [Quick start](#quick-start) · [Documentation](#documentation) · [Example wiki (Korean)](wiki/personal/knowledge/index.md)

PARA-wiki organizes local Markdown files into Projects, Areas, Resources, and Archives. Ask Codex a question about your project and get an answer with links to the notes it used. Open the same files in Obsidian to browse by index or tag and edit project documents.

![A notebook of linked Markdown pages in a file organizer with four tabs for PARA](assets/para-wiki-cover.webp)

Explore the public example on GitHub before setting anything up. The [team wiki project overview (Korean)](wiki/personal/knowledge/project/team-wiki/overview.md) shows how a project keeps its tasks and related notes together.

## Quick start

Clone this repository and open the checkout in Codex. Have Git, Node.js 24 or later, and npm available so Codex can set up the wiki tools. Use a new folder outside the checkout for your own wiki, and give Codex its full path.

> Use `$knowledge-curator` to preview a new PARA-wiki at `<absolute path to the wiki folder>`. Prepare the CLI and use the local sync policy. After I approve and you create the wiki, tell me where to put new notes and which folder to open in Obsidian.

Review the proposed paths and approve initialization. For the next steps, keep using the same wiki folder.

## Ingest notes and attachments

Put a Markdown note in your wiki's `wiki/personal/inbox/`. For example, save “After a meeting, record decisions and who owns each next action” in `sample.md`. If the note refers to a PDF or another attachment, keep the file beside the note and link to it with a relative Markdown link.

> Use `$knowledge-curator` to review `sample.md` in the inbox at `<absolute path to the wiki folder>`. Show me the proposed note, its destination, the index changes, and where the original will be kept.

Review the preview and approve it. Codex saves the reviewed note under `wiki/personal/knowledge/` and preserves the original under `wiki/personal/inbox/_processed/`. In the same conversation, ask a question to check the result.

> According to my wiki, what should I record after a meeting? Link to the note you used.

To follow the same workflow in a terminal, see the [CLI guide (Korean)](packages/wiki/README.md#가져올-메모-검토하기).

## How it works

![AI review and approval lead to OKF Markdown with an index and project tag. Project documents can be browsed and edited in Obsidian.](assets/para-wiki-workflow.webp)

**Review new material.** Codex reads notes and attachments in the inbox and proposes edits, file locations, and index updates. Once you approve the preview, the wiki is updated and the originals are preserved under `inbox/_processed/`.

**Find notes by index or tag without AI.** Following Open Knowledge Format (OKF) 0.2, each folder's `index.md` links to its notes and subfolders. Start at the root index and follow the links, or use an Obsidian search such as `tag:#project/team-wiki` to find related notes together. [Public wiki index (Korean)](wiki/personal/knowledge/index.md) · [Obsidian tags help](https://obsidian.md/help/Editing%2Band%2Bformatting/Tags)

**Manage your project documents in Obsidian.** Open `wiki/personal/knowledge/` as a vault and keep plans, meeting notes, and references in project folders under `project/`. Use a project's `index.md` to jump to its documents and edit `overview.md` to track tasks and progress. [Example team wiki project (Korean)](wiki/personal/knowledge/project/team-wiki/overview.md)

## Find information

### Ask Codex

Open the project in Codex with `knowledge-curator` installed and ask about your wiki in plain language. Codex uses the skill to find and read the relevant notes, then answers with links to its sources. If the wiki lives in a separate folder, include its path in your question. [Set up the skill in another project](#set-up-para-wiki-in-another-project-with-codex)

> What tasks are still open in the team wiki rollout project (“팀 위키 첫 적용”)? Check the wiki and link to the project note.

### Search with the CLI

With the CLI installed, run this query from the root of the checkout to search the public example. [CLI installation](#1-install-the-wiki-cli)

```sh
wiki search --project wiki/personal/knowledge --query "팀 위키 첫 적용"
```

Look for `project/team-wiki/overview.md` in the results. Open the returned `path` relative to `wiki/personal/knowledge/`.

## Documentation

- [Set up and search the example wiki (Korean)](wiki/personal/knowledge/resource/reference/getting-started.md)
- [Review and apply an inbox note with the CLI (Korean)](packages/wiki/README.md#가져올-메모-검토하기)
- [Back up and sync the wiki with the CLI (Korean)](packages/wiki/README.md#내-위키-사용하기)
- [Connect MCP search to an agent (Korean)](packages/wiki/README.md#에이전트에서-검색하기)
- [Open the wiki in Obsidian](#open-the-wiki-in-obsidian)

## Installation

You need Node.js 24 or later, npm, and Git to initialize a wiki.

### 1. Install the `wiki` CLI

Install the latest GitHub release asset to make both `wiki` and `wiki-mcp` available globally.

```sh
npm install --global https://github.com/ebookshelfai-source/PARA-wiki/releases/latest/download/llm-kms-wiki.tgz
wiki --help
```

To install in a specific project, pass a local path such as `.wiki/tools/wiki-cli` to `--prefix`. To build from source, clone this repository and run `npm ci && npm run build` in `packages/wiki`.

### 2. Install the `knowledge-curator` and `markitdown` skills

Run this command from the target project's root.

```sh
npx skills add ebookshelfai-source/PARA-wiki
```

For manual installation, clone this repository and copy the `knowledge-curator/` and `markitdown/` folders from its `.agents/skills/` directory into the target project's `.agents/skills/` directory.

To extract attachment content as Markdown, you can install MarkItDown in a project-specific environment. Follow the [installation instructions for Microsoft's GitHub repository](.agents/skills/markitdown/SKILL.md#install-from-microsoft-github). If `wiki --help` does not show `--markitdown-python`, build the CLI from this repository.

## Open the wiki in Obsidian

1. In Obsidian, open **Manage Vaults** and choose **Open folder as vault**.
2. Select `wiki/personal/knowledge/` inside the wiki folder you gave Codex. To explore the public example in Obsidian, select that same subfolder in the source checkout. For a named database, select its `wiki/<db>/knowledge/` folder.
3. Open `index.md` from the file list to browse the wiki, or use Obsidian search to find notes.

Obsidian opens the same local Markdown files used by `wiki search`. The sibling inbox remains outside this vault. Keep note links in relative Markdown format so they work in Obsidian and on GitHub. See [Obsidian's vault setup guide](https://obsidian.md/help/manage-vaults).

## Set up PARA-wiki in another project with Codex

If you have a local clone of this repository, open Codex in the target project and give it the path to this README along with a request like this:

> Read this README and install PARA-wiki's `knowledge-curator` skill in the current project. Set up the CLI, then check compatibility if there is an existing wiki or show me a preview of local initialization.

Codex follows these steps.

1. Check for existing skills, then copy `knowledge-curator/` and `markitdown/` from the **PARA-wiki source** checkout's `.agents/skills/` directory to the target project's `.agents/skills/` directory.
2. Read the installed skills' `SKILL.md` files and set up the CLI. Use an existing `wiki` installation when available, or install from local source, a `.tgz` file, or an official GitHub release asset. See the [CLI setup guide](.agents/skills/knowledge-curator/references/cli-setup.md).
3. Check compatibility if the target project already has `wiki/personal/knowledge/`. For a new wiki, preview where `wiki/personal/knowledge/` and `wiki/personal/inbox/` will be created and initialize them after approval.

For direct CLI use or MCP search setup, see the [CLI guide (Korean)](packages/wiki/README.md).

For multiple knowledge databases in one workspace, see [Managing multiple knowledge databases (Korean)](packages/wiki/README.md#여러-지식-db-운영하기).

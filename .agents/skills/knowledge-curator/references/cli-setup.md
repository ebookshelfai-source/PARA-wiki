# Prepare the wiki CLI

For a request that needs the CLI, resolve the target host separately from the tool's installation. Check that the Node.js executable used for the CLI is version 24 or newer. npm is needed for setup and Git for Git operations.

1. Reuse the user's supplied command, a working `wiki` on PATH, a local install (`node_modules/.bin/wiki` or `.wiki/tools/wiki-cli/node_modules/.bin/wiki` under the host), or a built `packages/wiki/dist/cli.js` in a trusted PARA-wiki checkout. Run the candidate with `--help` and confirm its output includes `wiki check-compatibility` and `wiki ingest`. Use absolute paths for local installs and built files.
2. If no candidate works, follow the user's source choice. Otherwise use a known PARA-wiki source checkout, a local package they provided, or the official GitHub Release tarball (`https://github.com/ebookshelfai-source/PARA-wiki/releases/latest/download/llm-kms-wiki.tgz`). Check a source checkout for `packages/wiki/package.json` and `packages/wiki/package-lock.json`. The directory containing a copied skill may be the target project and may have no PARA-wiki source.
3. After setup, confirm the resulting command with `--help` and continue the requested task against the original target. If there is no known source checkout, local package, or network access to the official release asset, ask only for a source checkout or local package path. If setup fails, diagnose the failure and report the specific blocker if it cannot be resolved in scope.

## From a source checkout

Set `wiki_source` to the absolute PARA-wiki checkout path. Build in the source checkout, then keep the absolute invocation for subsequent commands.

```sh
(
  cd "$wiki_source/packages/wiki" &&
    npm ci &&
    npm run build &&
    node dist/cli.js --help
)
```

## From a release or local package

Set `wiki_host` to the absolute target host path and `wiki_tarball` to either the official GitHub Release URL (`https://github.com/ebookshelfai-source/PARA-wiki/releases/latest/download/llm-kms-wiki.tgz`) or the absolute path of a local `.tgz`. Install into the dedicated tools folder so subsequent sessions can reuse it without a global install or changes to the host's npm manifest. Resolve package dependencies through npm. Keep the tool and generated files outside the knowledge bundle and inbox.

```sh
wiki_tool_prefix="$wiki_host/.wiki/tools/wiki-cli"
mkdir -p "$wiki_tool_prefix" &&
  (
    cd "$wiki_tool_prefix" &&
      npm install --prefix "$wiki_tool_prefix" --no-save --no-package-lock --ignore-scripts "$wiki_tarball"
  ) &&
  "$wiki_tool_prefix/node_modules/.bin/wiki" --help
```

Use the known checkout or explicit local package as the source for the CLI itself. Do not substitute a registry package with a similar name. CLI setup does not initialize, edit, back up, or sync the selected wiki.

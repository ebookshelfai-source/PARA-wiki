import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const readmes = ["README.md", "README.ko.md"];
const labelLinks = /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:(?:\s+["'][^\n]*?["'])?\s*)\)/gu;

// The repository uses inline Markdown links and ATX headings. Ignore fenced
// code and comments so examples do not become required paths or anchors.
function markdown(path) {
  let fence;
  return readFileSync(path, "utf8").replace(/<!--[\s\S]*?-->/gu, "").split(/\r?\n/u).map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      return "";
    }
    if (!marker) return line;
    fence = marker[1];
    return "";
  });
}

const anchors = new Map();
function hasAnchor(path, anchor) {
  if (!anchors.has(path)) {
    const used = new Set();
    for (const line of markdown(path)) {
      const heading = /^ {0,3}#{1,6}\s+(.+?)\s*$/u.exec(line);
      if (!heading) continue;
      const slug = heading[1].replace(/\s+#+$/u, "")
        .toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\s-]/gu, "").replace(/\s/gu, "-");
      let candidate = slug;
      for (let suffix = 1; used.has(candidate); suffix++) candidate = `${slug}-${suffix}`;
      used.add(candidate);
    }
    anchors.set(path, used);
  }
  return anchors.get(path).has(anchor);
}

let failed = false;
function report(file, line, problem) {
  console.error(`${file}:${line}: ${problem}`);
  failed = true;
}

for (const file of readmes) {
  const source = resolve(repo, file);
  const translation = readmes.find(name => name !== file);
  let translated = false;
  for (const [line, value] of markdown(source).entries()) {
    for (const link of value.matchAll(labelLinks)) {
      const target = link[1] ?? link[2];
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(target)) continue;
      try {
        const parts = /^(.*?)(?:#(.*))?$/u.exec(target);
        const path = resolve(dirname(source), decodeURIComponent(parts[1] || file));
        const real = realpathSync(path);
        const withinRepo = relative(repo, real);
        if (isAbsolute(withinRepo) || withinRepo === ".." || withinRepo.startsWith(`..${sep}`)) {
          throw new Error("link target is outside the repository");
        }
        if (link[0].startsWith("!") && !statSync(real).isFile()) throw new Error("image target is not a file");
        if (parts[2] && !hasAnchor(real, decodeURIComponent(parts[2]))) throw new Error("heading anchor not found");
        if (!link[0].startsWith("!") && path === resolve(repo, translation)) translated = true;
      } catch (error) {
        report(file, line + 1, `${target}: ${error.code ?? error.message}`);
      }
    }
  }
  if (!translated) report(file, 1, `missing link to ${translation}`);
}

if (failed) process.exitCode = 1;
else console.log("README translations, local links, headings, and images are valid.");

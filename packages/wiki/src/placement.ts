import { lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { atomicFile } from "./atomic-file.js";
import { bundleRoot, readDocument } from "./bundle.js";
import { readCompatibility } from "./compatibility.js";
import { parseFrontmatterStrict } from "./validate.js";

const purposes = new Map([
  ["report", "resource/reports"], ["reference", "resource/reference"], ["guide", "resource/guides"],
  ["pipeline", "resource/processes"], ["source-list", "resource/processes"], ["content", "resource/content"],
  ["image-asset", "resource/content"], ["profile", "resource/profiles"], ["plan", "project"],
  ["prompt", "resource/content"],
]);

const slug = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "")
  .replace(/[_\s-]+/gu, "-").replace(/^-|-$/gu, "");

interface PlacementOptions {
  project: string;
  title?: string;
  type?: string;
  topic?: string;
  projectName?: string;
  filename?: string;
}

function location(root: string, path: string) {
  let current = root;
  for (const part of path.split("/")) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Unsafe symlink: ${current}`);
    }
  }
  return current;
}

function directory(root: string, path: string) {
  return lstatSync(location(root, path), { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function concept(title: string, description: string, tags: string[], body: string, draft: boolean) {
  const metadata = ['---', 'okf_version: "0.2"', `title: ${JSON.stringify(title)}`, 'type: concept',
    `description: ${JSON.stringify(description)}`, ...(draft ? ["status: draft"] : []), "tags:",
    ...tags.map(tag => `  - ${tag}`), "---", "", body];
  return metadata.join("\n");
}

export function place({ project, title = "New Document", type = "type/reference", topic = "", projectName = "",
  filename }: PlacementOptions) {
  const root = bundleRoot(project);
  const agreement = readCompatibility(root);
  if (!agreement.compatible) return { ...agreement, action: "place" };
  const topicSlug = slug(topic);
  const projectSlug = slug(projectName);
  const typeName = type.replace(/^type\//u, "");
  if ((topic && !topicSlug) || (projectName && !projectSlug) || !/^[a-z0-9_-]+$/u.test(typeName) ||
      /[\u0000-\u001f]/u.test(title) || (filename && /[\\/\u0000-\u001f]/u.test(filename))) {
    throw new Error("Invalid placement metadata or filename.");
  }
  const purpose = projectSlug ? "project" : purposes.get(typeName) ?? "resource/reference";
  const files = new Map<string, string>();
  const updates = new Map<string, string>();
  let target = purpose;
  let newFolder = false;
  let reason = `Flat placement under ${purpose}/ to prevent orphan singleton folders (topic docs < 3).`;
  let hint: string | null = null;
  function addLink(path: string, line: string) {
    const existing = files.get(path) ?? updates.get(path) ??
      (lstatSync(location(root, path), { throwIfNoEntry: false }) ? readDocument(root, path).text : undefined);
    if (existing === undefined || existing.includes(line)) return;
    (files.has(path) ? files : updates).set(path, existing.trimEnd() + "\n" + line + "\n");
  }
  const label = (text: string) => text.replace(/[\\[\]]/gu, "\\$&");
  if (projectSlug) {
    target = `project/${projectSlug}`;
    newFolder = !directory(root, target);
    reason = `Project-bound document mapped to ${target}/.`;
    if (newFolder) {
      files.set(`${target}/index.md`, `# ${title} Hub\n\n## Documents\n\n- [Overview](overview.md)\n`);
      files.set(`${target}/overview.md`, concept(`${title} Overview`, `Overview and core knowledge for ${projectSlug}.`,
        [`project/${projectSlug}`, "status/active", "type/plan"], `# ${title} Overview\n\n## Purpose\n\n`, false));
      addLink("project/index.md", `- [${label(title)} Hub](${projectSlug}/index.md) - Project hub for ${projectSlug}.`);
    }
  } else if (topicSlug) {
    const cluster = `${purpose}/${topicSlug}`;
    if (directory(root, cluster) && lstatSync(location(root, `${cluster}/index.md`), { throwIfNoEntry: false })?.isFile()) {
      target = cluster;
      reason = `Existing topic cluster found at ${cluster}/.`;
    } else if (directory(root, purpose)) {
      const matches = readdirSync(location(root, purpose), { withFileTypes: true }).filter(entry => {
        if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name.startsWith("_") ||
            ["index.md", "log.md"].includes(entry.name)) return false;
        const tags = parseFrontmatterStrict(readDocument(root, `${purpose}/${entry.name}`).text).fields?.tags;
        return Array.isArray(tags) && tags.includes(`topic/${topicSlug}`);
      });
      if (matches.length >= 2) {
        target = cluster;
        newFolder = true;
        files.set(`${target}/index.md`, `# ${topic}\n\n## Documents\n\n`);
        reason = `Accumulation threshold reached (${matches.length + 1} docs >= 3); promoted to subfolder ${cluster}/.`;
        hint = "Run wiki reorganize to group previous matching files.";
        addLink(`${purpose}/index.md`, `- [${label(topic)}](${topicSlug}/index.md) - Topic cluster for ${topicSlug}.`);
      }
    }
  }
  const name = filename ? (filename.endsWith(".md") ? filename : filename + ".md") :
    files.has(`${target}/overview.md`) ? "overview.md" : `${slug(title) || "new-document"}.md`;
  if (name.startsWith(".") || name === "index.md" || name === "log.md") {
    throw new Error("Reserved placement filename.");
  }
  const targetFile = posix.join(target, name);
  if (!files.has(targetFile) && !lstatSync(location(root, targetFile), { throwIfNoEntry: false })) {
    const tags = [`type/${typeName}`, ...(topicSlug ? [`topic/${topicSlug}`] : []),
      ...(projectSlug ? [`project/${projectSlug}`] : [])];
    files.set(targetFile, concept(title, `${title} documentation.`, tags, `# ${title}\n\n`, true));
  }
  addLink(`${target}/index.md`, `- [${label(title)}](${encodeURIComponent(name)}) — 검토 대기`);
  for (const path of [...files.keys(), ...updates.keys()]) location(root, path);
  for (const [path, text] of files) {
    const destination = location(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    if (realpathSync(dirname(destination)) !== dirname(destination)) throw new Error("Unsafe placement directory.");
    writeFileSync(destination, text, { flag: "wx" });
  }
  for (const [path, text] of updates) {
    const file = location(root, path);
    atomicFile(file, text, lstatSync(file).mode & 0o777, true);
  }
  return { ok: true, code: 0, action: "place", changed: files.size + updates.size > 0, target_dir: target,
    target_file: targetFile, is_new_folder: newFolder, created_files: [...files.keys()], reason, hint };
}

import { lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { linesOf, readDocument } from "./bundle.js";

const expected = { okf_version: "0.2", knowledge_contract: "1" };
type ContractField = keyof typeof expected;
const fields = Object.keys(expected) as ContractField[];
type Contract = Record<ContractField, string | null>;

function result(root: string, index: string, actual: Contract, error: string | null) {
  const missing = fields.filter(field => actual[field] === null);
  const mismatches = Object.fromEntries(fields.filter(field => actual[field] !== expected[field])
    .map(field => [field, { expected: expected[field], actual: actual[field] }]));
  const compatible = error === null && Object.keys(mismatches).length === 0;
  const upgradeAvailable = error === null && actual.okf_version === expected.okf_version &&
    (actual.knowledge_contract === null || actual.knowledge_contract === "0");
  let next = "Knowledge contract matches; read and write operations are allowed.";
  if (upgradeAvailable) next = "Run upgrade --project <bundle> to preview a supported upgrade.";
  else if (!compatible) next = "Use the matching knowledge-curator skill or perform a reviewed contract migration.";
  return {
    ok: compatible, code: compatible ? 0 : 2, action: "check-compatibility", changed: false,
    compatible, mode: compatible ? "read-write" : "read-only", upgrade_available: upgradeAvailable,
    bundle_root: root, index_file: index, error, expected, actual, missing, mismatches, next,
  };
}

export function compatibilityFromText(root: string, index: string, text: string, sidecar?: string) {
  const actual: Contract = { okf_version: null, knowledge_contract: null };
  const lines = linesOf(text);
  let error: string | null = null;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (lines[0]?.trim() !== "---") error = "frontmatter opening marker is missing";
  else if (end < 0) error = "frontmatter closing marker is missing";
  else {
    for (const line of lines.slice(1, end)) {
      const match = /^(okf_version|knowledge_contract):\s*(.+?)\s*$/u.exec(line);
      if (match) actual[match[1] as ContractField] = match[2].trim().replace(/^(["'])(.*)\1$/u, "$2");
    }
  }
  if (sidecar !== undefined) {
    try {
      const data: unknown = JSON.parse(sidecar);
      if (!data || typeof data !== "object" || !("knowledge_contract" in data) ||
          typeof data.knowledge_contract !== "string") {
        throw new Error("Contract JSON must contain a string knowledge_contract");
      }
      if (actual.knowledge_contract !== null && actual.knowledge_contract !== data.knowledge_contract) {
        throw new Error("Index and sidecar contracts disagree");
      }
      actual.knowledge_contract = data.knowledge_contract;
    } catch (cause) {
      error = String(cause instanceof Error ? cause.message : cause);
    }
  }
  return result(root, index, actual, error);
}

export function readCompatibility(project: string) {
  let root = resolve(project);
  try {
    root = realpathSync(root);
    const { text } = readDocument(root, "index.md");
    const sidecar = lstatSync(join(root, ".knowledge-contract.json"), { throwIfNoEntry: false });
    if (sidecar?.isSymbolicLink()) throw new Error("Contract file must not be a symlink");
    return compatibilityFromText(root, join(root, "index.md"), text,
      sidecar ? readDocument(root, ".knowledge-contract.json").text : undefined);
  } catch (cause) {
    return result(root, join(root, "index.md"), { okf_version: null, knowledge_contract: null },
      cause instanceof Error ? cause.message : String(cause));
  }
}

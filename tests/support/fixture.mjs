import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const guide = "resource/guides/search.md";
export const report = "resource/reports/2025-04-01-search.md";
export const query = "하이브리드검색";
export const quote = "하이브리드 검색은 위키 문서에서 태그와 키워드를 함께 찾습니다.";
export const marker = '---\nokf_version: "0.2"\n---\n# Knowledge\n';
export const digest = data => "sha256:" + createHash("sha256").update(data).digest("hex");

export function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "wiki 한글 fixture-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "docs", "knowledge");
  const inbox = join(base, "docs", "inbox");
  write(join(root, "index.md"), marker);
  write(join(root, guide), `---\r\ntitle: 검색 안내\r\ntags:\r\n  - type/guide\r\n  - topic/search\r\ndate: 2020-01-01\r\n---\r\n# 검색 안내\r\n\r\n## 검색 절차\r\n${quote}\r\nhybridalias\r\n`);
  write(join(root, report), "---\ntitle: 검색 보고서\ntags:\n  - type/report\n  - topic/search\n---\n# 검색 보고서\n\n## 검색 결과\n하이브리드 검색 평가 결과입니다.\nhybridalias\n");
  write(join(inbox, "sample.md"), "# Source\nprivateinbox\n");
  write(join(root, "inbox", "_processed", "archive.md"), "# Archive\nprivatearchive\n");
  const outside = join(base, "external", "outside.md");
  write(outside, "# Outside\nprivateoutside\n");
  return { base, root, inbox, outside, cache: join(base, "derived", "search.sqlite") };
}

export function snapshot(dir) {
  return Object.fromEntries(readdirSync(dir).sort().map(name => {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) return [name, snapshot(path)];
    return [name, [stat.mtimeMs, stat.isSymbolicLink() ? readlinkSync(path) : readFileSync(path)]];
  }));
}

export const paths = result => result.hits.map(hit => hit.path);

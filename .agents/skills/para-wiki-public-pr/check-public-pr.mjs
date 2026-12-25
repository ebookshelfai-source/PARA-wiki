#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { TextDecoder } from 'node:util';

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    maxBuffer: 20 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

const [base, head, draft, ...args] = process.argv.slice(2);
const publicExample = args[0] === '--public-example';
const paths = publicExample ? args.slice(1) : args;
const oldInboxReadme = 'docs/inbox/README.md';

function isPublicExample(path) {
  if (!publicExample) return false;
  if ([oldInboxReadme, 'wiki/personal/inbox/README.md', 'wiki/personal/knowledge/.knowledge-contract.json'].includes(path)) {
    return true;
  }
  const prefix = 'wiki/personal/knowledge/';
  return path.startsWith(prefix) && path.endsWith('.md') && !forbidden.test(path.slice(prefix.length));
}
const sha = /^[a-f0-9]{40}$/;
const forbidden = /(?:^|\/)(?:\.wiki|\.agentos|\.git|\.obsidian|runs|inbox|wiki|\.env(?:\.[^/]*)?)(?:\/|$)/i;
const patterns = [
  ['email', /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i],
  ['credential', /-----BEGIN [^-\n]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:api[_-]?key|password|secret|token)\s*[:=]\s*["'][^"'\s]{8,}/i],
  ['local path', /(?:\/(?:home|Users)\/[^/\s]+\/|[a-z]:\\Users\\)/i],
  ['internal address', /https?:\/\/(?:localhost|[^/\s:]+\.(?:internal|local|corp|lan)|(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.[\d.]+)(?=[:/\s"'?#]|$)/i],
];

function scan(value, location) {
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(value);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(decoded)) {
    throw new Error(`Non-text data at ${location}`);
  }
  for (const [kind, pattern] of patterns) {
    if (pattern.test(decoded)) throw new Error(`${kind} at ${location}`);
  }
}

function check() {
  if (!sha.test(base ?? '') || !sha.test(head ?? '') || !draft || !paths.length) {
    throw new Error('Usage: node check-public-pr.mjs BASE_SHA HEAD_SHA DRAFT_FILE [--public-example] approved/path ...');
  }
  scan(readFileSync(draft), 'PR draft');
  const allowed = new Set(paths);
  for (const path of allowed) {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(path) ||
        path.split('/').some(part => part === '.' || part === '..') ||
        (forbidden.test(path) && !path.startsWith('packages/wiki/') && !isPublicExample(path))) {
      throw new Error('Invalid or prohibited approved path');
    }
    // The public package name is permitted, but private segments beneath it are still prohibited.
    if (path.startsWith('packages/wiki/') && forbidden.test(path.slice('packages/wiki/'.length))) {
      throw new Error('Prohibited public package path');
    }
    scan(Buffer.from(path), 'approved path');
  }
  git('merge-base', '--is-ancestor', base, head);
  const commits = git('rev-list', '--reverse', `${base}..${head}`).toString().trim().split(/\s+/).filter(Boolean);
  if (!commits.length) throw new Error('No candidate commits');
  let previous = base;
  for (const commit of commits) {
    const object = git('cat-file', 'commit', commit);
    const split = object.indexOf('\n\n');
    const headers = object.subarray(0, split).toString().split('\n');
    if (headers.filter(line => line.startsWith('parent ')).join('') !== `parent ${previous}`) {
      throw new Error(`Nonlinear history at ${commit}`);
    }
    for (const line of headers) {
      if (/^(tree|parent) [a-f0-9]{40}$/.test(line)) continue;
      const identity = /^(?:author|committer) (.+) <([^<>]+)> \d+ [+-]\d{4}$/.exec(line);
      if (!identity || !/^(?:\d+\+)?[a-z0-9][a-z0-9-]*@users\.noreply\.github\.com$/i.test(identity[2])) {
        throw new Error(`Unapproved commit metadata at ${commit}`);
      }
      scan(Buffer.from(identity[1]), `identity in ${commit}`);
    }
    scan(object.subarray(split + 2), `message in ${commit}`);
    const changed = git('diff-tree', '-r', '--no-commit-id', '--no-renames', '--ignore-submodules=none', '--name-only', '-z', previous, commit)
      .toString().split('\0').filter(Boolean);
    for (const [index, path] of changed.entries()) {
      const location = `file ${index + 1} in ${commit}`;
      if (!allowed.has(path)) throw new Error(`Unapproved path at ${location}`);
      const entry = git('ls-tree', '-z', commit, '--', path).toString();
      if (!entry) continue;
      if (path === oldInboxReadme) throw new Error(`Legacy inbox file must be deleted at ${location}`);
      const blob = /^100(?:644|755) blob ([a-f0-9]{40})\t/.exec(entry);
      if (!blob) throw new Error(`Unsupported file type at ${location}`);
      scan(git('cat-file', 'blob', blob[1]), location);
    }
    previous = commit;
  }
  console.log(`Checked ${commits.length} candidate commit(s) at ${head}`);
}

try {
  check();
} catch (error) {
  console.error(error.code || error instanceof TypeError ? 'Unable to inspect candidate Git data' : error.message);
  process.exitCode = 1;
}

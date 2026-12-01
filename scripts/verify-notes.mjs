#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.env.NOTE_WORKSPACE ?? process.cwd());
const notesRoot = path.join(root, '.agents', 'notes');
const lifecycles = new Set(['proposed', 'implemented', 'rejected', 'archived']);
const classes = new Set(['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing']);
const errors = [];
const files = [];
const noteContents = new Map();
const activeLink = /\[([^\]]+)\]\(([^)]+)\)/g;

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(full);
  }
}

walk(notesRoot);
for (const file of files) {
  const rel = path.relative(notesRoot, file).split(path.sep).join('/');
  const [lifecycle, category, filename] = rel.split('/');
  const content = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const noteId = `.agents/notes/${rel}`;
  noteContents.set(noteId, content);
  const lines = content.split('\n');
  const fail = (message) => errors.push(`${rel}: ${message}`);
  if (!lifecycles.has(lifecycle) || !classes.has(category) || !/^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/.test(filename ?? '')) fail('path must be lifecycle/class/YYYY-MM-DD-topic.md');
  if (!/^# Agent Note[:：] ?\S/.test(lines[0] ?? '') || lines[1] !== '') fail('invalid Agent Note title header');
  const status = lifecycle === 'rejected' ? /^Status: rejected — .+$/ : lifecycle === 'archived' ? /^Status: implemented$/ : new RegExp(`^Status: ${lifecycle}$`);
  if (!status.test(lines[2] ?? '')) fail('Status header must match lifecycle folder');
  if (lifecycle === 'archived') {
    if (!/^Archived: \d{4}-\d{2}-\d{2}$/.test(lines[3] ?? '') || lines[4] !== '') fail('archived note must have Archived: YYYY-MM-DD directly after Status');
  } else if (lines[3] !== '') fail('line 4 must be blank after Status');
  const headings = lines.filter((line) => /^## /.test(line.trim())).map((line) => line.trim().toLowerCase());
  const has = (...choices) => choices.some((heading) => headings.includes(heading.toLowerCase()));
  if (!has('## Problem', '## 问题')) fail('missing Problem section');
  if (!has('## Alternatives considered', '## 备选方案')) fail('missing Alternatives considered section');
  if (lifecycle === 'proposed' && (!has('## Proposal', '## 提案', '## 提议', '## 方案') || !has('## Acceptance criteria', '## 验收标准', '## 验收条件', '## 接受标准') || !has('## Risks', '## 风险'))) fail('proposed note missing required sections');
  if (lifecycle === 'implemented' && (!has('## Decision', '## 决策', '## 决定') || !has('## Consequences', '## 后果', '## 影响', '## 结果'))) fail('implemented note missing required sections');
  if (lifecycle === 'rejected' && !has('## Proposal', '## 提案', '## 提议', '## 方案')) fail('rejected note missing Proposal section');
  const alternativesIndex = lines.findIndex((line) => ['## Alternatives considered', '## 备选方案'].includes(line.trim()));
  if (alternativesIndex >= 0) {
    const nextHeading = lines.findIndex((line, index) => index > alternativesIndex && /^## /.test(line.trim()));
    if (!lines.slice(alternativesIndex + 1, nextHeading < 0 ? lines.length : nextHeading).join('\n').trim()) fail('Alternatives considered section must not be empty');
  }
  if (lifecycle === 'archived' && !/^Replaced by:\s+\S+/m.test(content)) fail('archived note must identify its replacement with Replaced by:');

  if (lifecycle !== 'archived') {
    for (const match of content.matchAll(activeLink)) {
      const target = (match[2] ?? '').replace(/^<|>$/g, '').split('#')[0];
      if (!target || /^(https?:|mailto:|#)/i.test(target) || target.includes('…')) continue;
      const resolved = path.resolve(path.dirname(file), target);
      const boundary = `${notesRoot}${path.sep}`;
      if (resolved.startsWith(boundary) && !existsSync(resolved)) fail(`broken note link: ${target}`);
    }
  }
}

const notePrefix = '.agents/notes/';
for (const [noteId, content] of noteContents) {
  const [lifecycle, category, filename] = noteId.slice(notePrefix.length).split('/');
  const replaces = [...content.matchAll(/^Replaces:\s+(\S+)\s*$/gm)].map((match) => match[1]);
  const replacedBy = [...content.matchAll(/^Replaced by:\s+(\S+)\s*$/gm)].map((match) => match[1]);
  const rel = noteId.slice(notePrefix.length);
  if (lifecycle === 'archived') {
    if (replacedBy.length !== 1 || !/^\.agents\/notes\/implemented\/(feature|bug-fix|simplification|architecture|process|testing)\/\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/.test(replacedBy[0] ?? '')) {
      errors.push(`${rel}: archived note must have one canonical Replaced by implemented path`);
      continue;
    }
    const successor = noteContents.get(replacedBy[0]);
    if (!successor) errors.push(`${rel}: replacement note is missing: ${replacedBy[0]}`);
    else if (!replacesPathContains(successor, noteId)) errors.push(`${rel}: replacement note does not point back with Replaces: ${noteId}`);
  } else if (replaces.length > 0) {
    if (!['proposed', 'implemented'].includes(lifecycle)) errors.push(`${rel}: only proposed/implemented notes may declare Replaces`);
    const expectedSuccessor = lifecycle === 'proposed' ? noteId.replace('/proposed/', '/implemented/') : noteId;
    for (const archived of replaces) {
      if (!/^\.agents\/notes\/archived\/(feature|bug-fix|simplification|architecture|process|testing)\/\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/.test(archived)) {
        errors.push(`${rel}: invalid Replaces path: ${archived}`);
        continue;
      }
      const predecessor = noteContents.get(archived);
      if (!predecessor) errors.push(`${rel}: archived predecessor is missing: ${archived}`);
      else if (!replacedByPathIs(predecessor, expectedSuccessor)) errors.push(`${archived}: Replaced by must point to ${expectedSuccessor}`);
    }
  }
}

function replacesPathContains(content, noteId) {
  return [...String(content).matchAll(/^Replaces:\s+(\S+)\s*$/gm)].some((match) => match[1] === noteId);
}

function replacedByPathIs(content, noteId) {
  return [...String(content).matchAll(/^Replaced by:\s+(\S+)\s*$/gm)].some((match) => match[1] === noteId);
}

const archivedRoot = path.join(notesRoot, 'archived');
const archivedFiles = files.filter((file) => file.startsWith(`${archivedRoot}${path.sep}`));
const manifestPath = path.join(archivedRoot, 'manifest.json');
if (archivedFiles.length && !existsSync(manifestPath)) errors.push('archived/manifest.json missing');
if (existsSync(manifestPath)) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); }
  catch { errors.push('archived/manifest.json is invalid JSON'); }
  if (manifest) {
    for (const file of archivedFiles) {
      const key = `archived/${path.relative(archivedRoot, file).split(path.sep).join('/')}`;
      const expected = manifest.files?.[key];
      const actual = `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
      if (!expected || expected !== actual) errors.push(`${key}: missing or mismatched archive seal`);
    }
    for (const key of Object.keys(manifest.files ?? {})) {
      if (!existsSync(path.join(notesRoot, key))) errors.push(`${key}: sealed file is missing`);
    }
  }
}

if (errors.length) {
  console.error(errors.map((error) => `verify-notes: ${error}`).join('\n'));
  process.exitCode = 1;
} else {
  console.log(`ok: ${files.length} note(s) verified`);
}

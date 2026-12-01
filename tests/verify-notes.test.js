import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'verify-notes.mjs');

function workspace(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'verify-notes-'));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

function run(root) {
  try {
    execFileSync(process.execPath, [script], { cwd: root, stdio: 'pipe', env: { ...process.env, NOTE_WORKSPACE: root } });
    return { code: 0, output: '' };
  } catch (error) {
    return { code: error.status ?? 1, output: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}

const proposed = [
  '# Agent Note: New cache policy', '', 'Status: proposed', '',
  '## Problem', 'Cache invalidation is implicit.',
  '## Proposal', 'Invalidate per workspace.',
  '## Alternatives considered', 'A global cache is simpler but leaks across workspaces.',
  '## Acceptance criteria', 'Workspaces stay isolated.',
  '## Risks', 'Invalidation needs tests.',
].join('\n');

const implementedBody = [
  '## Problem', 'Cache invalidation is implicit.',
  '## Decision', 'Invalidate per workspace.',
  '## Alternatives considered', 'A global cache is simpler but leaks across workspaces.',
  '## Consequences', 'Every workspace refreshes independently.',
].join('\n');

test('a plain proposed note verifies', () => {
  const root = workspace({ '.agents/notes/proposed/architecture/2026-12-01-cache-policy.md': proposed });
  assert.equal(run(root).code, 0);
  rmSync(root, { recursive: true, force: true });
});

test('a reciprocal archive pair verifies, and a missing back-link fails', () => {
  const archivedPath = '.agents/notes/archived/architecture/2026-12-01-old-cache.md';
  const successorPath = '.agents/notes/implemented/architecture/2026-12-01-new-cache.md';
  const archived = ['# Agent Note: Old cache', '', 'Status: implemented', 'Archived: 2026-12-01', '', implementedBody, `Replaced by: ${successorPath}`].join('\n');
  const successor = ['# Agent Note: New cache', '', 'Status: implemented', '', implementedBody, `Replaces: ${archivedPath}`].join('\n');
  const seal = `sha256:${createHash('sha256').update(archived).digest('hex')}`;
  const manifest = JSON.stringify({ files: { 'archived/architecture/2026-12-01-old-cache.md': seal } }, null, 2);
  const ok = workspace({ [archivedPath]: archived, [successorPath]: successor, '.agents/notes/archived/manifest.json': manifest });
  assert.equal(run(ok).code, 0);
  rmSync(ok, { recursive: true, force: true });

  const broken = workspace({
    [archivedPath]: archived,
    [successorPath]: successor.replace(`\nReplaces: ${archivedPath}`, ''),
    '.agents/notes/archived/manifest.json': manifest,
  });
  const brokenRun = run(broken);
  assert.equal(brokenRun.code, 1);
  assert.match(brokenRun.output, /does not point back with Replaces/);
  rmSync(broken, { recursive: true, force: true });
});

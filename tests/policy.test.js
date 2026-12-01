import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractCommand,
  extractPathValues,
  isCommitCommand,
  isNotesPath,
  isSuccessfulVerifyResult,
  isVerifyNotesCommand,
  isWriteLikeTool,
  validateNoteContent,
  validateNotePath,
} from '../src/policy.js';

test('note paths are workspace-relative and confined to the notes tree', () => {
  assert.equal(isNotesPath('./.agents/notes/proposed/architecture/2026-01-01-topic.md'), true);
  assert.equal(isNotesPath('/workspace/.agents/notes/proposed/architecture/2026-01-01-topic.md'), true);
  assert.equal(isNotesPath('../.agents/notes/proposed/architecture/2026-01-01-topic.md'), false);
  assert.equal(isNotesPath('/workspace/../outside/.agents/notes/note.md'), false);
  assert.equal(validateNotePath('.agents/notes/proposed/process/2026-01-01-note.md'), true);
  assert.equal(validateNotePath('.agents/notes/archived/process/2026-01-01-note.md'), false);
  assert.equal(validateNotePath('.agents/notes/proposed/process/../../outside.md'), false);
});

test('path extraction identifies structured file arguments only', () => {
  assert.deepEqual(extractPathValues({ files: [{ path: '.agents/notes/proposed/architecture/n.md' }] }), ['.agents/notes/proposed/architecture/n.md']);
  assert.deepEqual(extractPathValues({ command: 'echo .agents/notes' }), []);
});

test('tool command extraction supports nested execution arguments', () => {
  assert.match(extractCommand({ arguments: { command: 'npm run verify-notes' } }), /npm run verify-notes/);
  assert.equal(isVerifyNotesCommand({ name: 'bash', arguments: { command: 'npm run verify-notes' } }), true);
  assert.equal(isVerifyNotesCommand({ name: 'tool_spoof', arguments: { text: 'npm run verify-notes' } }), false);
  assert.equal(isVerifyNotesCommand({ name: 'bash', arguments: { text: 'npm run verify-notes' } }), false);
  assert.equal(isVerifyNotesCommand({ name: 'bash', arguments: { command: 'npm test' } }), false);
  assert.equal(isSuccessfulVerifyResult({ isError: false, value: { exitCode: 0 } }), true);
  assert.equal(isSuccessfulVerifyResult({ isError: false, value: { exitCode: 1 } }), false);
  assert.equal(isSuccessfulVerifyResult({ isError: false, value: 'ok' }), false);
  assert.equal(isSuccessfulVerifyResult({ isError: true, error: { message: 'failed' } }), false);
});

test('commit gate recognizes shell and named commit tools', () => {
  assert.equal(isCommitCommand({ name: 'terminal', arguments: { command: 'git -C repo commit -m done' } }), true);
  assert.equal(isCommitCommand({ name: 'terminal', arguments: { command: 'git -c user.name=test commit -m done' } }), true);
  assert.equal(isCommitCommand({ name: 'git_commit', arguments: { message: 'done' } }), true);
  assert.equal(isCommitCommand({ name: 'terminal', arguments: { command: 'git status' } }), false);
  assert.equal(isCommitCommand({ name: 'terminal', arguments: { command: 'git status && echo commit' } }), false);
  assert.equal(isCommitCommand({ name: 'git', arguments: { operation: 'status', message: 'commit' } }), false);
  assert.equal(isCommitCommand({ name: 'git', arguments: { operation: 'commit' } }), true);
});

test('write tools are gated while read tools remain available', () => {
  assert.equal(isWriteLikeTool({ name: 'workspace_edit' }), true);
  assert.equal(isWriteLikeTool({ name: 'terminal' }), true);
  assert.equal(isWriteLikeTool({ name: 'workspace_read' }), false);
});

test('proposed note must meet lifecycle and structure requirements', () => {
  const path = '.agents/notes/proposed/architecture/2026-01-01-example.md';
  const body = [
    '# Agent Note: Example', '', 'Status: proposed', '',
    '## Problem', 'A problem.', '## Proposal', 'A proposal.',
    '## Alternatives considered', 'No alternatives.',
    '## Acceptance criteria', 'A criterion.', '## Risks', 'A risk.',
  ].join('\n');
  assert.equal(validateNoteContent(path, body), undefined);
  assert.match(validateNoteContent(path, body.replace('Status: proposed', 'Status: implemented')), /Status/);
  assert.match(validateNoteContent(path, body.replace('No alternatives.', '')), /Alternatives/);
});

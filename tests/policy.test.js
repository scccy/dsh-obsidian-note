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

test('workspace file writes are gated without misclassifying task orchestration tools', () => {
  assert.equal(isWriteLikeTool({ name: 'workspace_edit' }), true);
  assert.equal(isWriteLikeTool({ name: 'file_write' }), true);
  assert.equal(isWriteLikeTool({ name: 'writeFile' }), true);
  assert.equal(isWriteLikeTool({ name: 'terminal' }), true);
  assert.equal(isWriteLikeTool({ name: 'terminal_exec' }), true);
  assert.equal(isWriteLikeTool({ name: 'apply_patch' }), true);
  assert.equal(isWriteLikeTool({ name: 'workspace_read' }), false);
  assert.equal(isWriteLikeTool({ name: 'todo_write' }), false);
  assert.equal(isWriteLikeTool({ name: 'team_task_update' }), false);
  assert.equal(isWriteLikeTool({ name: 'task_create' }), false);
});

test('simple read-only shell commands pass without preflight while ambiguous or mutating commands stay gated', () => {
  const allowed = [
    'pwd',
    'rg -n "cache policy" src',
    'grep -R cache src',
    'git status --short',
    'git diff -- src/policy.js',
    'git -C repo diff -- src/policy.js',
    'git branch -a',
    'git branch --list topic',
    'git remote -v',
    'git tag -l',
    'git config --get user.email',
    'npm run verify-notes',
  ];
  for (const command of allowed) {
    assert.equal(isWriteLikeTool({ name: 'bash', arguments: { command } }), false, command);
  }

  const gated = [
    undefined,
    'rm -f temp.md',
    'python -c "print(1)"',
    'rg --pre "sed s/x/y/" pattern .',
    'git diff --ext-diff',
    'git show --textconv HEAD',
    'rg cache src && echo done',
    'cat note.md > copy.md',
    'echo $(pwd)',
    'find . -exec cat {} \\;',
    'find . -delete',
    'git branch topic',
    'git branch topic"--list"',
    'git remote add origin https://example.invalid/repo.git',
    'git tag -a v1 -m release',
    'git config --add user.email dev@example.invalid',
    'git -c alias.status=!touch\u0020/tmp/x status',
  ];
  for (const command of gated) {
    assert.equal(isWriteLikeTool({ name: 'bash', arguments: command ? { command } : {} }), true, String(command));
  }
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

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { apply } from '../index.js';

// Keep vault auto-detection and env overrides out of these fixtures.
delete process.env.OBSIDIAN_VAULT_PATH;

const notePath = '.agents/notes/implemented/architecture/2026-12-01-cache-policy.md';
const noteContent = [
  '# Agent Note: Cache policy', '', 'Status: implemented', '',
  '## Problem', 'Cache updates need a documented boundary.',
  '## Decision', 'Use a bounded cache and refresh it by workspace.',
  '## Alternatives considered', 'One alternative was a global cache.',
  '## Consequences', 'The cache is scoped to the workspace.',
].join('\n');

function harness(initialNotes = {}, config = {}) {
  let cwd = '/workspace';
  const files = new Map(Object.entries(initialNotes).map(([relative, content]) => [path.resolve(cwd, relative), content]));
  const directories = new Set();
  const events = new Map();
  const tools = new Map();
  const promptSections = [];
  const isDirectory = (target) => {
    const prefix = `${target}${path.sep}`;
    return directories.has(target) || target === path.resolve(cwd, '.agents/notes') || [...files.keys()].some((file) => file.startsWith(prefix));
  };
  const fs = {
    resolve: async (value, options = {}) => path.resolve(options.cwd ?? cwd, value),
    contains: (parent, child) => {
      const relative = path.relative(parent, child);
      return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    },
    stat: async (target) => files.has(target) ? { type: 'file' } : isDirectory(target) ? { type: 'directory' } : undefined,
    listDir: async (directory) => {
      const prefix = `${directory}${path.sep}`;
      const children = new Map();
      for (const file of files.keys()) {
        if (!file.startsWith(prefix)) continue;
        const rest = file.slice(prefix.length);
        const name = rest.split(path.sep)[0];
        const target = path.join(directory, name);
        children.set(name, { name, target, type: files.has(target) ? 'file' : 'directory' });
      }
      return [...children.values()];
    },
    readText: async (target) => files.get(target),
    writeText: async (target, content) => { files.set(target, content); },
    deleteFile: async (target) => { files.delete(target); },
  };
  // Host service used only to create missing vault directories (`mkdir -p`).
  const subprocess = {
    terminalEnvironment: async () => ({ platform: 'posix' }),
    resolveExecutable: async (command) => `/usr/bin/${command}`,
    spawn: (spec) => {
      directories.add(spec.argv[spec.argv.length - 1]);
      return { done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => ({ exitCode: 0, signal: null }) };
    },
  };
  const ctx = {
    skills: { register: () => () => {} },
    tools: { register: (definition) => { tools.set(definition.name, definition); return () => {}; } },
    systemPrompt: { section: (section) => { promptSections.push(section); return () => {}; } },
    workingDirectory: { ensure: async () => cwd },
    fs,
    get: (name) => (name === 'subprocess' ? subprocess : undefined),
    on: (event, handler) => {
      events.set(event, handler);
      return () => events.delete(event);
    },
  };
  const dispose = apply(ctx, config);
  const agent = { id: 'test-agent' };
  const signal = new AbortController().signal;
  return {
    agent,
    events,
    files,
    directories,
    tools,
    promptSections,
    signal,
    setWorkspace(value) { cwd = value; },
    async beginTurn(turn = 1) { await events.get('agent/pre-step')({ agent, turn }, async () => ({ kind: 'continue' })); },
    async runPreflight(args) { return tools.get('note_workflow_preflight').execute(args, { agent, signal }); },
    async runTool(name, args) { return tools.get(name).execute(args, { agent, signal }); },
    async execute(tool, args) {
      return events.get('tools/pre-execute')({ name: tool, arguments: args, agent, signal }, async () => ({ kind: 'continue' }));
    },
    result(tool, args, result) { events.get('tools/result')({ name: tool, arguments: args, agent, signal }, result); },
    dispose,
  };
}

test('system prompt requires agent-issued mechanical preflight before write tools', async () => {
  const h = harness();
  const workflowPrompt = h.promptSections.find((section) => section.name === 'note-first-workflow')?.text ?? '';
  assert.match(workflowPrompt, /must call note_workflow_preflight exactly once before the first workspace-file or shell write tool call/i);
  assert.match(workflowPrompt, /Do not ask the user to call this tool manually/i);

  await h.beginTurn();
  assert.equal((await h.execute('todo_write', { todos: [] })).kind, 'continue');
  assert.equal((await h.execute('team_task_update', { task_id: 'example' })).kind, 'continue');
  const command = { command: 'rm -f /workspace/.agents/notes/proposed/bug-fix/stale-note.md' };
  const denied = await h.execute('bash', command);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /Agent 必须先调用 note_workflow_preflight.*mode="mechanical".*用户无需手动操作/);
  const mechanical = await h.runPreflight({ mode: 'mechanical', topic: 'remove stale proposed note' });
  assert.equal(mechanical.status, 'mechanical-exempt');
  assert.equal((await h.execute('bash', command)).kind, 'continue');

  await h.beginTurn(2);
  assert.equal((await h.execute('bash', command)).kind, 'deny');
  h.dispose();
});

test('read-only shell investigation is allowed before preflight while ambiguous commands remain gated', async () => {
  const h = harness();
  await h.beginTurn();

  for (const command of ['pwd', 'rg -n "cache policy" .', 'grep -R cache src', 'git status --short', 'git diff -- src/policy.js']) {
    assert.equal((await h.execute('bash', { command })).kind, 'continue', command);
  }
  assert.equal((await h.execute('bash', { command: 'git branch new-topic' })).kind, 'deny');
  assert.equal((await h.execute('bash', { command: 'rg cache . && rm -f file' })).kind, 'deny');
  h.dispose();
});

test('preflight requires updating an owning note and rejects spoofed verification', async () => {
  const h = harness({ [notePath]: noteContent });
  await h.beginTurn();
  const inspected = await h.runPreflight({ mode: 'inspect', topic: 'cache policy', keywords: ['cache'] });
  assert.equal(inspected.searched, 1);

  const unrelated = '.agents/notes/proposed/architecture/2026-12-01-new-cache.md';
  const unrelatedResult = await h.runPreflight({ mode: 'confirm', notePath: unrelated });
  assert.match(unrelatedResult.error, /已命中同主题笔记/);

  const unchanged = await h.runPreflight({ mode: 'confirm', notePath });
  assert.match(unchanged.error, /尚未更新/);

  h.files.set(path.resolve('/workspace', notePath), `${noteContent}\nUpdated for this request.`);
  const confirmed = await h.runPreflight({ mode: 'confirm', notePath });
  assert.equal(confirmed.ok, true);
  assert.equal((await h.execute('workspace_write', { path: '/workspace/src/cache.js' })).kind, 'continue');

  await h.execute('other_tool', { text: 'npm run verify-notes' });
  h.result('other_tool', { text: 'npm run verify-notes' }, { isError: false, value: { exitCode: 0 } });
  assert.equal((await h.execute('git_commit', { message: 'finish' })).kind, 'deny');

  await h.execute('bash', { command: 'npm run verify-notes' });
  h.result('bash', { command: 'npm run verify-notes' }, { isError: false, value: { exitCode: 0 } });
  assert.equal((await h.execute('git_commit', { message: 'finish' })).kind, 'continue');
  h.dispose();
});

test('superseding a matched decision requires a same-batch archive and reciprocal references', async () => {
  const h = harness({ [notePath]: noteContent });
  await h.beginTurn();
  await h.runPreflight({ mode: 'inspect', topic: 'cache policy', keywords: ['cache'] });

  const proposedPath = '.agents/notes/proposed/architecture/2026-12-01-new-cache-policy.md';
  const archivedPath = '.agents/notes/archived/architecture/2026-12-01-cache-policy.md';
  const implementedPath = proposedPath.replace('/proposed/', '/implemented/');
  const archivedContent = [
    '# Agent Note: Cache policy', '', 'Status: implemented', 'Archived: 2026-12-01', '',
    noteContent.split('\n').slice(4).join('\n'),
    `Replaced by: ${implementedPath}`,
  ].join('\n');
  const proposedContent = [
    '# Agent Note: New cache policy', '', 'Status: proposed', '',
    '## Problem', 'The current cache policy needs a new invalidation model.',
    '## Proposal', 'Adopt explicit per-workspace invalidation.',
    '## Alternatives considered', 'A global cache is simpler but crosses workspace boundaries.',
    '## Acceptance criteria', 'Workspaces remain isolated.', '## Risks', 'Cache invalidation must be tested.',
    `Replaces: ${archivedPath}`,
  ].join('\n');
  h.files.delete(path.resolve('/workspace', notePath));
  h.files.set(path.resolve('/workspace', archivedPath), archivedContent);
  h.files.set(path.resolve('/workspace', proposedPath), proposedContent);

  const confirmed = await h.runPreflight({ mode: 'confirm', notePath: proposedPath, supersedes: [notePath] });
  assert.equal(confirmed.ok, true);
  h.dispose();
});

test('preflight confirmation cannot cross workspaces', async () => {
  const h = harness();
  await h.beginTurn();
  await h.runPreflight({ mode: 'inspect', topic: 'new capability', keywords: ['unmatched'] });
  h.setWorkspace('/other-workspace');
  const result = await h.runPreflight({ mode: 'confirm', notePath: '.agents/notes/proposed/feature/2026-12-01-new-capability.md' });
  assert.match(result.error, /工作区已切换/);
  h.dispose();
});

test('a rejected note cannot be confirmed for implementation', async () => {
  const h = harness();
  await h.beginTurn();
  await h.runPreflight({ mode: 'inspect', topic: 'new capability', keywords: ['unmatched'] });
  const result = await h.runPreflight({ mode: 'confirm', notePath: '.agents/notes/rejected/feature/2026-12-01-new-capability.md' });
  assert.match(result.error, /proposed,implemented/);
  h.dispose();
});

const archivedPath = '.agents/notes/archived/architecture/2026-11-01-old-cache.md';
const archivedContent = [
  '# Agent Note: Old cache', '', 'Status: implemented', 'Archived: 2026-11-01', '',
  '## Problem', 'Old cache policy.', '## Decision', 'Superseded.', '## Alternatives considered', 'None.',
  '## Consequences', 'Archived.', `Replaced by: .agents/notes/implemented/architecture/2026-12-01-cache-policy.md`,
].join('\n');

test('note_sync_obsidian mirrors notes into a configurable vault folder', async () => {
  const h = harness({ [notePath]: noteContent, [archivedPath]: archivedContent });
  const mirrored = path.resolve('/vault/workspace/implemented/architecture/2026-12-01-cache-policy.md');
  const mirroredArchive = path.resolve('/vault/workspace/archived/architecture/2026-11-01-old-cache.md');

  const dryRun = await h.runTool('note_sync_obsidian', { vaultPath: '/vault', dryRun: true });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.dryRun, true);
  assert.deepEqual(dryRun.written.sort(), [
    'workspace/archived/architecture/2026-11-01-old-cache.md',
    'workspace/implemented/architecture/2026-12-01-cache-policy.md',
  ]);
  assert.equal(h.files.has(mirrored), false);

  const synced = await h.runTool('note_sync_obsidian', { vaultPath: '/vault' });
  assert.equal(synced.vaultSource, 'tool');
  assert.equal(h.files.get(mirrored), noteContent);
  assert.equal(h.files.get(mirroredArchive), archivedContent);

  const again = await h.runTool('note_sync_obsidian', { vaultPath: '/vault' });
  assert.deepEqual(again.written, []);
  assert.equal(again.unchanged.length, 2);
  h.dispose();
});

test('vault sync honours a workspace config file and can prune stale copies', async () => {
  const stale = path.resolve('/vault2/Notes/Proj/implemented/architecture/2026-10-01-stale.md');
  const h = harness({
    [notePath]: noteContent,
    '.agents/obsidian.json': JSON.stringify({ vaultPath: '/vault2', projectFolder: 'Notes/Proj' }),
  });
  h.files.set(stale, '# Agent Note: Stale\n');

  const result = await h.runTool('note_sync_obsidian', {});
  assert.equal(result.vaultSource, 'workspace');
  assert.equal(result.projectFolder, 'Notes/Proj');
  assert.deepEqual(result.written, ['Notes/Proj/implemented/architecture/2026-12-01-cache-policy.md']);

  const dryPrune = await h.runTool('note_sync_obsidian', { prune: true, dryRun: true });
  assert.deepEqual(dryPrune.pruned, ['Notes/Proj/implemented/architecture/2026-10-01-stale.md']);
  assert.equal(h.files.has(stale), true);

  const pruned = await h.runTool('note_sync_obsidian', { prune: true });
  assert.deepEqual(pruned.pruned, ['Notes/Proj/implemented/architecture/2026-10-01-stale.md']);
  assert.equal(h.files.has(stale), false);
  h.dispose();
});

test('vault sync skips notes that do not match the note contract', async () => {
  const brokenPath = '.agents/notes/proposed/architecture/2026-12-01-broken.md';
  const h = harness({
    [notePath]: noteContent,
    [brokenPath]: '# Agent Note: Broken\n\nStatus: proposed\n\n## Problem\nOnly a problem section.',
  });
  const result = await h.runTool('note_sync_obsidian', { vaultPath: '/vault' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.written, ['workspace/implemented/architecture/2026-12-01-cache-policy.md']);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].path, brokenPath);
  h.dispose();
});

test('vault sync explains how to configure a vault when none is available', async () => {
  const h = harness({ [notePath]: noteContent });
  const result = await h.runTool('note_sync_obsidian', {});
  assert.equal(result.ok, false);
  assert.match(result.error, /vaultPath/);
  h.dispose();
});

test('auto sync mirrors notes after a note write unless it is disabled', async () => {
  const mirrored = path.resolve('/vault/workspace/implemented/architecture/2026-12-01-cache-policy.md');
  const syncConfig = { '.agents/obsidian.json': JSON.stringify({ vaultPath: '/vault' }) };
  const mirroring = harness({ [notePath]: noteContent, ...syncConfig });
  mirroring.result('workspace_write', { path: '/workspace/.agents/notes/implemented/architecture/2026-12-01-cache-policy.md' }, { isError: false, value: {} });
  for (let attempt = 0; attempt < 100 && !mirroring.files.has(mirrored); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(mirroring.files.get(mirrored), noteContent);
  mirroring.dispose();

  const disabled = harness({ [notePath]: noteContent, ...syncConfig }, { autoSync: false });
  disabled.result('workspace_write', { path: '/workspace/.agents/notes/implemented/architecture/2026-12-01-cache-policy.md' }, { isError: false, value: {} });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(disabled.files.has(mirrored), false);
  disabled.dispose();
});

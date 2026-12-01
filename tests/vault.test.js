import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  SYNC_LIFECYCLES,
  chooseVaultPath,
  defaultProjectFolder,
  normalizeVaultPath,
  noteLocation,
  obsidianRegistryPaths,
  parseObsidianRegistry,
  parseVaultConfig,
  sanitizeRelativeFolder,
  vaultRelativeTarget,
} from '../src/vault.js';

const notePath = '.agents/notes/proposed/feature/2026-12-01-obsidian-vault-sync.md';

test('sanitizeRelativeFolder keeps plain nested folders and rejects escapes', () => {
  assert.equal(sanitizeRelativeFolder('Notes/Proj'), 'Notes/Proj');
  assert.equal(sanitizeRelativeFolder('./Notes/'), 'Notes');
  assert.equal(sanitizeRelativeFolder(''), '');
  assert.equal(sanitizeRelativeFolder('../outside'), '');
  assert.equal(sanitizeRelativeFolder('Notes/../outside'), '');
  assert.equal(sanitizeRelativeFolder('/absolute'), '');
  assert.equal(sanitizeRelativeFolder('C:/drive'), '');
  assert.equal(sanitizeRelativeFolder('.hidden'), '');
});

test('defaultProjectFolder is the workspace folder name', () => {
  assert.equal(defaultProjectFolder('/Volumes/project/github/dsh-obsidian-note'), 'dsh-obsidian-note');
  assert.equal(defaultProjectFolder('/Volumes/project/github/dsh-obsidian-note/'), 'dsh-obsidian-note');
  assert.equal(defaultProjectFolder('/'), '');
});

test('normalizeVaultPath expands ~, requires an absolute path and rejects traversal', () => {
  assert.equal(normalizeVaultPath('~/Obsidian', '/Users/me'), path.join('/Users/me', 'Obsidian'));
  assert.equal(normalizeVaultPath('/Volumes/project/Obsidian', '/Users/me'), '/Volumes/project/Obsidian');
  assert.equal(normalizeVaultPath('relative/vault', '/Users/me'), '');
  assert.equal(normalizeVaultPath('/Volumes/project/../etc', '/Users/me'), '');
  assert.equal(normalizeVaultPath('', '/Users/me'), '');
});

test('parseVaultConfig reads only supported keys', () => {
  assert.deepEqual(
    parseVaultConfig('{"vaultPath":"/vault","projectFolder":"Proj","subdir":"notes","autoSync":false,"extra":1}'),
    { vaultPath: '/vault', projectFolder: 'Proj', subdir: 'notes', autoSync: false },
  );
  assert.deepEqual(parseVaultConfig('not json'), {});
  assert.deepEqual(parseVaultConfig('[]'), {});
  assert.deepEqual(parseVaultConfig('{"vaultPath":"   "}'), {});
});

test('parseObsidianRegistry prefers the open vault, then the most recent one', () => {
  const registry = JSON.stringify({
    vaults: {
      a: { path: '/vaults/old', ts: 100 },
      b: { path: '/vaults/open', ts: 50, open: true },
      c: { path: '/vaults/recent', ts: 900 },
      d: { ts: 1000 },
    },
  });
  assert.deepEqual(parseObsidianRegistry(registry), ['/vaults/open', '/vaults/recent', '/vaults/old']);
  assert.deepEqual(parseObsidianRegistry('{'), []);
  assert.deepEqual(parseObsidianRegistry('{"vaults":[]}'), []);
});

test('obsidianRegistryPaths follows each platform convention', () => {
  assert.deepEqual(obsidianRegistryPaths({ platform: 'darwin', env: {}, home: '/Users/me' }), [
    path.join('/Users/me', 'Library', 'Application Support', 'obsidian', 'obsidian.json'),
  ]);
  assert.deepEqual(obsidianRegistryPaths({ platform: 'win32', env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, home: 'C:\\Users\\me' }), [
    path.join('C:\\Users\\me\\AppData\\Roaming', 'obsidian', 'obsidian.json'),
  ]);
  assert.deepEqual(obsidianRegistryPaths({ platform: 'linux', env: { XDG_CONFIG_HOME: '/home/me/.config' }, home: '/home/me' }), [
    path.join('/home/me/.config', 'obsidian', 'obsidian.json'),
  ]);
  assert.deepEqual(obsidianRegistryPaths({ platform: 'linux', env: {}, home: '/home/me' }), [
    path.join('/home/me', '.config', 'obsidian', 'obsidian.json'),
  ]);
});

test('noteLocation only understands the canonical note layout', () => {
  assert.deepEqual(noteLocation(notePath), { lifecycle: 'proposed', category: 'feature', file: '2026-12-01-obsidian-vault-sync.md' });
  assert.deepEqual(noteLocation('./.agents\\notes\\archived\\testing\\2026-12-01-x.md'), { lifecycle: 'archived', category: 'testing', file: '2026-12-01-x.md' });
  assert.equal(noteLocation('.agents/notes/proposed/feature.md'), undefined);
  assert.equal(noteLocation('src/index.js'), undefined);
  assert.deepEqual([...SYNC_LIFECYCLES], ['proposed', 'implemented', 'rejected', 'archived']);
});

test('vaultRelativeTarget mirrors the note layout under the project folder', () => {
  assert.equal(
    vaultRelativeTarget({ projectFolder: 'Proj', notePath }),
    'Proj/proposed/feature/2026-12-01-obsidian-vault-sync.md',
  );
  assert.equal(
    vaultRelativeTarget({ projectFolder: 'Proj', subdir: 'Notes/DeepSeek', notePath }),
    'Proj/Notes/DeepSeek/proposed/feature/2026-12-01-obsidian-vault-sync.md',
  );
  assert.equal(vaultRelativeTarget({ projectFolder: '../escape', notePath }), '');
  assert.equal(vaultRelativeTarget({ projectFolder: 'Proj', notePath: 'src/index.js' }), '');
});

test('chooseVaultPath prefers tool, then env, config, workspace and detection', () => {
  const home = '/Users/me';
  const base = { envValue: '/env/vault', configValue: '/config/vault', workspaceValue: '/workspace/vault', detected: '/detected/vault', home };
  assert.deepEqual(chooseVaultPath({ ...base, toolArg: '/tool/vault' }), { vaultPath: '/tool/vault', source: 'tool' });
  assert.deepEqual(chooseVaultPath(base), { vaultPath: '/env/vault', source: 'env' });
  assert.deepEqual(chooseVaultPath({ ...base, envValue: '' }), { vaultPath: '/config/vault', source: 'config' });
  assert.deepEqual(chooseVaultPath({ ...base, envValue: '', configValue: undefined }), { vaultPath: '/workspace/vault', source: 'workspace' });
  assert.deepEqual(chooseVaultPath({ home, detected: '~/Obsidian' }), { vaultPath: path.join(home, 'Obsidian'), source: 'detected' });
  assert.deepEqual(chooseVaultPath({ home, toolArg: 'relative' }), { vaultPath: '', source: '' });
});

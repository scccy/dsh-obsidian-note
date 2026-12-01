import path from 'node:path';

export const VAULT_CONFIG_FILE = '.agents/obsidian.json';
export const SYNC_LIFECYCLES = ['proposed', 'implemented', 'rejected', 'archived'];

/** A vault-relative folder must stay a plain, non-hidden relative path. */
export function sanitizeRelativeFolder(value) {
  const raw = String(value ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!raw) return '';
  const parts = raw.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return '';
  if (parts.some((part) => part.startsWith('.'))) return '';
  if (/^[A-Za-z]:/.test(raw)) return '';
  return parts.join('/');
}

export function defaultProjectFolder(workspace) {
  const trimmed = String(workspace ?? '').replace(/[\\/]+$/, '');
  return sanitizeRelativeFolder(path.basename(trimmed));
}

export function expandHome(value, home) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^~(?=$|[\\/])/.test(raw) && home) return path.join(String(home), raw.slice(1).replace(/^[\\/]+/, ''));
  return raw;
}

export function normalizeVaultPath(value, home) {
  const expanded = expandHome(value, home);
  if (!expanded) return '';
  const parts = expanded.replaceAll('\\', '/').split('/');
  if (parts.some((part) => part === '..')) return '';
  if (!path.isAbsolute(expanded)) return '';
  return path.normalize(expanded);
}

/** Workspace config file: JSON with optional vaultPath / projectFolder / subdir / autoSync. */
export function parseVaultConfig(text) {
  if (typeof text !== 'string' || !text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const result = {};
  for (const key of ['vaultPath', 'projectFolder', 'subdir']) {
    if (typeof parsed[key] === 'string' && parsed[key].trim()) result[key] = parsed[key].trim();
  }
  if (typeof parsed.autoSync === 'boolean') result.autoSync = parsed.autoSync;
  return result;
}

/** Obsidian's own vault registry; open vaults first, then most recently used. */
export function parseObsidianRegistry(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const vaults = parsed?.vaults;
  if (!vaults || typeof vaults !== 'object' || Array.isArray(vaults)) return [];
  return Object.values(vaults)
    .filter((entry) => entry && typeof entry === 'object' && typeof entry.path === 'string' && entry.path.trim())
    .sort((left, right) => Number(Boolean(right.open)) - Number(Boolean(left.open)) || Number(right.ts ?? 0) - Number(left.ts ?? 0))
    .map((entry) => entry.path.trim());
}

export function obsidianRegistryPaths({ platform = process.platform, env = process.env, home } = {}) {
  const homeDir = home ?? env.HOME ?? env.USERPROFILE ?? '';
  const paths = [];
  if (platform === 'darwin') {
    if (homeDir) paths.push(path.join(homeDir, 'Library', 'Application Support', 'obsidian', 'obsidian.json'));
  } else if (platform === 'win32') {
    if (env.APPDATA) paths.push(path.join(env.APPDATA, 'obsidian', 'obsidian.json'));
  } else if (env.XDG_CONFIG_HOME) {
    paths.push(path.join(env.XDG_CONFIG_HOME, 'obsidian', 'obsidian.json'));
  } else if (homeDir) {
    paths.push(path.join(homeDir, '.config', 'obsidian', 'obsidian.json'));
  }
  return paths;
}

export function noteLocation(notePath) {
  const normalized = String(notePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  const parts = normalized.split('/');
  if (parts.length !== 5) return undefined;
  if (parts[0] !== '.agents' || parts[1] !== 'notes') return undefined;
  if (!SYNC_LIFECYCLES.includes(parts[2])) return undefined;
  return { lifecycle: parts[2], category: parts[3], file: parts[4] };
}

export function vaultRelativeTarget({ projectFolder, subdir, notePath }) {
  const location = noteLocation(notePath);
  if (!location) return '';
  const folder = sanitizeRelativeFolder(projectFolder);
  if (!folder) return '';
  const nested = sanitizeRelativeFolder(subdir);
  return [folder, nested, location.lifecycle, location.category, location.file].filter(Boolean).join('/');
}

/**
 * Vault path resolution: explicit tool argument > environment > plugin config >
 * workspace config file > Obsidian's own registry (machine-specific fallback).
 */
export function chooseVaultPath({ toolArg, envValue, configValue, workspaceValue, detected, home } = {}) {
  const candidates = [
    ['tool', toolArg],
    ['env', envValue],
    ['config', configValue],
    ['workspace', workspaceValue],
    ['detected', detected],
  ];
  for (const [source, value] of candidates) {
    const vaultPath = normalizeVaultPath(value, home);
    if (vaultPath) return { vaultPath, source };
  }
  return { vaultPath: '', source: '' };
}

export function configLoadFailedHint() {
  return '未找到 Obsidian vault：请设置插件 config 的 vaultPath、环境变量 OBSIDIAN_VAULT_PATH，或在工作区 .agents/obsidian.json 写入 {"vaultPath": "/path/to/vault"}。';
}

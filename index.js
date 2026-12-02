import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractPathValues,
  extractStrings,
  isCommitCommand,
  isNotesPath,
  isReadLikeTool,
  isSuccessfulVerifyResult,
  isVerifyNotesCommand,
  isWriteLikeTool,
  validateNoteContent,
  validateSyncNote,
  validateSyncNotePath,
} from './src/policy.js';
import {
  VAULT_CONFIG_FILE,
  chooseVaultPath,
  configLoadFailedHint,
  defaultProjectFolder,
  normalizeVaultPath,
  obsidianRegistryPaths,
  parseObsidianRegistry,
  parseVaultConfig,
  sanitizeRelativeFolder,
  vaultRelativeTarget,
} from './src/vault.js';

export const inject = ['skills', 'tools', 'systemPrompt', 'workingDirectory', 'fs'];

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url));
const SKILL_CONTENT = readFileSync(path.join(PLUGIN_ROOT, 'skills/write-notes-like-deepseek/SKILL.md'), 'utf8');
const PREFLIGHT_TOOL = 'note_workflow_preflight';
const NOTE_CLASSES = new Set(['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing']);
const NOTE_LIFECYCLES = new Set(['proposed', 'implemented']);

function isWorkspaceNotePath(cwd, value) {
  if (!isNotesPath(value) || !cwd) return false;
  const portable = String(value).replaceAll('\\', path.sep);
  const candidate = path.resolve(cwd, portable);
  const root = path.resolve(cwd, '.agents', 'notes');
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function isCanonicalWorkspaceNotePath(fs, cwd, value, signal) {
  if (!isWorkspaceNotePath(cwd, value)) return false;
  const workspaceRoot = await fs.resolve(cwd, { signal });
  const notesRoot = await fs.resolve('.agents/notes', { cwd, signal });
  const target = await fs.resolve(path.resolve(cwd, String(value).replaceAll('\\', path.sep)), { signal });
  return fs.contains(workspaceRoot, notesRoot) && fs.contains(notesRoot, target);
}

function notePathAfterImplementation(notePath) {
  const parts = String(notePath ?? '').split('/');
  if (parts[2] === 'proposed') parts[2] = 'implemented';
  return parts.join('/');
}

function sameWorkspace(left, right) {
  return Boolean(left && right) && path.resolve(left) === path.resolve(right);
}

function ownerPathAfterReopening(notePath) {
  const parts = String(notePath ?? '').split('/');
  if (parts[2] === 'rejected') parts[2] = 'proposed';
  return parts.join('/');
}

function archivePath(notePath) {
  const parts = String(notePath ?? '').split('/');
  parts[2] = 'archived';
  return parts.join('/');
}

function referencedNotes(content, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...String(content).matchAll(new RegExp(`^${escaped}:\\s+(.+?)\\s*$`, 'gm'))].map((match) => match[1]);
}

function archiveBody(content) {
  return String(content)
    .replace(/^# Agent Note[:：][^\n]*\n\nStatus: implemented\nArchived: \d{4}-\d{2}-\d{2}\n\n/, '')
    .split('\n')
    .filter((line) => !/^Replaced by:\s+/.test(line))
    .join('\n')
    .trimEnd();
}

function activeNoteBody(content) {
  return String(content).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').slice(4).join('\n').trimEnd();
}

function stateFor(states, agent) {
  if (!agent?.id) return undefined;
  let state = states.get(agent.id);
  if (!state) {
    state = { turn: -1, inspected: false, ready: false, nontrivial: false, verified: false, workspace: undefined, matchingNotes: [] };
    states.set(agent.id, state);
  }
  return state;
}

function scoreNote(content, terms) {
  const haystack = content.toLocaleLowerCase();
  return terms.reduce((score, term) => {
    const normalized = String(term).trim().toLocaleLowerCase();
    if (normalized.length < 2) return score;
    return score + (haystack.includes(normalized) ? Math.min(4, Math.floor(haystack.split(normalized).length / 2)) : 0);
  }, 0);
}

async function listNotes(fs, cwd, signal, { includeArchived = false, limit = 300 } = {}) {
  const workspaceRoot = await fs.resolve(cwd, { signal });
  const root = await fs.resolve('.agents/notes', { cwd, signal });
  if (!fs.contains(workspaceRoot, root)) return [];
  const info = await fs.stat(root, signal);
  if (!info || info.type !== 'directory') return [];

  const records = [];
  const visit = async (directory, relative, depth) => {
    if (depth > 4 || records.length >= limit) return;
    for (const entry of await fs.listDir(directory, signal)) {
      if (entry.name.startsWith('.')) continue;
      const childPath = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.type === 'directory') {
        if (entry.name === 'archived' && !includeArchived) continue;
        await visit(entry.target, childPath, depth + 1);
      } else if (entry.type === 'file' && entry.name.endsWith('.md')) {
        try {
          const content = await fs.readText(entry.target, signal);
          records.push({ path: `.agents/notes/${childPath}`, content });
        } catch {
          // A concurrent delete or a non-text note should not abort discovery.
        }
      }
    }
  };
  await visit(root, '', 0);
  return records;
}

function listActiveNotes(fs, cwd, signal) {
  return listNotes(fs, cwd, signal, { includeArchived: false });
}

function homeDirectory() {
  return process.env.HOME ?? process.env.USERPROFILE ?? '';
}

async function readWorkspaceSyncConfig(ctx, cwd, signal) {
  try {
    const target = await ctx.fs.resolve(path.resolve(cwd, VAULT_CONFIG_FILE), { signal });
    const info = await ctx.fs.stat(target, signal);
    if (!info || info.type !== 'file') return {};
    return parseVaultConfig(await ctx.fs.readText(target, signal));
  } catch {
    return {};
  }
}

/** Obsidian's registry is only the last-resort fallback; it is machine-specific. */
async function detectObsidianVault(ctx, signal) {
  for (const registryPath of obsidianRegistryPaths({ home: homeDirectory() })) {
    try {
      const target = await ctx.fs.resolve(registryPath, { signal });
      const info = await ctx.fs.stat(target, signal);
      if (!info || info.type !== 'file') continue;
      const [first] = parseObsidianRegistry(await ctx.fs.readText(target, signal));
      const normalized = normalizeVaultPath(first, homeDirectory());
      if (normalized) return normalized;
    } catch {
      // Missing or unreadable registry on this machine; keep looking.
    }
  }
  return '';
}

async function ensureVaultDirectory(ctx, absolutePath, cwd, signal) {
  const exists = async () => {
    try {
      const info = await ctx.fs.stat(await ctx.fs.resolve(absolutePath, { signal }), signal);
      return info?.type === 'directory';
    } catch {
      return false;
    }
  };
  if (await exists()) return true;
  const subprocess = typeof ctx.get === 'function' ? ctx.get('subprocess') : undefined;
  if (!subprocess?.spawn) return false;
  try {
    const environment = await subprocess.terminalEnvironment(signal);
    let argv;
    if (environment?.platform === 'windows') {
      argv = ['cmd', '/c', 'mkdir', absolutePath];
    } else {
      const executable = await subprocess.resolveExecutable('mkdir', undefined, signal);
      argv = [executable || 'mkdir', '-p', absolutePath];
    }
    const handle = subprocess.spawn({
      argv,
      cwd,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 65536 }, stderr: { maxBytes: 65536 } },
      graceMs: 10000,
      signal,
    });
    const outcome = await handle.done;
    if (outcome?.exitCode !== 0) return false;
  } catch {
    return false;
  }
  return exists();
}

function vaultWritePolicy(cwd, vaultPath) {
  return { mode: 'workspace-write', workspaceRoot: cwd, additionalWritableRoots: [vaultPath] };
}

async function writeVaultFile(ctx, absolutePath, content, cwd, vaultPath, signal) {
  const target = await ctx.fs.resolve(absolutePath, { signal });
  try {
    return await ctx.fs.writeText(target, content, undefined, signal);
  } catch {
    // The vault lives outside the workspace, so retry with an explicit extra writable root.
    return ctx.fs.writeText(target, content, undefined, signal, vaultWritePolicy(cwd, vaultPath));
  }
}

async function collectVaultMarkdown(ctx, directory, prefix, signal, depth = 0) {
  if (depth > 6) return [];
  let entries;
  try {
    entries = await ctx.fs.listDir(directory, signal);
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.type === 'directory') {
      found.push(...await collectVaultMarkdown(ctx, entry.target, relative, signal, depth + 1));
    } else if (entry.type === 'file' && entry.name.endsWith('.md')) {
      found.push({ relative, target: entry.target });
    }
  }
  return found;
}

async function syncNotesToVault(ctx, config, { cwd, signal, options = {} }) {
  const workspaceConfig = await readWorkspaceSyncConfig(ctx, cwd, signal);
  const detected = await detectObsidianVault(ctx, signal);
  const chosen = chooseVaultPath({
    toolArg: options.vaultPath,
    envValue: process.env.OBSIDIAN_VAULT_PATH,
    configValue: config?.vaultPath,
    workspaceValue: workspaceConfig.vaultPath,
    detected,
    home: homeDirectory(),
  });
  if (!chosen.vaultPath) return { ok: false, error: configLoadFailedHint() };

  const requestedFolder = sanitizeRelativeFolder(options.projectFolder ?? config?.projectFolder ?? workspaceConfig.projectFolder ?? '');
  const projectFolder = requestedFolder || defaultProjectFolder(cwd);
  if (!projectFolder) return { ok: false, error: `无法从工作区推导 vault 项目文件夹（${cwd}）；请显式传入 projectFolder。` };
  const subdir = sanitizeRelativeFolder(config?.subdir ?? workspaceConfig.subdir ?? '');

  const notes = await listNotes(ctx.fs, cwd, signal, { includeArchived: true });
  const byPath = new Map(notes.map((note) => [note.path, note.content]));
  const requested = Array.isArray(options.notePaths) && options.notePaths.length > 0
    ? [...new Set(options.notePaths.map((value) => String(value).replaceAll('\\', '/').replace(/^\.\//, '')))]
    : [...byPath.keys()];

  const report = {
    ok: true,
    vaultPath: chosen.vaultPath,
    vaultSource: chosen.source,
    projectFolder,
    subdir,
    dryRun: Boolean(options.dryRun),
    written: [],
    unchanged: [],
    pruned: [],
    skipped: [],
  };
  const desired = new Set();

  for (const notePath of requested) {
    const content = byPath.get(notePath);
    if (content === undefined) {
      report.skipped.push({ path: notePath, reason: '工作区中不存在该笔记' });
      continue;
    }
    const validationError = validateSyncNote(notePath, content);
    if (validationError) {
      report.skipped.push({ path: notePath, reason: validationError });
      continue;
    }
    const relative = vaultRelativeTarget({ projectFolder, subdir, notePath });
    if (!relative) {
      report.skipped.push({ path: notePath, reason: '无法映射到 vault 路径' });
      continue;
    }
    desired.add(relative);
    const absolute = path.resolve(chosen.vaultPath, relative);
    let existing;
    try {
      const target = await ctx.fs.resolve(absolute, { signal });
      const info = await ctx.fs.stat(target, signal);
      if (info?.type === 'file') existing = await ctx.fs.readText(target, signal);
    } catch {
      existing = undefined;
    }
    if (existing === content) {
      report.unchanged.push(relative);
      continue;
    }
    if (report.dryRun) {
      report.written.push(relative);
      continue;
    }
    if (!await ensureVaultDirectory(ctx, path.dirname(absolute), cwd, signal)) {
      report.skipped.push({ path: notePath, reason: `无法创建 vault 目录：${path.dirname(absolute)}` });
      continue;
    }
    try {
      await writeVaultFile(ctx, absolute, content, cwd, chosen.vaultPath, signal);
      report.written.push(relative);
    } catch (error) {
      report.skipped.push({ path: notePath, reason: `写入 vault 失败：${error?.message ?? error}` });
    }
  }

  if (options.prune === true) {
    const scope = [projectFolder, subdir].filter(Boolean).join('/');
    let scopeTarget;
    try {
      scopeTarget = await ctx.fs.resolve(path.resolve(chosen.vaultPath, scope), { signal });
    } catch {
      scopeTarget = undefined;
    }
    const existing = scopeTarget ? await collectVaultMarkdown(ctx, scopeTarget, scope, signal) : [];
    for (const file of existing) {
      if (desired.has(file.relative)) continue;
      if (report.dryRun) {
        report.pruned.push(file.relative);
        continue;
      }
      try {
        await ctx.fs.deleteFile(file.target, undefined, signal, vaultWritePolicy(cwd, chosen.vaultPath));
        report.pruned.push(file.relative);
      } catch (error) {
        report.skipped.push({ path: file.relative, reason: `移除多余文件失败：${error?.message ?? error}` });
      }
    }
  }

  report.summary = `写入 ${report.written.length}、未变 ${report.unchanged.length}、移除 ${report.pruned.length}、跳过 ${report.skipped.length}`;
  if (report.skipped.length > 0 && report.written.length === 0) report.ok = false;
  return report;
}

const SYNC_TOOL = 'note_sync_obsidian';

function renderOutput(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

export function apply(ctx, config = {}) {
  const states = new Map();
  const disposers = [];
  const stateForAgent = (agent) => stateFor(states, agent);

  disposers.push(ctx.skills.register({
    name: 'write-notes-like-deepseek',
    description: 'Before non-trivial changes, search and update or propose decision notes; verify notes before commit.',
    whenToUse: 'Use for changes to behavior, architecture, cross-file contracts, workflow/toolchain, testing strategy, or persisted/network/config formats; skip purely mechanical edits.',
    content: SKILL_CONTENT,
    source: 'bundled',
    provider: '@local/note-first-workflow',
  }));

  disposers.push(ctx.systemPrompt.section({
    name: 'note-first-workflow',
    order: 850,
    text: [
      'Note-first workflow: for a user request that may modify files, classify the intended work using the current request and prior conversation before acting.',
      'For each user request that changes workspace files, the Agent must call note_workflow_preflight exactly once before the first workspace-file or shell write tool call. For mechanical-only edits (formatting, style-only, tagging, behavior-preserving patch), call mode="mechanical"; no decision note is needed, but this is still required to open the write gate. Do not ask the user to call this tool manually.',
      'Read-only investigation does not require preflight: simple, allowlisted read commands pass without it. Do not treat all shell tools as writes. Compound, redirected, scripted, or otherwise ambiguous shell commands remain gated unless a preflight has opened the write gate.',
      'For non-trivial edits, call note_workflow_preflight mode="inspect" first and search all active .agents/notes entries using topic keywords. Update an owning note; otherwise create a proposed note before product-code edits.',
      'Do not retry workspace-file or shell writes until the matching preflight has completed; do not repeat preflight for every model step of the same user request.',
      'After reading matches and writing/updating the note, call note_workflow_preflight mode="confirm" with the workspace-relative note path. If a genuinely new decision replaces a matched decision, create a proposed note, pass exact old paths in supersedes, archive them in the same change, and write matching Replaces/Replaced by workspace-relative paths; otherwise update the owning note. Implemented decisions preserve strongest rejected-alternative reasoning; promote proposed notes with code.',
      'After any note change, run npm run verify-notes and fix failures before commit. The DSH tool gate blocks recognized commit calls until that command succeeds after the latest note write.',
      'Do not classify each model step independently: one successful preflight applies to the current user turn. Semantic classification remains your responsibility; do not use line-count or path heuristics as a substitute.',
    ].join('\n'),
  }));

  disposers.push(ctx.tools.register({
    name: PREFLIGHT_TOOL,
    description: 'Inspect active decision notes, confirm a note-first preflight, or open the workspace-write gate for a mechanical task without a decision note.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['inspect', 'confirm', 'mechanical'], description: 'inspect searches active notes; confirm validates a note after it has been written; mechanical opens the workspace-write gate without requiring a decision note.' },
        topic: { type: 'string', description: 'Short subject of the intended work.' },
        keywords: { type: 'array', items: { type: 'string' }, description: 'Mechanism and module keywords for active-note search.' },
        notePath: { type: 'string', description: 'Workspace-relative proposed/implemented note path to confirm.' },
        supersedes: { type: 'array', items: { type: 'string' }, description: 'For a new proposed decision replacing inspected active notes, list their exact workspace-relative paths; each must be archived with a two-way Replaces/Replaced by relation.' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderOutput,
    },
    async execute(args, exec) {
      const state = stateForAgent(exec.agent);
      if (!state) return { ok: false, error: 'No owning Agent was supplied; preflight cannot be scoped safely.' };

      if (args.mode === 'mechanical') {
        state.inspected = true;
        state.ready = true;
        state.nontrivial = false;
        state.workspace = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
        state.matchingNotes = [];
        return { ok: true, status: 'mechanical-exempt', workspace: state.workspace, message: '按纯机械改动处理；本轮已放行。' };
      }

      if (args.mode === 'inspect') {
        const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
        const notes = await listActiveNotes(ctx.fs, cwd, exec.signal);
        const topicTerms = String(args.topic ?? '').split(/[\s,，/、]+/u).filter((term) => term.length > 1);
        const terms = [...(Array.isArray(args.keywords) ? args.keywords : []), ...topicTerms];
        const ranked = notes
          .map((note) => ({ ...note, score: scoreNote(`${note.path}\n${note.content}`, terms) }))
          .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
        state.inspected = true;
        state.ready = false;
        state.nontrivial = true;
        state.workspace = cwd;
        state.matchingNotes = ranked.filter((note) => note.score > 0).map(({ path: notePath, content }) => ({ path: notePath, content }));
        state.verified = false;
        return {
          ok: true,
          status: 'inspection-complete-note-required',
          workspace: cwd,
          searched: notes.length,
          matches: ranked.filter((note) => note.score > 0).slice(0, 12).map(({ path: notePath, content, score }) => ({ path: notePath, score, excerpt: content.slice(0, 2200) })),
          noteFiles: ranked.slice(0, 12).map(({ path: notePath }) => notePath),
          next: '读取匹配笔记；通常就地更新归属笔记。若新决策明确取代旧决策，需同批归档并双向记录 Replaces/Replaced by，然后在 confirm 的 supersedes 中指定原笔记路径。无命中时创建 proposed。',
        };
      }

      if (args.mode === 'confirm') {
        if (!state.inspected || !state.nontrivial) return { ok: false, error: '必须先完成 mode=inspect。' };
        const notePath = String(args.notePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
        const parts = notePath.split('/');
        if (parts.length !== 5 || parts[0] !== '.agents' || parts[1] !== 'notes' || !NOTE_LIFECYCLES.has(parts[2]) || !NOTE_CLASSES.has(parts[3])) {
          return { ok: false, error: 'notePath 必须是工作区相对的 .agents/notes/{proposed,implemented}/{六类之一}/YYYY-MM-DD-topic.md 路径。' };
        }
        const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
        if (!sameWorkspace(cwd, state.workspace)) return { ok: false, error: '工作区已切换；请在当前工作区重新 inspect 并准备笔记。' };
        const matches = state.matchingNotes ?? [];
        const supersedes = [...new Set((Array.isArray(args.supersedes) ? args.supersedes : []).map((value) => String(value).replaceAll('\\', '/').replace(/^\.\//, '')))];
        let replacementRecords = [];
        if (matches.length === 0 && (parts[2] !== 'proposed' || supersedes.length > 0)) {
          return { ok: false, error: '未命中已有归属笔记时，只能确认新 proposed/ 笔记，且 supersedes 必须为空。' };
        }
        if (matches.length > 0) {
          const ownerPaths = matches.map(({ path: matchedPath }) => ownerPathAfterReopening(matchedPath));
          if (ownerPaths.includes(notePath)) {
            if (supersedes.length > 0) return { ok: false, error: '更新归属笔记时不得同时声明 supersedes。' };
          } else {
            if (parts[2] !== 'proposed' || supersedes.length === 0) return { ok: false, error: '已命中同主题笔记；更新对应归属，或对明确被取代的决策新建 proposed 并提供 supersedes。' };
            replacementRecords = supersedes.map((note) => matches.find((match) => match.path === note)).filter(Boolean);
            if (replacementRecords.length !== supersedes.length) return { ok: false, error: 'supersedes 只能列出本次 inspect 命中的活跃笔记原路径。' };
          }
        }
        const absolute = path.resolve(cwd, notePath);
        const rel = path.relative(cwd, absolute);
        if (rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, error: '笔记路径不能逃逸当前工作区。' };
        const target = await ctx.fs.resolve(absolute, { signal: exec.signal });
        const workspaceRoot = await ctx.fs.resolve(cwd, { signal: exec.signal });
        const notesRoot = await ctx.fs.resolve('.agents/notes', { cwd, signal: exec.signal });
        if (!ctx.fs.contains(workspaceRoot, target) || !ctx.fs.contains(notesRoot, target)) return { ok: false, error: '笔记目标经 canonical 解析后逃逸工作区或 notes 目录。' };
        const info = await ctx.fs.stat(target, exec.signal);
        if (!info || info.type !== 'file') return { ok: false, error: `笔记不存在：${notePath}` };
        const content = await ctx.fs.readText(target, exec.signal);
        if (replacementRecords.length > 0) {
          const expectedReplacement = notePathAfterImplementation(notePath);
          const expectedArchives = replacementRecords.map(({ path: matchedPath }) => archivePath(matchedPath)).sort();
          const declaredArchives = referencedNotes(content, 'Replaces').sort();
          if (JSON.stringify(declaredArchives) !== JSON.stringify(expectedArchives)) {
            return { ok: false, error: `新提案必须逐一声明 Replaces: ${expectedArchives.join(', ')}。` };
          }
          for (const record of replacementRecords) {
            const archivedNotePath = archivePath(record.path);
            const archivedTarget = await ctx.fs.resolve(path.resolve(cwd, archivedNotePath), { signal: exec.signal });
            const archivedInfo = await ctx.fs.stat(archivedTarget, exec.signal);
            if (!archivedInfo || archivedInfo.type !== 'file' || !ctx.fs.contains(notesRoot, archivedTarget)) {
              return { ok: false, error: `被替代笔记必须在同批归档：${archivedNotePath}` };
            }
            const archivedContent = await ctx.fs.readText(archivedTarget, exec.signal);
            const archivedLines = archivedContent.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
            if (archivedLines[2] !== 'Status: implemented' || !/^Archived: \d{4}-\d{2}-\d{2}$/.test(archivedLines[3] ?? '') || archivedLines[4] !== '') {
              return { ok: false, error: `归档笔记头部不符合规范：${archivedNotePath}` };
            }
            if (!referencedNotes(archivedContent, 'Replaced by').includes(expectedReplacement)) {
              return { ok: false, error: `归档笔记必须声明 Replaced by: ${expectedReplacement}` };
            }
            if (archiveBody(archivedContent).trimEnd() !== activeNoteBody(record.content)) {
              return { ok: false, error: `归档笔记正文与 inspect 时的原决策不一致：${archivedNotePath}` };
            }
          }
        }
        const priorOwner = (state.matchingNotes ?? []).find(({ path: matchedPath }) => ownerPathAfterReopening(matchedPath) === notePath);
        if (priorOwner && priorOwner.content === content) return { ok: false, error: '已归属笔记尚未更新；请先结合本轮决策更新该笔记，再确认。' };
        const validationError = validateNoteContent(notePath, content);
        if (validationError) return { ok: false, error: validationError };
        state.ready = true;
        state.notePath = notePath;
        state.verified = false;
        return { ok: true, status: 'preflight-confirmed', notePath, message: '笔记存在且结构符合当前状态；本轮代码写入已放行。' };
      }

      return { ok: false, error: '未知 mode。' };
    },
  }));

  disposers.push(ctx.tools.register({
    name: SYNC_TOOL,
    description: 'Mirror workspace decision notes (.agents/notes) into an Obsidian vault project folder. One-way: the workspace stays the source of truth, the vault is a copy.',
    parameters: {
      type: 'object',
      properties: {
        vaultPath: { type: 'string', description: 'Absolute vault path for this call. Overrides OBSIDIAN_VAULT_PATH, plugin config, .agents/obsidian.json, and Obsidian auto-detection.' },
        projectFolder: { type: 'string', description: 'Vault subfolder for this project; defaults to the workspace folder name.' },
        notePaths: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative notes to sync; defaults to every note under .agents/notes.' },
        dryRun: { type: 'boolean', description: 'Report the planned changes without writing to the vault.' },
        prune: { type: 'boolean', description: 'Also remove .md files inside the project folder that no longer exist in the workspace notes.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderOutput,
    },
    async execute(args, exec) {
      if (!exec.agent?.id) return { ok: false, error: '缺少所属 Agent，无法确定工作区。' };
      const notePaths = Array.isArray(args.notePaths) ? args.notePaths.map((value) => String(value)) : [];
      for (const notePath of notePaths) {
        const normalized = notePath.replaceAll('\\', '/').replace(/^\.\//, '');
        if (!validateSyncNotePath(normalized)) return { ok: false, error: `notePaths 只接受 .agents/notes/{proposed,implemented,rejected,archived}/{六类之一}/YYYY-MM-DD-topic.md：${notePath}` };
      }
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
      return syncNotesToVault(ctx, config, {
        cwd,
        signal: exec.signal,
        options: {
          vaultPath: args.vaultPath,
          projectFolder: args.projectFolder,
          notePaths,
          dryRun: args.dryRun === true,
          prune: args.prune === true,
        },
      });
    },
  }));

  disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
    const state = stateForAgent(payload.agent);
    if (state && state.turn !== payload.turn) {
      state.turn = payload.turn;
      state.inspected = false;
      state.ready = false;
      state.nontrivial = false;
      state.notePath = undefined;
      state.workspace = undefined;
      state.matchingNotes = [];
      state.verified = false;
    }
    return next();
  }));

  disposers.push(ctx.on('tools/pre-execute', async (execution, next) => {
    const isPreflight = execution.name === PREFLIGHT_TOOL;
    const isCommit = isCommitCommand(execution);
    const isVerify = isVerifyNotesCommand(execution);
    if (isPreflight) return next();

    const state = stateForAgent(execution.agent);
    if (isVerify) {
      if (state?.workspace) {
        const cwd = await ctx.workingDirectory.ensure(execution.agent, execution.signal);
        if (!sameWorkspace(cwd, state.workspace)) {
          state.verified = false;
          return { kind: 'deny', reason: '校验被拦截：当前工作区与 preflight 工作区不同；请在原工作区运行 verify-notes，或重新开始 preflight。' };
        }
      }
      return next();
    }
    if (!state) {
      if (isCommit || isWriteLikeTool(execution)) {
        return { kind: 'deny', reason: '无法确定调用所属 Agent，安全起见已拦截写入或提交。请在 DSH Agent 会话内完成 note_workflow_preflight。' };
      }
      return next();
    }
    if ((isCommit || isWriteLikeTool(execution)) && state.workspace) {
      const cwd = await ctx.workingDirectory.ensure(execution.agent, execution.signal);
      if (!sameWorkspace(cwd, state.workspace)) {
        return { kind: 'deny', reason: '写入或提交被拦截：当前工作区与 preflight 工作区不同；请在当前工作区重新 inspect。' };
      }
    }
    if (isCommit) {
      if (state.nontrivial && state.notePath) {
        const finalNotePath = notePathAfterImplementation(state.notePath);
        try {
          if (!await isCanonicalWorkspaceNotePath(ctx.fs, state.workspace, finalNotePath, execution.signal)) throw new Error('outside workspace');
          const target = await ctx.fs.resolve(path.resolve(state.workspace, finalNotePath), { signal: execution.signal });
          const info = await ctx.fs.stat(target, execution.signal);
          if (!info || info.type !== 'file') throw new Error('missing');
          const content = await ctx.fs.readText(target, execution.signal);
          const validationError = validateNoteContent(finalNotePath, content);
          if (validationError) throw new Error(validationError);
        } catch {
          return { kind: 'deny', reason: '提交已被拦截：非平凡改动的笔记必须已转为有效的 implemented/ 状态，并与代码一同提交。' };
        }
      }
      if (!state.verified) {
        return { kind: 'deny', reason: '提交已被拦截：先在当前工作区成功运行 `npm run verify-notes`；若本轮有非平凡改动，还须先完成 note_workflow_preflight。' };
      }
    }
    if (isWriteLikeTool(execution) && !state.ready) {
      const name = String(execution.name ?? '').toLowerCase();
      const shellLike = /(?:shell|terminal|bash|command|subprocess|run_code|exec)/.test(name);
      const paths = extractPathValues(execution.arguments);
      const canonicalNotePaths = state.inspected && !shellLike && paths.length > 0
        ? await Promise.all(paths.map((value) => isCanonicalWorkspaceNotePath(ctx.fs, state.workspace, value, execution.signal)))
        : [];
      const noteOnlyWrite = canonicalNotePaths.length === paths.length && canonicalNotePaths.length > 0 && canonicalNotePaths.every(Boolean);
      if (!noteOnlyWrite && !isReadLikeTool(execution)) {
        return { kind: 'deny', reason: '代码/终端写入已被拦截：Agent 必须先调用 note_workflow_preflight。纯机械改动调用 mode="mechanical"（无需决策笔记；用户无需手动操作）；非平凡改动调用 mode="inspect"，完成笔记并 confirm 后再写代码。' };
      }
    }
    return next();
  }));

  disposers.push(ctx.on('tools/result', (execution, result) => {
    const state = stateForAgent(execution.agent);
    if (!state) return;
    const verificationSucceeded = isSuccessfulVerifyResult(result);
    if (isVerifyNotesCommand(execution)) state.verified = verificationSucceeded;
    const wroteNotes = isWriteLikeTool(execution) && extractStrings(execution.arguments).some(isNotesPath);
    if (!wroteNotes) return;
    state.verified = false;
    if (config?.autoSync === false) return;
    // Auto-sync is best effort: a failure must never break the note write itself.
    state.syncChain = (state.syncChain ?? Promise.resolve()).then(async () => {
      const cwd = await ctx.workingDirectory.ensure(execution.agent);
      const report = await syncNotesToVault(ctx, config, { cwd });
      state.lastSync = report.ok
        ? { ok: true, vaultPath: report.vaultPath, summary: report.summary }
        : { ok: false, error: report.error ?? report.summary };
    }).catch((error) => {
      state.lastSync = { ok: false, error: String(error?.message ?? error) };
    });
  }));

  disposers.push(ctx.on('agent/disposed', ({ agent }) => {
    if (agent?.id) states.delete(agent.id);
  }));

  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose(); } catch { /* continue teardown */ }
    }
    states.clear();
  };
}

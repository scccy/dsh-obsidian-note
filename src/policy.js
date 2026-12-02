const NOTE_ROOT = '.agents/notes/';
const NOTE_PATH = /^\.agents\/notes\/(proposed|implemented|rejected)\/(feature|bug-fix|simplification|architecture|process|testing)\/\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/;
const SYNC_NOTE_PATH = /^\.agents\/notes\/(proposed|implemented|rejected|archived)\/(feature|bug-fix|simplification|architecture|process|testing)\/\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/;

export function isNotesPath(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.replaceAll('\\', '/');
  const match = normalized.match(/(?:^|\/)\.agents\/notes(?:\/|$)/);
  if (!match) return false;
  return !normalized.split('/').some((part) => part === '..');
}

export function extractStrings(value, depth = 0) {
  if (depth > 4 || value == null) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((item) => extractStrings(item, depth + 1));
  if (typeof value === 'object') return Object.values(value).flatMap((item) => extractStrings(item, depth + 1));
  return [];
}

export function extractPathValues(value, key = '', depth = 0) {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => extractPathValues(item, key, depth + 1));
  if (typeof value !== 'object') {
    return /(?:path|file|target|source|destination|filename|uri)/i.test(key) && typeof value === 'string' ? [value] : [];
  }
  return Object.entries(value).flatMap(([childKey, child]) => extractPathValues(child, childKey, depth + 1));
}

function extractNamedStrings(value, names, depth = 0) {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => extractNamedStrings(item, names, depth + 1));
  if (typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    if (names.has(key.toLowerCase()) && typeof child === 'string') return [child];
    return extractNamedStrings(child, names, depth + 1);
  });
}

export function extractCommand(execution) {
  return extractNamedStrings(execution?.arguments, new Set(['command', 'cmd'])).join('\n');
}

export function isCommitCommand(execution) {
  const name = String(execution?.name ?? '').toLowerCase();
  if (/\b(git[-_ ]?commit|commit_changes|create_commit)\b/.test(name)) return true;
  const operations = extractNamedStrings(execution?.arguments, new Set(['action', 'operation', 'subcommand']));
  if (/^(?:git|vcs)$/.test(name) && operations.some((value) => /^commit$/i.test(value.trim()))) return true;
  const commands = extractNamedStrings(execution?.arguments, new Set(['command', 'cmd']));
  return commands.some((command) => command.split(/&&|\|\||[;|\n]/).some((segment) => {
    const tokens = segment.match(/"[^"\\]*(?:\\.[^"\\]*)*"|'[^']*'|\S+/g) ?? [];
    if (!/^git(?:\.exe)?$/i.test(tokens[0] ?? '')) return false;
    let index = 1;
    while (index < tokens.length) {
      const token = tokens[index];
      if (token === '-C' || token === '-c' || token === '--git-dir' || token === '--work-tree') {
        index += 2;
        continue;
      }
      if (/^--(?:git-dir|work-tree)=/.test(token)) { index += 1; continue; }
      return token.toLowerCase() === 'commit';
    }
    return false;
  }));
}

export function isVerifyNotesCommand(execution) {
  const name = String(execution?.name ?? '').toLowerCase();
  if (!/^(?:bash|terminal|shell|command|run_command|execute_command|powershell|pwsh)$/.test(name)) return false;
  return extractNamedStrings(execution?.arguments, new Set(['command', 'cmd']))
    .some((value) => /^\s*npm\s+run\s+verify-notes\s*$/.test(value));
}

export function isSuccessfulVerifyResult(result) {
  if (!result || result.isError !== false || !result.value || typeof result.value !== 'object' || Array.isArray(result.value)) return false;
  return result.value.exitCode === 0;
}

const SHELL_TOOL = /(?:^|[_-])(?:bash|terminal|shell|command|subprocess|run_code|exec)(?:$|[_-])/;
const READ_ONLY_COMMANDS = new Set([
  'pwd', 'ls', 'dir', 'tree', 'cat', 'head', 'tail', 'less', 'more',
  'grep', 'egrep', 'fgrep', 'rg', 'find', 'stat', 'file', 'wc', 'du', 'df',
  'uname', 'whoami', 'id',
]);
const SHELL_CONTROL_SYNTAX = /[\r\n;|&><`$]/;
const UNSAFE_FIND_OPERATORS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
const UNSAFE_SEARCH_OPTIONS = new Set(['--pre', '--pre-glob']);
const GIT_READ_ONLY_COMMANDS = new Set(['status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files', 'remote', 'tag', 'config', 'describe', 'rev-list', 'name-rev']);

function tokenizeSimpleCommand(command) {
  const source = String(command ?? '').trim();
  if (!source || SHELL_CONTROL_SYNTAX.test(source) || source.includes('\\')) return undefined;
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    while (/\s/.test(source[index] ?? '')) index += 1;
    if (index >= source.length) break;
    const quote = source[index] === '"' || source[index] === "'" ? source[index] : undefined;
    if (quote) {
      const end = source.indexOf(quote, index + 1);
      if (end < 0) return undefined;
      const token = source.slice(index + 1, end);
      if (!token || (end + 1 < source.length && !/\s/.test(source[end + 1]))) return undefined;
      tokens.push(token);
      index = end + 1;
      continue;
    }
    const start = index;
    while (index < source.length && !/\s/.test(source[index])) {
      if (source[index] === '"' || source[index] === "'") return undefined;
      index += 1;
    }
    tokens.push(source.slice(start, index));
  }
  return tokens.length ? tokens : undefined;
}

function isReadOnlyGitCommand(tokens) {
  let index = 1;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === '-C' || token === '--git-dir' || token === '--work-tree') {
      if (index + 1 >= tokens.length) return false;
      index += 2;
      continue;
    }
    if (/^--(?:git-dir|work-tree)=/.test(token)) { index += 1; continue; }
    if (['--no-pager', '--no-optional-locks', '--bare', '--literal-pathspecs', '--glob-pathspecs', '--icase-pathspecs', '--paginate'].includes(token)) { index += 1; continue; }
    if (token.startsWith('-')) return false;
    break;
  }
  const subcommand = tokens[index]?.toLowerCase();
  const args = tokens.slice(index + 1);
  if (subcommand === 'branch') {
    const listingOptions = new Set(['-a', '--all', '-r', '--remotes', '-v', '--verbose', '-vv', '-l', '--list', '--no-color']);
    const explicitList = args.includes('-l') || args.includes('--list');
    const optionsOnly = args.length > 0 && args.every((token) => listingOptions.has(token) || /^--(?:sort|format)=/.test(token));
    if (args.length && !explicitList && !optionsOnly) return false;
    return args.every((token) => listingOptions.has(token) || /^--(?:sort|format)=/.test(token) || (explicitList && !token.startsWith('-')));
  }
  if (subcommand === 'remote') return args.length === 0 || (args.length === 1 && ['-v', '--verbose'].includes(args[0]));
  if (subcommand === 'tag') {
    if (!args.length) return true;
    if (!args.includes('-l') && !args.includes('--list')) return false;
    return args.every((token) => ['-l', '--list', '-n', '--no-column'].includes(token) || /^-[0-9]+$/.test(token) || !token.startsWith('-'));
  }
  if (subcommand === 'config') {
    const readModes = new Set(['--get', '--get-all', '--get-regexp', '--list', '-l']);
    const readOptions = new Set(['--show-origin', '--show-scope', '--null', '-z', '--name-only', '--includes', '--no-includes', '--global', '--system', '--local', '--worktree']);
    const writeModes = new Set(['--add', '--replace-all', '--unset', '--unset-all', '--rename-section', '--remove-section', '--edit']);
    if (args.some((token) => writeModes.has(token)) || !args.some((token) => readModes.has(token))) return false;
    return args.every((token) => readModes.has(token) || readOptions.has(token) || !token.startsWith('-'));
  }
  if (!GIT_READ_ONLY_COMMANDS.has(subcommand)) return false;
  const commandsWithExternalDiff = new Set(['diff', 'show', 'log']);
  if (commandsWithExternalDiff.has(subcommand) && args.some((token) => ['--ext-diff', '--textconv'].includes(token))) return false;
  return !args.some((token) => /^--output(?:=|$)/.test(token) || token === '-o');
}

function isClearlyReadOnlyShellCommand(command) {
  const tokens = tokenizeSimpleCommand(command);
  if (!tokens) return false;
  if (tokens[0] === 'npm' && tokens.length === 3 && tokens[1] === 'run' && tokens[2] === 'verify-notes') return true;
  if (tokens[0] === 'git') return isReadOnlyGitCommand(tokens);
  const executable = tokens[0].toLowerCase();
  if (!READ_ONLY_COMMANDS.has(executable)) return false;
  if (executable === 'find' && tokens.some((token) => UNSAFE_FIND_OPERATORS.has(token))) return false;
  if (['grep', 'egrep', 'fgrep', 'rg'].includes(executable) && tokens.some((token) => UNSAFE_SEARCH_OPTIONS.has(token) || [...UNSAFE_SEARCH_OPTIONS].some((option) => token.startsWith(`${option}=`)))) return false;
  if (executable === 'tail' && tokens.some((token) => ['-f', '--follow'].includes(token))) return true;
  return true;
}

export function isWriteLikeTool(execution) {
  const name = String(execution?.name ?? '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  if (SHELL_TOOL.test(name)) {
    const commands = extractNamedStrings(execution?.arguments, new Set(['command', 'cmd']));
    return commands.length === 0 || commands.some((command) => !isClearlyReadOnlyShellCommand(command));
  }
  if (/^(?:apply_patch|write|edit|patch|delete|move|replace|create|rename|touch|mkdir)$/.test(name)) return true;
  const mutation = /(?:^|[_-])(?:write|edit|patch|delete|move|replace|create|apply|rename|touch|mkdir)(?:$|[_-])/.test(name);
  const workspaceResource = /(?:^|[_-])(?:workspace|file|files|source|code|note|text|directory|folder)(?:$|[_-])/.test(name);
  return mutation && workspaceResource;
}

export function isReadLikeTool(execution) {
  const name = String(execution?.name ?? '').toLowerCase();
  return /(?:read|list|search|find|glob|grep|inspect|status|diff|show|cat)/.test(name);
}

export function validateNotePath(notePath) {
  const normalized = String(notePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  return NOTE_PATH.test(normalized) && !normalized.split('/').some((part) => part === '..');
}

/** Sync mirrors archived notes too; they keep the implemented body plus an archive header. */
export function validateSyncNotePath(notePath) {
  const normalized = String(notePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  return SYNC_NOTE_PATH.test(normalized) && !normalized.split('/').some((part) => part === '..');
}

export function isArchivedNoteContent(content) {
  const lines = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  return /^# Agent Note[:：] ?\S/.test(lines[0] ?? '')
    && lines[1] === ''
    && lines[2] === 'Status: implemented'
    && /^Archived: \d{4}-\d{2}-\d{2}$/.test(lines[3] ?? '')
    && lines[4] === '';
}

/** Validate one note as it would be mirrored, whatever its lifecycle. */
export function validateSyncNote(notePath, content) {
  const normalized = String(notePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!validateSyncNotePath(normalized)) return '笔记路径必须匹配 .agents/notes/{proposed,implemented,rejected,archived}/{六类之一}/YYYY-MM-DD-topic.md';
  if (normalized.split('/')[2] !== 'archived') return validateNoteContent(normalized, content);
  if (!isArchivedNoteContent(content)) return 'archived 笔记头部必须是 # Agent Note 标题、空行、Status: implemented、Archived: yyyy-mm-dd，然后空行';
  return undefined;
}

export function validateNoteContent(notePath, content) {
  const normalized = String(notePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!validateNotePath(normalized)) return '笔记路径必须匹配 .agents/notes/{proposed,implemented,rejected}/{六类之一}/YYYY-MM-DD-topic.md';
  const lifecycle = normalized.split('/')[2];
  const lines = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  if (!/^# Agent Note[:：] ?\S/.test(lines[0] ?? '') || lines[1] !== '') return '笔记头部必须从 # Agent Note: 标题 开始，第二行留空';
  const expectedStatus = lifecycle === 'rejected' ? /^Status: rejected — .+$/ : new RegExp(`^Status: ${lifecycle}$`);
  if (!expectedStatus.test(lines[2] ?? '') || lines[3] !== '') return `Status 行必须与 ${lifecycle}/ 路径一致`;
  const headingEntries = lines.map((line, index) => ({ heading: line.trim().toLowerCase(), index })).filter(({ heading }) => /^## /.test(heading));
  const headings = headingEntries.map(({ heading }) => heading);
  const has = (...choices) => choices.some((heading) => headings.includes(heading.toLowerCase()));
  const sectionBody = (...choices) => {
    const entry = headingEntries.find(({ heading }) => choices.some((choice) => heading === choice.toLowerCase()));
    if (!entry) return '';
    const next = headingEntries.find(({ index }) => index > entry.index);
    return lines.slice(entry.index + 1, next?.index ?? lines.length).join('\n').trim();
  };
  if (!has('## Problem', '## 问题')) return '缺少 ## Problem / ## 问题';
  if (!has('## Alternatives considered', '## 备选方案')) return '缺少 ## Alternatives considered / ## 备选方案';
  if (!sectionBody('## Alternatives considered', '## 备选方案')) return 'Alternatives considered 必须说明被考虑的方案及理由，不能留空';
  if (lifecycle === 'proposed' && (!has('## Proposal', '## 提案', '## 提议', '## 方案') || !has('## Acceptance criteria', '## 验收标准', '## 验收条件', '## 接受标准') || !has('## Risks', '## 风险'))) return 'proposed 笔记必须含 Proposal、Alternatives considered、Acceptance criteria、Risks';
  if (lifecycle === 'implemented' && (!has('## Decision', '## 决策', '## 决定') || !has('## Consequences', '## 后果', '## 影响', '## 结果'))) return 'implemented 笔记必须含 Decision、Alternatives considered、Consequences';
  if (lifecycle === 'rejected' && !has('## Proposal', '## 提案', '## 提议', '## 方案')) return 'rejected 笔记必须含 Proposal';
  return undefined;
}

export { NOTE_ROOT };

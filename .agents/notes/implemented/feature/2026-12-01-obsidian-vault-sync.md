# Agent Note: 把工作区笔记单向同步到 Obsidian Vault（vault 路径可配置）

Status: implemented

## Problem

第一阶段只把决策笔记写在各自工作区的 `.agents/notes/`，Obsidian 里看不到任何笔记：`.agents` 是点目录，Obsidian 默认不索引，也没有任何代码把笔记推到 vault。用户希望第二阶段的产出能直接出现在 Obsidian 的项目文件夹里按 `status/type` 归类，并且**不能把 vault 路径硬编码成 `~/Library/Application Support/obsidian/obsidian.json`**——换机器、换系统、换用户名后该路径不存在，插件会直接失去作用。

## Decision

新增单向镜像同步：工作区是唯一真源，vault 只是展示副本。

路径解析按优先级从高到低（都可配置，高优先级覆盖低优先级），实现于 `src/vault.js:chooseVaultPath`：

1. 工具参数 `vaultPath`
2. 环境变量 `OBSIDIAN_VAULT_PATH`
3. 插件 config 的 `vaultPath`
4. 工作区配置文件 `.agents/obsidian.json` 的 `vaultPath`（随仓库走，换机器时只需改一处）
5. 兜底自动探测 Obsidian 自身的 vault 注册表：macOS `~/Library/Application Support/obsidian/obsidian.json`、Linux `~/.config/obsidian/obsidian.json`、Windows `%APPDATA%/obsidian/obsidian.json`，优先 `open: true` 的 vault，否则取唯一 vault

目标映射：`<vault>/<projectFolder>/[<subdir>/]<status>/<category>/<yyyy-mm-dd-topic>.md`，`projectFolder` 默认取工作区目录名，可由工具参数 / config / 工作区配置文件覆盖；`subdir` 可选。

新增工具 `note_sync_obsidian`（参数 `vaultPath?`、`projectFolder?`、`notePaths?`、`dryRun?`、`prune?`），并支持 config `autoSync`（默认开）：笔记写入成功后自动同步，失败只作为警告，不影响门禁主流程。

写入语义：内容与工作区不一致才写；vault 内同名文件视为副本直接覆盖；`prune: true` 时才删除 vault 项目文件夹内工作区已不存在的 `.md`。只同步路径合法且结构合法的笔记（`archived/` 只校验归档头，见 `src/policy.js:validateSyncNote`）。文件系统服务没有 `mkdir`，因此父目录缺失时用 `subprocess` 执行 `mkdir -p`（Windows 用 `cmd /c mkdir`）补建，`subprocess` 不可用时同步报错并提示手动建目录。

## Alternatives considered

- 只依赖 Obsidian 的 `obsidian.json` 自动探测：最强理由是零配置、开箱即用，也不会让用户填错路径；但该文件是 Obsidian 自己的机器级状态，路径含用户名与系统约定，换机器即失效——这正是用户指出的失效点，所以它只作为最低优先级兜底。
- 只用 `fs` 写文件、要求目标目录事先存在：最强理由是不需要 `subprocess` 权限、写入路径最少；但 vault 里新项目的 `status/category` 目录几乎总是缺失，写入会直接失败，所以保留 `fs` 写入、仅用 `subprocess` 补建目录。
- 双向同步或让 vault 成为真源：最强理由是用户可能直接在 Obsidian 里编辑笔记，双向看起来更自然；但需要冲突合并、删除保护和 mtime 仲裁，还会破坏“工作区是唯一真源”，所以只做单向镜像 + 显式 `prune`。
- 把同步挂进 `npm run verify-notes` 里每次自动全量推送：最强理由是模型零操作；但要改各项目的校验脚本接口、把校验与导出耦合，故改为工具调用 + 笔记写入后自动同步。

## Consequences

- 未配置且探测不到 vault 时，`note_sync_obsidian` 返回 `configLoadFailedHint()` 的配置指引，不写入任何文件。
- 同步产出 `<vault>/<projectFolder>/<status>/<category>/<file>.md`，内容与工作区逐字节一致；重复同步落入 `unchanged`。`prune` 只遍历项目文件夹范围，不会碰 vault 里其他项目。
- `tests/vault.test.js` 覆盖五级优先级、映射与目录清洗、注册表解析、跨平台注册表路径；`tests/plugin.test.js` 覆盖 dryRun、真实镜像、workspace 配置、prune、跳过非法笔记、缺失 vault 报错与 autoSync 开关（含关闭后不写）。
- 目录补建依赖 `subprocess` 服务，缺失时同步会失败并给出可操作提示。单向覆盖会覆盖用户在 vault 内对手工副本的修改，明确以工作区为准。
- `autoSync` 在 preflight 未 confirm 时也可能把草稿笔记推送到 vault，等于提前暴露未定稿内容；可通过 config `autoSync: false` 关闭。
- vault 若位于会话沙箱的可写根之外（`workspace-write` 策略），写入会失败；实现上先用会话默认策略写，失败后以 `{mode: 'workspace-write', workspaceRoot: cwd, additionalWritableRoots: [vaultPath]}` 重试。

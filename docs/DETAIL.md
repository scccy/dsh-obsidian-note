# 笔记先行工作流

![决策笔记经检查、实施和校验后再提交](preview.svg)

## 功能

- 在 DSH 中注册内置 Skill `write-notes-like-deepseek`。
- 使用 `note_workflow_preflight` 检索工作区 `.agents/notes/`；命中已有归属时必须更新该笔记，无命中时先建 proposed，并确认状态。
- 明确取代旧决策时，`confirm` 须带 `supersedes`，并要求同批归档（保留正文、写明 `Replaced by:`）与新提案里的 `Replaces:` 双向对应。
- preflight 与校验状态绑定当前工作区；笔记路径经 canonical 解析后必须仍在工作区 `.agents/notes/` 内。
- 只接受终端工具精确运行 `npm run verify-notes` 且返回 `exitCode === 0`；内置校验器检查目录/状态/章节、相对链接、归档封印与替代关系双向一致。
- 对可识别的工作区文件变更工具、明确写命令、复合/不确定 shell 命令和 Git commit 实施顺序门禁；简单且明确只读的命令（如 `pwd`、`rg`、`grep`、`git status`、`git diff`）无需 preflight。`todo_write` 等任务编排工具不属于工作区文件写入，不会被误拦。可识别提交须等笔记转为有效 implemented 且校验成功后放行。
- 内置 `note_sync_obsidian`：把工作区 `.agents/notes/` 单向镜像到 Obsidian vault 的 `<项目文件夹>/<status>/<category>/<文件>.md`。工作区是唯一真源，vault 只是副本。

## Obsidian 同步

vault 路径按优先级解析（越高越优先），不再写死 `~/Library/Application Support/obsidian/obsidian.json`：

1. 工具参数 `vaultPath`
2. 环境变量 `OBSIDIAN_VAULT_PATH`
3. 插件 config `vaultPath`
4. 工作区文件 `.agents/obsidian.json`（`{"vaultPath": "...", "projectFolder": "...", "subdir": "...", "autoSync": true}`，随仓库走，换机器只改这里）
5. 兜底探测 Obsidian 自身注册表（macOS `~/Library/Application Support/obsidian/obsidian.json`、Linux `~/.config/obsidian/obsidian.json`、Windows `%APPDATA%/obsidian/obsidian.json`，优先 `open: true` 的 vault）

`note_sync_obsidian` 参数：`vaultPath?`、`projectFolder?`（默认取工作区目录名）、`notePaths?`（默认全部笔记）、`dryRun?`、`prune?`（仅删除 vault 项目文件夹内工作区已不存在的 `.md`）。内容一致时不动文件，返回 `written`/`unchanged`/`pruned`/`skipped` 报告；`archived/` 只校验归档头。插件 config `autoSync: false` 可关闭笔记写入后的自动同步。

## 使用

1. 在 DSH 插件管理器安装本 bundle。
2. 每个会写文件的请求，第一次写入前由 Agent 调用一次 `note_workflow_preflight`；纯机械改动选 `mechanical`（不写决策笔记，但仍需调用以放行门禁）。
3. 非平凡改动先搜索活跃笔记，再更新已有笔记或创建 proposed 笔记，并用 `confirm` 验证。
4. 实现后将笔记转为 implemented；若新方案取代旧决策，同批把旧篇移入 archived 并写双向替代链接，然后运行 `npm run verify-notes`。
5. 若项目尚无此脚本，将 `scripts/verify-notes.mjs` 复制到项目的 `scripts/`，并在 `package.json` 的 `scripts` 中配置 `"verify-notes": "node ./scripts/verify-notes.mjs"`。
6. 需要把笔记看进 Obsidian 时，在工作区写 `.agents/obsidian.json` 指定 vault（或设置 `OBSIDIAN_VAULT_PATH`），然后调用 `note_sync_obsidian`；笔记写入后也会自动同步该文件。

## 限制

插件提供流程提示和工具分发器级门禁，不能验证模型对语义复杂度的判断是否正确，也不能拦截未经过 DSH 工具分发器的 GUI 或外部 Git 提交。工作区若没有 `verify-notes` npm script，校验调用必须先失败/补齐脚本，不能跳过。项目级同名 Skill 可能按 DSH 优先级覆盖插件内置版本。

同步是单向覆盖：vault 里手工改过的同名副本会被工作区版本覆盖，只有 `prune: true` 才会删除 vault 多余文件。`fs` 服务没有 mkdir，父目录缺失时通过 `subprocess` 执行 `mkdir -p`；该服务不可用或 vault 在可写根之外（`workspace-write` 策略）时同步会报错并提示配置。

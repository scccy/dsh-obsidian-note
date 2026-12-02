# @local/note-first-workflow

一个给 DeepSeek（DSH）用的 Host 插件 bundle：**改代码前先写决策笔记**，并把笔记单向同步到 Obsidian。

思路来自 [czm15053/write-notes-like-deepseek](https://github.com/czm15053/write-notes-like-deepseek)；本仓库的 Skill、校验脚本与实现均为原创改写（上游未声明许可，未复制其任何源文件）。

## 能力

1. **内置 Skill `write-notes-like-deepseek`**：安装插件即获得，无需全局安装同名技能。
2. **笔记先行门禁**：每个会修改工作区文件的请求，在首次工作区文件或终端写入前，Agent 都先调用一次 `note_workflow_preflight`；非平凡改动走 `inspect` → 写/更新笔记 → `confirm`，纯机械改动走 `mechanical`（不写决策笔记，但仍需调用以打开写入门禁）。简单且明确只读的命令（如 `pwd`、`rg`、`grep`、`git status`、`git diff`）无需 preflight；复合命令、重定向、脚本/解释器及其他无法确认只读的命令仍保守门禁。确认前拒绝工作区文件写入与提交；不拦截 todo/task 等编排工具。
3. **提交前校验**：`git commit` 前必须本轮真正跑过 `npm run verify-notes` 且退出码为 0，笔记写入会清除已有校验状态。
4. **Obsidian 单向同步**：`note_sync_obsidian` 把 `.agents/notes/**` 镜像到 `<vault>/<项目文件夹>/<status>/<category>/`，工作区永远是唯一真源。

## 安装

插件是 Host bundle，用 DSH 的插件管理器指向本目录即可：

```text
plugin_manager install_bundle  target=/path/to/this/repo
```

安装后 `write-notes-like-deepseek` 会出现在技能列表，provider 为 `@local/note-first-workflow`。DSH 通过 `link:` 本地链接安装，更新代码后重新 install/重启窗口即可生效。

本仓库**没有运行时依赖**，`npm install` 不需要；`npm test` 只用 Node 内置的 `node:test`（要求 Node 22+）。

## 配置

### 同步目标 vault（按优先级从高到低）

1. 工具参数 `note_sync_obsidian({ vaultPath })`
2. 环境变量 `OBSIDIAN_VAULT_PATH`
3. 插件 config 的 `vaultPath`
4. 工作区文件 `.agents/obsidian.json` 的 `vaultPath` ← **换机器只改这里**
5. 兜底自动探测 Obsidian 注册表（macOS `~/Library/Application Support/obsidian/obsidian.json`、Linux `~/.config/obsidian/obsidian.json`、Windows `%APPDATA%/obsidian/obsidian.json`，优先 `open: true` 的 vault）

初始化工作区配置：

```bash
cp .agents/obsidian.json.example .agents/obsidian.json
# 然后把它改成你自己的绝对路径
```

`.agents/obsidian.json` 是本机私有文件，已在 `.gitignore` 中忽略。

同一文件还支持 `projectFolder`（vault 下的项目文件夹名，默认取工作区目录名）、`subdir`（可选的多一层目录）、`autoSync`（默认 `true`）。

## 工具

| 工具 | 作用 |
| --- | --- |
| `note_workflow_preflight` | 工作区文件/终端写入前每请求调用一次；`inspect` 检索活跃笔记；`confirm` 校验本轮笔记；`mechanical` 放行纯机械改动（不需要决策笔记） |
| `note_sync_obsidian` | 把笔记单向镜像到 vault；支持 `vaultPath` / `projectFolder` / `notePaths` / `dryRun` / `prune` |

同步语义：内容不一致才写；vault 同名文件视为副本直接覆盖；只有 `prune: true` 才删除 vault 项目文件夹内工作区已不存在的 `.md`。父目录缺失时用 `mkdir -p` 补建。

## 笔记规范

```text
.agents/notes/{proposed,implemented,rejected,archived}/{feature,bug-fix,simplification,architecture,process,testing}/yyyy-mm-dd-topic.md
```

- 状态：`proposed`（方案未实现）、`implemented`（已随代码落地）、`rejected`（考虑过但放弃）、`archived`（被新决策取代，头部带 `Archived: yyyy-mm-dd`）。
- 章节固定为 `## Problem` / `## Decision` / `## Alternatives considered` / `## Consequences`。
- 被放弃的方案先写它最强的理由，再写不采用的原因。
- 明确取代旧决策时，旧笔记同批归档：旧的写 `Replaced by: <新笔记路径>`，新的写 `Replaces: <归档路径>`，两条路径互为对应。
- 本仓库自己的决策记录就在 [`.agents/notes/`](.agents/notes/) 下，可直接当示例看。

## 校验与测试

```bash
npm run verify-notes   # 校验笔记目录/状态/章节、相对链接、归档封印、Replaces 双向链
npm test               # node:test：路径分类、门禁、supersedes 闭环、vault 解析与同步
```

其他项目想复用校验，可复制 `scripts/verify-notes.mjs` 并加同名的 npm script。

## 目录结构

```text
index.js                    插件入口：Skill 注册、systemPrompt、工具、门禁、同步
src/policy.js               笔记路径/内容校验、命令与工具分类
src/vault.js                vault 路径解析（五级优先级）、Obsidian 注册表探测、路径映射
scripts/verify-notes.mjs    无依赖笔记校验器
skills/…/SKILL.md           内置 Skill 正文
tests/                      node:test 用例与 fake ctx harness
docs/                       插件详情页（含中英文）与特性图
locale/                     中英文插件元数据
```

## 已知限制

- 门禁只对插件能观察到的 DSH 工具调用生效，GUI 或其他进程里的 `git commit` 拦不住。
- 单向覆盖：在 Obsidian 里直接改副本，下次同步会被工作区版本覆盖。
- 换 Agent 或进程重启后 preflight 状态重置，需要重新 `inspect`/`confirm`。

## 许可

[MIT](LICENSE)

# Agent Note: 把插件仓库初始化为 Git 仓库并发布到 GitHub

Status: implemented

## Problem

插件已经完成两个阶段（笔记先行门禁 + Obsidian 单向同步），版本 0.2.0，并通过 `npm test`/`npm run verify-notes`，但工作区 `/Volumes/project/github/dsh-obsidian-note` 至今不是 Git 仓库：没有版本历史、没有 tag、没有远端，无法回滚，也无法给其他人安装。用户要求「初始化 git，提交 GitHub」。

同时仓库里有两类内容需要区别对待：随代码走的产物（`index.js`、`src/`、`tests/`、`scripts/`、`skills/`、`docs/`、`locale/`、图标、`package.json`、`.agents/notes/` 决策笔记）与本机私有状态（`.agents/obsidian.json` 里的 vault 绝对路径、`node_modules/`）。

## Decision

- 在现有工作区根目录 `git init`，默认分支 `main`，一次性提交现有全部可发布文件作为首个版本。
- `.gitignore` 只忽略机器相关与可再生内容：`node_modules/`、`.DS_Store`、`*.log`、`.agents/obsidian.json`；有 lockfile 则提交（本项目零运行时依赖，实际未生成）。
- `.agents/notes/**` 提交进仓库：它既是插件的示例数据，也是项目自身的决策记录；`.agents/obsidian.json` 不提交，改为提交 `.agents/obsidian.json.example`，换机器时复制并填自己的 vault 路径。
- 新增 `README.md`（能力、安装、vault 五级优先级、工具表、笔记规范、测试与校验、目录结构、限制），`LICENSE` 采用 MIT，并在 `package.json` 增加 `"license": "MIT"`：代码为本项目原创，未复制上游 `write-notes-like-deepseek`（其 `license: null`），因此可以自主选择宽松许可；README 保留对上游思路的署名链接。
- 发布方式：优先 `gh repo create dsh-obsidian-note --public --source . --push`；若 `gh` 未安装或未登录，则停在本地产出，向用户索取远端 URL 或让其完成登录，不伪造推送。本机初测 `gh` 不存在（`bash: gh: command not found`）、无 `~/.ssh`、无 `~/.netrc`、无全局 git 身份，故首轮只做到本地初始化与提交；经用户同意后安装 `gh` 并完成浏览器授权，再补做建仓与推送。
- 提交前必须在本轮跑过 `npm run verify-notes` 且退出码为 0（插件门禁的硬性要求），并把本笔记从 `proposed/` 提升为 `implemented/`，与代码同批提交。

## Alternatives considered

- 只本地 `git init` 与提交、不建远端：最强理由是最小操作、不引入任何外部账号与公开风险；但用户明确说了「提交 GitHub」，只做本地等于没完成请求，所以只作为 `gh` 不可用时的降级路径（本次即落在此路径）。
- 把 `.agents/` 整个忽略掉：最强理由是决策笔记是工作流产物、不是运行时代码，忽略后仓库更干净；但插件的价值一半在笔记规范本身，且同步/门禁的测试与文档都引用这些笔记，忽略会丢掉自证材料，所以只忽略机器私有的 `.agents/obsidian.json`。
- 连 `.agents/obsidian.json`（含本机 vault 绝对路径）一起提交：最强理由是同事克隆后开箱即用、无需配置；但该文件含个人磁盘路径，换机器即失效，正是上一阶段明确要避免的硬编码问题，故改为提交 `.example`。
- 直接复制上游 Skill 与校验脚本以「更像原项目」：最强理由是能立刻获得完整模板与机械校验；但上游仓库无许可声明，不能随 MIT 仓库再分发，因此继续使用原创精简实现。

## Consequences

- 首个提交包含全部历史文件（含两篇 implemented 笔记、tests、docs 与新增 README/LICENSE），提交信息说明插件两阶段能力；后续改动按小步提交。
- 仓库公开后 `@local/note-first-workflow` 仍通过 `link:` 本地安装，别人需要自行 clone 后用 `plugin_manager install_bundle` 指向克隆目录。
- 仓库没有 lockfile，`npm test` 仅需 Node 内置 `node:test`，无依赖安装步骤；README 已写明，避免使用者去找 install 命令。
- 推送已完成：`gh` 2.106.0 安装在 `~/.rime/bin/gh`（该目录已在 PATH 中），`gh auth login --web` 以 GitHub 账号 `scccy` 授权（token scope 含 `repo`），`gh repo create dsh-obsidian-note --public --source . --push` 建仓并推送 `main`；随后补 `repository`/`homepage`/`keywords` 元数据的提交 `3274962`，打 `v0.2.0` tag 一并推送。后续 `git push` 前需 `gh auth setup-git` 让 git 走 gh 的凭据助手，否则报 `fatal: could not read Username for 'https://github.com': Device not configured`。提交身份为仓库级 `scccy <scccy@users.noreply.github.com>`（`--local` 配置，不污染全局），可用 `git commit --amend --reset-author` 改。
- MIT 许可覆盖本仓库原创代码与文档；内置 Skill 为原创改写，不含上游原文，因此不构成对无许可作品的再分发。

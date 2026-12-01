# Agent Note: DSH 笔记先行插件与门禁

Status: implemented

## Problem

开发过程中的多轮对话会产生跨文件、行为或流程决策，但缺少统一流程保证先查找 `.agents/notes/`、先记录新决策，再改代码；提交前也容易漏跑笔记校验。用户还希望安装插件即可获得该 Skill，而不必依赖全局安装。

## Decision

实现可安装的 DSH Host bundle（包名 `@local/note-first-workflow`），把精简、原创的写笔记规则注册为 DSH Skill（`skills.register`，`source: 'bundled'`），并提供 `note_workflow_preflight` 工具与 `tools/pre-execute` 门禁：

- 每轮开始由 `agent/pre-step` 重置状态；`inspect` 检索当前工作区 `.agents/notes/` 的活跃笔记并给出命中与关键词建议。
- 命中同主题归属笔记时，`confirm` 通常只接受该归属笔记，且要求其内容相对 inspect 时确有更新；被拒绝笔记不可作为实现依据。
- 新方案明确取代旧决策时，`confirm` 须用 `supersedes` 列出精确命中路径；被取代笔记须在同批归档到 `archived/`（保留正文，头部为 `Status: implemented` + `Archived: yyyy-mm-dd` + 空行），归档篇写 `Replaced by: .agents/notes/implemented/...`，新篇写 `Replaces: .agents/notes/archived/...`，两条路径互为对应。
- preflight 状态绑定 Agent 与当时工作区；切换工作区后确认、校验、写入或提交均被拒绝。笔记与候选写入路径经 `fs.resolve` canonical 解析后必须仍位于工作区 `.agents/notes/`（`fs.contains`），避免 symlink 绕过词法边界。
- confirm 前仅放行落在 `.agents/notes/` 内的结构化路径写入（含归档与新提案），Shell 写入一律拒绝；未确认前拒绝其他写入与提交。
- 校验只接受 DSH 可识别终端工具实际执行的精确 `npm run verify-notes` 且 `exitCode === 0`；任意工具的普通参数文本不能伪造。笔记写入会清除已获得的校验状态；提交门禁要求本轮笔记已转为 `implemented/` 且结构有效后才放行。
- `npm test` 覆盖路径/命令分类、归属更新、supersedes 归档闭环、工作区切换、拒绝态笔记与校验伪造；`scripts/verify-notes.mjs` 校验目录/状态/章节、相对链接、归档 SHA-256 封印清单与 `Replaces`/`Replaced by` 双向一致。

笔记按 `.agents/notes/{proposed,implemented,rejected,archived}/{feature,bug-fix,simplification,architecture,process,testing}/yyyy-mm-dd-topic.md` 管理；被放弃方案先陈述最强理由，再说明不采用的原因；纯机械改动快速放行。

上游 `write-notes-like-deepseek` 仓库未声明许可，因此 bundle 不复制其 Skill 或脚本全文；只依据用户明确给出的四项规则编写简短原创 Skill，并提供来源链接。预提交门禁只对插件可观察到的 DSH 工具调用生效，不声称能拦截 GUI 外的 Git 操作。

## Alternatives considered

- 只注册 Skill、依靠模型自觉：最强理由是实现简单、与其他工具无关，也避免误拦用户操作；但无法满足用户要求的代码级 preflight 和提交前校验门禁，因此不作为完整方案。
- 原样复制上游 Skill 与校验脚本：最强理由是可以快速获得完整的分类、模板和机械校验；但上游仓库 API 显示 `license: null`，没有可确认的再分发授权，因此 bundle 采用原创精简内容，不复制源文件。
- 以文件路径或改动行数自动判断非平凡：最强理由是实现确定、无需模型语义判断；但它无法判断跨文件契约和开发流程决策，容易漏检或误报，因此由 Skill/preflight 明确分类，工具门禁仅强制流程顺序。

## Consequences

- 插件安装并激活后，同名 Skill 随 bundle 提供；确认可检索后可删除个人全局安装的同名技能，项目级同名 Skill 仍可能按 DSH 优先级覆盖插件版本。
- 插件状态保存在 Host 内存中，按 Agent 与 turn 维护；进程重启或换 Agent 后需重新 inspect/confirm。
- 语义复杂度判断仍由模型结合当前请求与对话上下文完成；门禁只约束可观察的工具调用顺序，不能证明分类或理由诚实完整。
- 不同 Host/Terminal 插件的工具名与参数结构各异，只有被适配的调用能被阻止；GUI 或外部 Git 提交不在拦截范围。
- 项目需自带 `verify-notes` npm script（可复制 `scripts/verify-notes.mjs` 并配置 `"verify-notes": "node ./scripts/verify-notes.mjs"`）；本目录不是 Git 仓库，未验证真实 Git hook/commit 集成。
- 第二阶段在同一 bundle 内追加 `note_sync_obsidian` 单向镜像能力，决策与取舍见 [Obsidian Vault 同步](../feature/2026-12-01-obsidian-vault-sync.md)。
- 第三阶段把本目录初始化为 Git 仓库并发布到 GitHub（`.gitignore` 只忽略 `node_modules/`、`.DS_Store`、`.agents/obsidian.json`、`*.log`，`.agents/notes/**` 随仓库提交，`LICENSE` 为 MIT，README 说明无依赖安装方式），发布决策与降级路径见 [Git 仓库与 GitHub 发布](../process/2026-12-01-git-repo-publish.md)。

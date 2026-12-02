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
- 命令执行工具按命令分类，而不是把整个 shell/terminal 工具一律视为写入：可明确证明只读的常见命令（如 `pwd`、`ls`、`cat`、`grep`、`git status`、`git diff`）直接放行，不需要 preflight；明确会修改工作区的命令仍须先完成本轮 preflight。无法可靠证明只读的 shell 命令采取保守处理，仍需 preflight；尤其复合命令、重定向、命令替换、解释器脚本不能仅凭首个命令名判为只读。提交仍必须在笔记校验成功后放行。文件变更工具需由名称表明作用于 workspace/file/source/code/note/text；任务编排类工具（如 `todo_write`）不属于工作区代码写入，不拦截，避免仅因名称中含 `write`/`create`/`update` 就误伤非文件操作。尽量使用最弱扩展点：模型/系统提示负责语义判断，门禁只守可识别的写入边界。
- 系统提示必须明确：任何写入类工具调用前都要显式调用一次 `note_workflow_preflight`；机械改动选 `mechanical`（不需要决策笔记，但会打开本轮写入门禁），非平凡改动走 `inspect` → 更新/准备笔记 → `confirm`。不能用“可选择 mechanical”的模糊措辞，因为门禁无论是否非平凡都会拒绝尚未 preflight 的写入；模型负责自动分类，用户不应被要求手动调用。此规则适用于插件激活后的所有工作区。
- 校验只接受 DSH 可识别终端工具实际执行的精确 `npm run verify-notes` 且 `exitCode === 0`；任意工具的普通参数文本不能伪造。笔记写入会清除已获得的校验状态；提交门禁要求本轮笔记已转为 `implemented/` 且结构有效后才放行。
- `npm test` 覆盖路径/命令分类、归属更新、supersedes 归档闭环、工作区切换、拒绝态笔记与校验伪造；`scripts/verify-notes.mjs` 校验目录/状态/章节、相对链接、归档 SHA-256 封印清单与 `Replaces`/`Replaced by` 双向一致。

笔记按 `.agents/notes/{proposed,implemented,rejected,archived}/{feature,bug-fix,simplification,architecture,process,testing}/yyyy-mm-dd-topic.md` 管理；被放弃方案先陈述最强理由，再说明不采用的原因；纯机械改动快速放行。

上游 `write-notes-like-deepseek` 仓库未声明许可，因此 bundle 不复制其 Skill 或脚本全文；只依据用户明确给出的四项规则编写简短原创 Skill，并提供来源链接。预提交门禁只对插件可观察到的 DSH 工具调用生效，不声称能拦截 GUI 外的 Git 操作。

## Alternatives considered

- 只注册 Skill、依靠模型自觉：最强理由是实现简单、与其他工具无关，也避免误拦用户操作；但无法满足用户要求的代码级 preflight 和提交前校验门禁，因此不作为完整方案。
- 原样复制上游 Skill 与校验脚本：最强理由是可以快速获得完整的分类、模板和机械校验；但上游仓库 API 显示 `license: null`，没有可确认的再分发授权，因此 bundle 采用原创精简内容，不复制源文件。
- 以文件路径或改动行数自动判断非平凡：最强理由是实现确定、无需模型语义判断；但它无法判断跨文件契约和开发流程决策，容易漏检或误报，因此由 Skill/preflight 明确分类，工具门禁仅强制流程顺序。
- 按所有工具名中的 `write/edit/create/delete` 动词一律拦截：最强理由是能保守覆盖未知文件写入工具；但 `todo_write` 等任务编排工具会因此误拦，破坏无关工作流。改为只拦截命令执行工具及明确指向 workspace/file/source/code/note/text 的文件变更工具，任务编排工具不视为项目代码写入。
- 将所有 shell/terminal 调用一律当成写入并要求 preflight：最强理由是不必解析复杂的 shell 语法，可减少通过终端绕过写入门禁的机会；但这会拦截 Hindsight 搜索等只读调查，让无关读取也不断触发 mechanical preflight。改为放行可证明只读的简单命令；复合命令、重定向、命令替换、解释器脚本和其他无法可靠归类的命令仍保守要求 preflight。

## Consequences

- 插件安装并激活后，同名 Skill 随 bundle 提供；确认可检索后可删除个人全局安装的同名技能，项目级同名 Skill 仍可能按 DSH 优先级覆盖插件版本。
- 插件状态保存在 Host 内存中，按 Agent 与 turn 维护；进程重启或换 Agent 后需重新 inspect/confirm。
- 语义复杂度判断仍由模型结合当前请求与对话上下文完成；门禁只约束可观察的工具调用顺序，不能证明分类或理由诚实完整。
- 不同 Host/Terminal 插件的工具名与参数结构各异，只有被适配的调用能被阻止；GUI 或外部 Git 提交不在拦截范围。
- 项目需自带 `verify-notes` npm script（可复制 `scripts/verify-notes.mjs` 并配置 `"verify-notes": "node ./scripts/verify-notes.mjs"`）；本目录不是 Git 仓库，未验证真实 Git hook/commit 集成。
- 第二阶段在同一 bundle 内追加 `note_sync_obsidian` 单向镜像能力，决策与取舍见 [Obsidian Vault 同步](../feature/2026-12-01-obsidian-vault-sync.md)。
- 第三阶段把本目录初始化为 Git 仓库并发布到 GitHub（`.gitignore` 只忽略 `node_modules/`、`.DS_Store`、`.agents/obsidian.json`、`*.log`，`.agents/notes/**` 随仓库提交，`LICENSE` 为 MIT，README 说明无依赖安装方式），发布决策与降级路径见 [Git 仓库与 GitHub 发布](../process/2026-12-01-git-repo-publish.md)。
- 2026-12-01 修复 mechanical 工具门禁提示不明确：系统提示现在要求 Agent 每个文件写入请求开始时自动调用一次 preflight；机械改动调用 `mechanical`（不写决策笔记），门禁错误明确给出恢复步骤，用户无需手动声明。新增回归测试覆盖首次写入拒绝、mechanical 后放行及新 turn 重置；目前 `npm test` 27 pass / 0 fail，`npm run verify-notes` 验证 3 篇笔记。
- 2026-12-01 根据用户批准的方案，终端策略改为仅将简单且可确认只读的命令放行（无 preflight），明确写命令及无法证明只读的复合/重定向/解释器命令仍需本轮 preflight；避免 Hindsight 等只读调查被全局 shell 门禁误拦。实现只解析简单字面参数，遇到 shell 控制符或反斜线即保守拒绝；Git 只读子命令按具体参数限制，避免 `git branch <name>`、配置写入或 `-c` 注入误判为只读。
- 2026-12-01 进一步修正写工具名称误判：曾对所有包含 `write`/`create` 等动词的工具拦截，导致 `todo_write` 任务编排工具也被拒绝；现在只将命令执行工具及名称明确指向 workspace/file/source/code/note/text/directory/folder 的变更工具纳入门禁。新增策略与插件级回归测试，确认 `todo_write`、`team_task_update` 不受拦，workspace/file writes 与 shell 仍受拦；本轮 `npm test` 27 pass / 0 fail、`npm run verify-notes` 3 篇通过。
- 2026-12-02 发布候选修订为 0.2.2：简单只读 `pwd`/`rg`/`grep`、常见 Git 读取与精确 `npm run verify-notes` 在无需 preflight 下放行；shell 控制符、复合/重定向命令、解释器、引号拼接、`rg --pre`、Git 外部 diff/textconv、Git 写操作与未知命令仍门禁。回归覆盖策略与插件实际分发器；`npm test` 29 pass / 0 fail，`npm run verify-notes` 验证 3 篇笔记，`node --check index.js`、`node --check src/policy.js` 和 `git diff --check` 均通过。

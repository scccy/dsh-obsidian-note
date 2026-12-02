---
name: write-notes-like-deepseek
description: 对非平凡开发改动先检索并维护决策笔记，再改代码；放弃方案要记录最强理由；提交前必须通过笔记校验。
---

# Write Notes Like DeepSeek（插件内置版）

本技能是依据用户指定的四项工作规则编写的精简原创版本，分类概念参考 [write-notes-like-deepseek](https://github.com/czm15053/write-notes-like-deepseek)。上游仓库未声明再分发许可，因此这里不复制其 Skill 或校验脚本原文。安装本插件后，本技能通过 DSH 的 Skill Registry 注册；确认插件已激活且技能可检索后，才可删除个人全局目录里的同名技能。项目级同名技能按 DSH 的优先级可能覆盖插件版本。

## 工作规则

1. **先判断改动类型。** 改变行为、架构、跨文件契约、流程或工具链、测试策略、落盘/网络/配置格式，属于非平凡改动；样式、格式化、打标和不改行为的机械性补丁不需要决策笔记，但首次写入前仍须由 Agent 调用 `note_workflow_preflight` 的 `mechanical` 模式打开门禁。
2. **非平凡改动先查笔记。** 写之前检索工作区 `.agents/notes/` 的同主题活跃笔记；有归属则就地更新。没有归属的新想法先建 `proposed/` 笔记，之后才能改产品代码。
3. **按状态和分类管理。** 使用 `{proposed,implemented,rejected,archived}/{feature,bug-fix,simplification,architecture,process,testing}/yyyy-mm-dd-topic.md`。落地时将提案改为 `implemented/` 并与代码同批变更；新方案完全取代旧决策时，在同批把旧篇移动到 `archived/`（保留原文，头部改为 `Status: implemented` + `Archived: yyyy-mm-dd` + 空行），旧篇写 `Replaced by: .agents/notes/implemented/...`，新篇写 `Replaces: .agents/notes/archived/...`，两条路径互为对应且都在 notes 树内。被放弃方案先写它最强的支持理由，再解释拒绝原因。
4. **提交前验证。** 笔记有变更后，在对应工作区执行 `npm run verify-notes`，修完全部失败后再提交。校验会检查目录/状态/章节、活跃笔记相对链接、归档封印清单，以及 `Replaces` / `Replaced by` 双向一致。插件会阻止可识别的 Git commit 工具调用，直到看到校验成功；未经过 DSH 工具分发器的外部/GUI Git 操作不受此门禁控制。

## 建议的笔记结构

- 提案：`# Agent Note: 标题`、空行、`Status: proposed`、空行；依次写 `## Problem`、`## Proposal`、`## Alternatives considered`、`## Acceptance criteria`、`## Risks`。
- 已实现：同样头部，将状态改为 `implemented`；依次写 `## Problem`、现在时的 `## Decision`、`## Alternatives considered`、`## Consequences`。
- 每项真实替代方案先呈现最有力的理由，再说明为什么不选；没有实际权衡过的方案不要编造。

## 每轮 preflight

遇到需要修改文件的请求时，首次实际写入前由 Agent 调用一次 `note_workflow_preflight`。明确只读的简单终端调查（如 `pwd`、`rg`、`grep`、`git status`）无需调用；复合、重定向、脚本/解释器或无法可靠确认只读的命令仍由门禁保守拦截。机械改动选择 `mechanical`。非平凡改动先用 `inspect` 和具体主题关键词搜索；读完命中结果后必须更新对应归属笔记，否则（无相关命中时）创建 proposed 笔记。若命中不相关，请用更具体关键词重新 inspect。只有当某条命中笔记本轮被完全取代时，才可改为新建 proposed 并用 `supersedes` 列出这些精确命中路径，同时在 `confirm` 前完成同批归档与双向链接。只有 `proposed/` 或 `implemented/` 笔记可 confirm；命中的已有笔记须相对 inspect 时确有更新。preflight 未确认前不可写产品代码。实现完成后将笔记转为 implemented；准备提交前运行校验并确保通过。

## 同步到 Obsidian

需要把笔记看进 Obsidian 时调用 `note_sync_obsidian`（或在笔记写入后依赖默认开启的 autoSync）。vault 路径按 `vaultPath` 工具参数 → `OBSIDIAN_VAULT_PATH` → 插件 config → 工作区 `.agents/obsidian.json` → Obsidian 注册表自动探测的顺序解析；映射为 `<vault>/<项目文件夹>/[<subdir>/]<status>/<category>/<文件>.md`。同步是单向镜像：工作区是唯一真源，vault 只是副本，只有显式传 `prune: true` 才删除 vault 里的多余文件。同步不替代 note-first 门禁，也不能用来绕过 preflight。

此插件对模型语义分类提供规则，对工具调用提供顺序门禁；语义分类仍由模型负责，插件不会根据路径或行数猜测用户意图。

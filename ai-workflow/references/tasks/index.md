# 专项要求索引

按工作对象选择专项，完整读取对应 `rules.md`；各节点使用正文的对应章节，衔接方式见[主工作流](../../SKILL.md)。

| 工作对象 | 专项要求入口 |
| --- | --- |
| 需求梳理、闭环与需求说明 | [需求闭环要求](requirement-closure-design/rules.md) |
| 开发、修复、重构与开发方案 | [开发方案要求](development-workflow/rules.md) |
| 项目 AGENTS/CLAUDE | [项目协作入口要求](ai-constraint-doc-authoring/rules.md) |
| README | [README 要求](project-readme-authoring/rules.md) |
| 当前模块、架构与技术机制 | [技术机制说明要求](project-module-architecture-doc-authoring/rules.md) |
| 项目或多仓交付包接手 | [项目接手评估要求](project-handover-analysis/rules.md) |
| DESIGN 设计契约 | [设计契约要求](design-spec-authoring/rules.md) |
| 页面/组件视觉与交互设计 | [前端呈现要求](frontend-design/rules.md) |
| 页面原型判断、制作与更新 | [页面原型要求](frontend-prototype-design/rules.md) |
| 页面体验审查 | [页面体验判据](frontend-ux-audit/rules.md) |
| 设计契约及其实现合规 | [设计合规判据](design-compliance-audit/rules.md) |
| 解释当前业务如何运转（业务纵切面） | [已实现业务闭环要求](business-closed-loop-analysis/rules.md) |
| 核查本次业务改动是否正确、完整 | [业务改动核查要求](business-feature-audit/rules.md) |
| 汇报本次功能成果并说明发布准备与步骤 | [功能开发成果与发布说明要求](feature-delivery-release-report/rules.md) |
| 后端内存机制风险 | [后端内存风险要求](backend-memory-risk-analysis/rules.md) |
| 本机磁盘与进程资源 | [系统资源要求](system-resource-analysis/rules.md) |
| 服务器接入、排障、变更与归档 | [运维专项要求](operation-workflow/rules.md) |
| 仅生成提交消息 | [提交消息要求](git-commit-message-authoring/rules.md) |
| Git 提交、推送与 PR | [Git 写入要求](git-push/rules.md) |
| Codex 自动化 | [Codex 自动化要求](automation-management/rules.md) |
| ai-workflow 同步到 Claude，AGENTS 同步到 Codex/Claude | [工作流与入口同步](config-codex-sync/rules.md) |
| 项目 MCP 创建、注册、模板复用与沉淀 | [MCP 创建与注册](config-project-mcp-sync/rules.md) |
| 股票研究、跟踪与专项计算 | [股票研究要求](investment-stock-analysis/rules.md) |
| 本工作流维护与能力扩展 | [工作流维护要求](workflow-maintenance/rules.md) |
| 代码、本地差异或 PR 审查 | [代码审查细则](code-review/rules.md) |

纯审查不授权修复；请求审查并修复时组合所需的审查与实施要求。讨论或维护专项规则只处理规则本身，不启动对应业务操作。

## 业务分析与成果汇报的选择

以上三个业务专项按用户要解决的问题和交付用途选择，不按“流程”“风险”“上线”等共有词触发：解释当前业务从入口到终态的完整机制，选择业务闭环分析；检查本次改动的规则覆盖、链路完整性及缺陷风险，选择业务改动核查；面向开发决策者说明本次做成什么、产生什么影响及如何发布，选择功能开发成果与发布说明。仅问本次改动“能否上线”且侧重正确性或风险时，使用业务改动核查，不自动套用完整成果报告。

成果报告中的总体流程、影响和发布条件判断属于其自身范围，不自动叠加完整闭环分析或独立核查；闭环分析和改动核查中的风险结论也不自动要求发布操作手册。用户同时要求独立核查与成果报告，或另需完整机制说明时，组合相应专项，复用有效证据与问题状态，保留各交付用途所需内容，不复制整份分析。简短更新摘要、面向用户的公告按其明确用途处理，不强套上述成果报告结构；实际部署执行使用运维等相应专项。

# 工作流与入口同步要求

用于将本工作流从 Codex 同步到 Claude，或将包根 AGENTS.md 同步到两端全局入口。只处理请求中的同步对象，不顺带修改其他技能、宿主配置或自动化

## 同步对象与维护源

由 AI 直接同步，不维护同步脚本或独立自动化

| 内容 | 唯一维护源 | 目标 |
| --- | --- | --- |
| `ai-workflow` 整包 | Codex 的 `skills/ai-workflow/` | Claude 的 `skills/ai-workflow/` |
| 协作入口 | 本包根 [AGENTS.md](../../../../AGENTS.md) | Codex 的 `AGENTS.md`、Claude 的 `CLAUDE.md` |

默认根目录为 `~/.codex/`、`~/.claude/`；用户指定位置或有效环境配置优先。目标副本不反向作为维护源

## 差异识别与适配

无法安全判定的目标差异先保留并说明。路径及 AI 工具名只在目标环境确实需要时替换；合理的相对引用、历史说明、来源、示例及明确针对 Codex 的方法保持原义，不做全局文字替换

`.system`、仓库元数据、缓存、实际 MCP 配置和凭据不复制，目标已有这类数据不覆盖或删除。源缺失、目标不明、符号链接或路径类型可能使写入越界时先核实，只处理已确定安全的范围

## ai-workflow 同步到 Claude

按源包覆盖 Claude 副本，保留规则、专项方法、模板和工具；清理该包内已被源替代或删除的普通资源，不处理兄弟技能。必要适配只写目标副本，不反改 Codex 维护源

## AGENTS.md 同步到两端

从包根 `AGENTS.md` 分别更新 Codex 的 `AGENTS.md`、Claude 的 `CLAUDE.md`。将导航链接适配为对应端实际已安装的 `ai-workflow/SKILL.md` 路径，其他内容合理则不改

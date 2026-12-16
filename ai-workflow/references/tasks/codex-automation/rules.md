# Codex 自动化要求

用于创建、维护或诊断 Codex 自动化。不擅自换成 launchd 或系统 cron

## 调度与配置

- 同目标任务复用已有配置。已知 ID 用 `mode: view`，配置字段以当前 `automation_update` 为准。本地声明位于 `${CODEX_HOME:-$HOME/.codex}/automations/*/automation.toml`
- **默认使用当前聊天的 heartbeat**。用户明确要求每次独立任务或项目作业时才用 cron，从项目列表取得单个 `projectId`。多仓独立作业各绑定一个项目，不构造多 cwd 字段
- 更新使用原 ID 及完整字段，保留未要求改变项，创建或更新后回读实际配置。退役或合并维护入口时同时处理其独立调度
- 持续监测时保持安静，只在出现有意义的变化、任务完成、失败或需要用户处理时通知。用户要求周期汇报时按要求执行
- 静音配置 `notificationPolicy=failed_runs_only`，恢复为 `null`。通知策略属于配置，不写入业务提示词

## 运行权限

- 创建调度不赋予推送、消息、写库、外部 API 或长时间操作等业务权限，试跑也须有授权。[Git 目录监测示例](topics/git-directory-monitor.md)中的频率、对象及推送权限不作为默认值
- 权限配置变更须有对应授权及受支持入口，不默认写 `default.rules` 或宽泛的 Git 规则。已有许可时只重试核实过的精确命令，如 `git -C <仓库绝对路径> push`，不绕过宿主限制

## 后台诊断

先查看任务配置和已有的 `memory.md`。必要时在 Codex 根目录已有的 `logs_2.sqlite` 按 ID、名称、路径或错误查找，再按需读 `log/codex-tui.log`

配置回读、前台试跑不能证明后台执行成功。没有日志不能判定未执行，DNS 错误也不能单独证明是沙箱限制

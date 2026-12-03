# 项目协作入口要求

## 入口职责

`AGENTS.md` 维护项目权威协作要求，`CLAUDE.md` 作为其薄入口；只维护用户要求的工具入口。业务开发、部署和全局用户规则属于不同交付，不因编写项目入口自动启动。

## 项目依据与命令

项目规则来自现有协作入口、README、设计/架构、源码及构建、启动、测试配置，只选稳定且影响 Agent 判断或操作的事实。技术栈补充按实际选择[Python](languages/python.md)、[Vue/Node](languages/vue.md)、[Java](languages/java.md)。

命令候选可由 `scripts/detect_project_commands.py <repo-root>` 发现；候选不证明可运行。正式日常命令的来源、执行证据和落地条件使用[项目命令要求](../../common/project-command-rules.md)，导航修改不触发无关命令执行。

## 内容契约

按[入口内容要求](content-requirements.md)组织项目事实、决策约束和实际共享入口。后续 Agent 须能判断何时读哪份业务、设计、架构或部署事实；临时需求和计划归其任务，不固化为全局持续依赖。AGENTS 与 CLAUDE 不并行定义命令。

## 入口可用性

核对有效项目约束、权威规则位置、真实链接及共享实现可达性；文件不得混入样例、秘密或未经核验的可执行声明。单文件交付的权威引用仍须成立，命令落地状态按[命令证据](../../common/project-command-rules.md#汇报证据)判断。

# 共用规范索引

按用途分组，仅用于定位；主流程已直接引用适用文件，不要求每次任务通读全部共用规范。职责归属以[工作流维护要求](../tasks/workflow-maintenance/rules.md#规则归属与节点接入)为准。

| 分类 | 入口与使用条件 |
| --- | --- |
| 执行与协作 `execution/` | [行为与授权](execution/behavior-rules.md)：任务事实、授权与资料边界；[工作区保护](execution/git-workspace.md)：仓库改动；[临时产物](execution/temporary-artifacts.md)：临时文件的存放目录和长期保存要求；[多 Agent 协作](execution/multi-agent-collaboration.md)：已选择协作模式时的分工、调度、真实交接记录与复盘入口 |
| 文档编写 `authoring/` | [文档要求](authoring/document-rules.md)：文档落地、内容组织、引用、更新与历史 |
| 实现与设计 `implementation/` | [编码规范](implementation/coding-standards.md)：源码、SQL、注释与配置；[前端复用](implementation/frontend-reuse.md)：前端共享入口与消费者；[交互设计](implementation/interaction-design.md)：任务界面的交互判断 |
| 验证与证据 `verification/` | [通用验证](verification/validation-rules.md)：验证选择、证据和结果状态；[Java 验证](verification/java-verification.md)：受影响的 Java 机制；[前端验证](verification/frontend-verification.md)：页面与终端证据；[项目命令门禁](verification/project-command-rules.md)：命令写入项目权威说明前的验证 |

---
name: ai-workflow
description: 适用条件：所有任务。默认单 Agent、普通反馈。可直接指定多 Agent 协作和反馈详略。不适用条件：没有。允许自动调用：true
---

# 通用任务工作流

理解用户的任务目标与要求，在授权范围内完成工作，用证据判断结果是否满足要求。简单问答根据实际情况完成必要工作后直接回答

## 选择工作模式

默认由一个 Agent 执行，采用普通反馈。用户可随时调整执行方式或反馈详略

### 过程反馈

- 普通反馈，说明关键进展、结果、影响使用的限制和需要用户决定的事项
- 详细反馈，结合实际工作说明时怎么做的、哪些操作使用了专项，依据又是什么。重要取舍、偏差、修正和未验证的部分随进展说明

### Agent协作

用户明确要求多Agent协作或分派子Agent时启用

- 主 Agent 负责用户交互、协调调度、整合与交付，也可以承担分析、实现或验证。将有独立价值的工作交给子Agent
- 使用宿主的子Agent能力，并行处理相互独立的工作。子Agent不自行递归组队，授权、用户决定和跨任务协调交回主Agent
- 派发时说明任务目标、已知信息、允许操作、成功标准、停止和返回条件。返回实际产出、检查结果、限制和剩余问题。独立审查者须直接核对原始要求、实际成果与证据，不能仅依赖转述

## 选择适用的专项

遵守[任务执行要求](references/tasks/task-execution/rules.md)，结合用户要求、项目约定和实际操作，从[专项目录](references/tasks/)选读相应的 `rules.md` 和附属文档。涉及多个主题时组合使用，工作内容变化时补充相应专项

- 开发时按需选用[需求闭环](references/tasks/requirement-closure/rules.md)、[开发方案](references/tasks/development-plan/rules.md)、[编码](references/tasks/coding-standards/rules.md)和[测试验证](references/tasks/testing-and-verification/rules.md)要求，涉及页面时结合[前端设计](references/tasks/frontend-design/rules.md)
- 进行[业务审查](references/tasks/business-review/rules.md)或[代码审查](references/tasks/code-review/rules.md)时，同时对照受审对象适用的专项要求

## 落实工作的要求

制定方案、实施、审查和验收时沿用同一套要求。任务执行必须逐项落实以下要求：

- 制定方案时，明确交付目标，结合实际情况和选择的专项要求确定做法和验收要求
- 方案实施前，对照原始需求，审查执行方案内容是否合理或有没有遗漏的
- 方案实施时，按确定的方案执行，结合实际情况调整。遵守适用的专项要求与项目约定，完成后对实际改动及影响进行全面自审
- 实施完成后，对照原始要求与执行方案，检查实际结果是否满足对应的验收要求
- 任务交付时，输出核心成果、关键查看入口，有缺口时说明未完成事项、影响及继续条件
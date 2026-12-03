# 自有任务工作流

唯一技能入口为[通用任务工作流](ai-workflow/SKILL.md)：确定范围并回查 → 确定方案并回查 → 按方案实施 → 验收结果并回查。每一步使用上一步结论，发现问题回到其产生位置；必要结果及验收结论都成立才算完成。

## 规则如何进入流程

- 文档的[基线与维护方式](ai-workflow/references/common/documents/baseline.md)、[内容设计](ai-workflow/references/common/documents/content-design.md)、[写入要求](ai-workflow/references/common/documents/writing.md)、[使用验收](ai-workflow/references/common/documents/review.md)分别在对应节点使用。
- [专项索引](ai-workflow/references/tasks/index.md)把专业要求直接对应到四个节点；选中相关行，进入节点时读对应章节。专项只补专业判断、动作条件、协议与判据。
- `references/tasks/<专项>/rules.md` 与同目录的内容要求、专业说明和配置一起维护；`scripts/`、`tests/` 提供实际工具及隔离回归。共用规则正文只维护一处。

[包根 AGENTS.md](ai-workflow/AGENTS.md)是入口唯一维护源，脚本从它生成 Codex `AGENTS.md` 与 Claude `CLAUDE.md`，两个入口均读取本包同一份工作流。日常规则修改直接维护 `SKILL.md` 和引用资源；导航文字或安装位置变化时重新生成入口。安装默认只处理 Codex，跨工具分发按[配置要求及工具](ai-workflow/references/tasks/config-codex-sync/rules.md)执行。旧独立配置仓库和独立调度已退役，不保留兼容工作目录或失效权限配置。

## 工具验证

维护工具时运行适用测试；完整回归在本目录运行：

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s ai-workflow/tests -p 'test_*.py'
```

回归使用本地文件、Git及协议夹具，不证明真实宿主或生产环境效果。规则修改还须用实际任务验证节点判断及闭环；文件布局和测试数量不能代替这种检查。系统与插件技能保留提供方契约。后续能力扩展按[工作流维护要求](ai-workflow/references/tasks/workflow-maintenance/rules.md)更新本工作流，不再创建同职责独立技能。

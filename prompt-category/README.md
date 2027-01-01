# Prompt Studio

本地提示词工作台，支持分类与分组、变量填充、按行预览和复制。仅在本机运行，不调用模型

## 快速开始

需要 Node.js 18+、Python 3.10+、Bash 和 `lsof`，无需安装依赖或构建。在 `prompt-category` 目录运行

```sh
./start.sh
```

打开 [提示词工作台](http://127.0.0.1:4173)，新建提示词并输入 `请介绍{{主题}}`。在右侧填入 `太阳系`，预览即可看到 `请介绍太阳系`

统一用 `./start.sh` 管理服务，支持 `status`、`restart`、`stop` 和 `logs`。运行 `npm test` 执行测试

## 数据保存

- 在「工作台理念」中点击「编辑」修改 Markdown，可切换到「预览」检查排版。点击「保存」或按 Cmd/Ctrl + S 写入 [public/principles.md](public/principles.md)，正文不随提示词 JSON 导出
- [data/categories.json](data/categories.json) 保存分类、提示词、编辑模式下的变量值和常用内容。可导出 JSON 备份，导入时追加提示词
- [data/display-scale.json](data/display-scale.json) 保存缩放模式和各屏幕的自定义比例，可通过 Git 同步
- 浏览器本地保存预览变量值、输入框高度、预览时排除的行、主题、分栏宽度和侧栏工具顺序，这些设置不随 JSON 导出
- 工作台会检测其他窗口或外部对提示词、默认值和常用内容的更新。没有未保存修改时自动更新，预览中单独填写的值仍优先使用。复制时若发现当前提示词已变化，请核对更新后的内容再复制。遇到编辑冲突时，先导出 JSON 保留草稿，再重新加载并合并修改

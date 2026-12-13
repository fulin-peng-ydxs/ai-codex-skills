# Vue / Node 项目命令识别

用于维护项目协作入口时识别 Vue / Node 技术栈、命令候选及需记录的项目差异。

## 识别

存在 `package.json` 时，结合 scripts、依赖、engines、入口源码及构建/启动配置识别 Node 组件及其用途，不以 Vue 依赖为必要条件。

当 `package.json` 包含 `vue`、`@vitejs/plugin-vue`、`vue-router`、`pinia`、`nuxt`，存在 Vite Vue 配置，或 `src/` 下存在 Vue 单文件组件时，进一步核对实际构建和应用入口，区分 Vue 应用、工具依赖和示例。

需要读取：

- `package.json` 的 scripts、dependencies、devDependencies。
- 锁文件以确认包管理器：`package-lock.json`、`npm-shrinkwrap.json`、`pnpm-lock.yaml`、`yarn.lock`、`bun.lockb`、`bun.lock`。
- `.nvmrc`、`.node-version`、README 和启动脚本，`package.json` 的 `volta`、`engines`，以及实际使用的构建配置，如 `vite.config.*`、`nuxt.config.*`。

## 命令选择

使用当前组件有效锁文件对应的包管理器。锁文件缺失或存在多个候选时，对照 `packageManager`、工作区配置和 CI 核实。不要因本机工具不同而切换。

按实际项目入口核实以下命令候选：

- 环境：`node --version`
- 包管理器：`npm --version`、`pnpm --version`、`yarn --version` 或 `bun --version`
- **依赖安装使用项目适用命令。** 使用 `npm ci`、`pnpm install --frozen-lockfile`、`yarn install --frozen-lockfile`，或仓库明确写出的安装命令。若安装会重写锁文件或访问私有源，按 [授权与确认](../../../common/execution/behavior-rules.md#授权与确认) 核对授权，未覆盖时再确认。
- 测试：`test`、`test:unit` 或仓库文档指定的测试脚本。
- 构建：`build` 脚本，通常是 `npm run build` 或等价命令。
- 本地启动：优先使用根目录封装脚本；否则根据 `package.json` 的 scripts 和项目说明核实实际启动脚本，并验证端口和清理方式。
- 预览：只有文档会单独推荐生产预览时才验证。

## 技术栈特有记录

Vue / Node 项目补充 `.nvmrc`、`.node-version`、`engines`、`volta` 或 README 中的 Node 要求、包管理器与锁文件策略，以及经验证的开发服务器端口和代理行为。

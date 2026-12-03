# Redis 接入差异

## 实现与依赖

默认服务名后缀为 `-redis`（如 `aiot-admin` → `aiot-redis`）。启动目录为项目 `.codex-mcp/redis-mcp/`：

| 本目录模板 | 项目内相对启动目录的位置 |
| --- | --- |
| [RedisMcpServer.java](templates/redis/RedisMcpServer.java) | `src/main/java/com/gzzn/mcp/redis/RedisMcpServer.java` |
| [run.sh](templates/redis/run.sh) | `run.sh` |

纯 Java、内置 RESP 协议，无第三方 JAR。试编译在启动目录执行：

```bash
javac -encoding UTF-8 -d build/classes src/main/java/com/gzzn/mcp/redis/RedisMcpServer.java
```

## 连接参数

从项目有效的 Redis 配置（常见为 `spring.redis`）读取。服务 `env` 使用：

| 变量 | 取值 |
| --- | --- |
| `REDIS_MCP_HOST` | 已核实的服务器地址 |
| `REDIS_MCP_PORT` | 实际端口，未覆盖时为 `6379` |
| `REDIS_MCP_DATABASE` | 数据库编号，通常为 `0`，须核实 |
| `REDIS_MCP_PASSWORD` | 密码；无密码时显式使用空字符串；`REDIS_MCP_PASSWORD_ENV` 可指定另一密码变量名 |
| `REDIS_MCP_WRITABLE` | 写入开关，初次接入为 `false` |

## 工具与限制

提供 `health_check`（PING/PONG）、`keys`（pattern 与 limit）、`get`（string/hash/list/set 值及 TTL）、`set`（支持 TTL）、`del`、`ttl` 及 `execute_command`。TTL 的 `-1` 表示不过期，`-2` 表示不存在。

SET/DEL 等写操作受写入开关控制，`dry_run` 默认 `true`。`execute_command` 只对模板 `READ_COMMANDS` 中的已知只读命令直接执行；其余命令（含未知命令及 CONFIG 等管理入口）均要求允许写入，且默认只做 dry-run；实际执行还需 `dry_run=false` 和相应操作授权。这样不会因命令未列入旧写命令集合而绕过只读限制。

读取 key 时用业务 pattern 和适当 limit 缩小范围；`keys` 实现使用 KEYS 后截取返回值，limit 不减少服务端扫描成本，不能为接入使用 `*` 扫描全库。

## 故障定位

`ERR AUTH ... without any password configured` 表示配置密码与服务端无密码状态不匹配，核实后使用空字符串；`NOAUTH` 表示服务端要求认证，应补齐正确密码。连接超时核对实际 Redis 地址、端口和服务状态；编译问题核对 JDK 与 `JAVA_HOME`。

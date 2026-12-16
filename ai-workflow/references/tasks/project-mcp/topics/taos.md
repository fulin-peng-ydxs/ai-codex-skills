# TDengine 接入差异

## 实现与依赖

默认服务名后缀为 `-taos-database`（如 `aiot-admin` → `aiot-taos-database`）。使用 RESTful JDBC，无需本地 TDengine 客户端；启动目录为项目 `.codex-mcp/taos-db-mcp/`：

| 接入模板 | 项目内相对启动目录的位置 |
| --- | --- |
| [TaosDbMcpServer.java](../templates/taos/TaosDbMcpServer.java) | `src/main/java/com/gzzn/mcp/taosdb/TaosDbMcpServer.java` |
| [run.sh](../templates/taos/run.sh) | `run.sh` |

启动脚本内置本地 Maven 仓库的依赖路径，默认版本与路径以[启动脚本](../templates/taos/run.sh)的 JAR 定义为准。下表说明覆盖变量及对应依赖；环境变量覆盖优先，实际版本不同时定位对应的运行 JAR（排除 sources/javadoc），按项目兼容性选择，覆盖值写入服务 `env`：

| 覆盖变量 | 对应依赖 |
| --- | --- |
| `TAOS_JDBC_JAR` | `com.taosdata.jdbc:taos-jdbcdriver` |
| `HTTPCLIENT_JAR` | `org.apache.httpcomponents:httpclient` |
| `HTTPCORE_JAR` | `org.apache.httpcomponents:httpcore` |
| `COMMONS_LOGGING_JAR` | `commons-logging:commons-logging` |
| `COMMONS_CODEC_JAR` | `commons-codec:commons-codec` |
| `FASTJSON_JAR` | `com.alibaba:fastjson` |
| `GUAVA_JAR` | `com.google.guava:guava` |
| `JAVA_WEBSOCKET_JAR` | `org.java-websocket:Java-WebSocket` |

试编译在启动目录执行，`TAOS_JDBC_JAR` 须为已核实路径；运行时仍需表中完整依赖：

```bash
javac -encoding UTF-8 -cp "$TAOS_JDBC_JAR" -d build/classes src/main/java/com/gzzn/mcp/taosdb/TaosDbMcpServer.java
```

## 连接参数

从项目有效的 `jdbc:TAOS-RS://<host>:<port>/<database>` 及对应用户名、密码读取。服务 `env` 使用：

| 变量 | 取值 |
| --- | --- |
| `TAOS_MCP_HOST` | 已核实的服务器地址 |
| `TAOS_MCP_PORT` | 实际 RESTful 端口，通常为 `6041`，映射端口以项目配置为准 |
| `TAOS_MCP_DATABASE` | 默认数据库 |
| `TAOS_MCP_USER` | 连接用户 |
| `TAOS_MCP_PASSWORD` | 密码；`TAOS_MCP_PASSWORD_ENV` 可指定另一密码变量名 |
| `TAOS_MCP_WRITABLE` | 写入开关，初次接入为 `false` |

## 工具与限制

提供 `health_check`、`list_tables`（含子表）、`describe_table`（含 TAG 标识）、`query_sql`（SELECT/WITH，追加 LIMIT）及 `execute_sql`。写入只允许 INSERT，`dry_run` 默认 `true`；不支持 UPDATE/DELETE，不因接入放宽追加写入限制。

## 故障定位

`NoClassDefFoundError` 或缺少 JAR 时逐项检查依赖表和有效类路径；本地完全缺失时检查项目 `pom.xml` 是否引入 `com.taosdata.jdbc:taos-jdbcdriver`，在依赖获取授权内执行 `mvn dependency:resolve`。连接超时核对实际 RESTful 地址、映射端口和服务状态，不将 JDBC 服务端口当作 RESTful 端口。

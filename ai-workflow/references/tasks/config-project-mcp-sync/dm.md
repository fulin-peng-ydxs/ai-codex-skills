# DM 接入差异

## 实现与依赖

默认服务名后缀为 `-dm-database`（如 `aiot-admin` → `aiot-dm-database`）。启动目录为项目 `.codex-mcp/dm-db-mcp/`：

| 本目录模板 | 项目内相对启动目录的位置 |
| --- | --- |
| [DmDbMcpServer.java](templates/dm/DmDbMcpServer.java) | `src/main/java/com/gzzn/mcp/dmdb/DmDbMcpServer.java` |
| [run.sh](templates/dm/run.sh) | `run.sh` |

依赖达梦 JDBC 驱动。`DM_JDBC_JAR` 显式值优先；否则启动脚本从本地 Maven 仓库查找 `dm8-jdbc-*.jar` 或 `DmJdbcDriver*.jar`，排除 sources/javadoc 后按版本排序取最高版本。核实选中版本与项目兼容，固定版本时把绝对路径写入服务 `env.DM_JDBC_JAR`。

试编译在启动目录执行，`DM_JDBC_JAR` 须为已核实路径：

```bash
javac -encoding UTF-8 -cp "$DM_JDBC_JAR" -d build/classes src/main/java/com/gzzn/mcp/dmdb/DmDbMcpServer.java
```

## 连接参数

从项目有效的 `jdbc:dm://<host>:<port>/<schema>` 及对应用户名、密码读取，不能从不同数据源拼接。服务 `env` 使用：

| 变量 | 取值 |
| --- | --- |
| `DM_MCP_HOST` | 已核实的服务器地址 |
| `DM_MCP_PORT` | 实际端口，未覆盖时为 `5236` |
| `DM_MCP_SCHEMA` | 实际模式，通常与用户名一致，须核实 |
| `DM_MCP_USER` | 连接用户 |
| `DM_PASSWORD` | 密码；`DM_MCP_PASSWORD_ENV` 可指定另一密码变量名 |
| `DM_MCP_WRITABLE` | 写入开关，初次接入为 `false` |
| `DM_JDBC_JAR` | 已定位的 JDBC 驱动绝对路径 |

## 工具与限制

提供 `health_check`、`list_tables`（表/视图）、`describe_table`（字段、类型、可空、备注）、`query_sql` 和 `execute_sql`。

查询默认允许 SELECT/WITH，单次默认 200 行、上限默认 1000 行；写操作支持 INSERT/UPDATE/DELETE，`dry_run` 默认 `true`。UPDATE/DELETE 默认要求 WHERE，受影响行数超过 1000 时回滚。保留 `DM_MCP_MAX_QUERY_ROWS`、`DM_MCP_MAX_AFFECTED_ROWS`、`DM_MCP_REQUIRE_WHERE`、`DM_MCP_ALLOWED_QUERY_TYPES`、`DM_MCP_ALLOWED_WRITE_TYPES` 和 `DM_MCP_FORBIDDEN_SQL_KEYWORDS` 的有效配置；默认禁止 CREATE/ALTER/DROP/TRUNCATE/GRANT/REVOKE/MERGE/CALL/EXEC/COMMENT，不因接入放宽策略。

## 故障定位

找不到驱动时检查项目 `pom.xml` 中的 `com.dm:dm8-jdbc` 或 `com.dameng:Dm8JdbcDriver`，在依赖获取授权内执行 `mvn dependency:resolve`，或使用已有驱动绝对路径。连接超时核对实际 DM 地址与端口；认证或模式访问失败核对同一数据源的用户、密码和模式权限。`health_check` 返回已连接但 `SET SCHEMA` 失败时，不算目标模式健康通过。

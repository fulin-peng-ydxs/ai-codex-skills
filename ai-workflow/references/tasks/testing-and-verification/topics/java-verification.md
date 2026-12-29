# Java 验证

- **运行配置**：核实组件实际使用的配置值及生效的实现，涉及开关时验证开关两侧的行为
- **请求处理**：验证完整 HTTP 入口时，向实际监听的服务发请求，确认请求经过预期的鉴权、校验和业务处理，核实响应及数据变化
- **Spring 代理**：从容器管理的实际业务入口验证事务和异步行为，避免遗漏[同类内部调用绕过代理](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html)的问题
- **数据库**：在支持目标方言和约束的数据库上验证实际 SQL 或 Mapper，写入后独立核实持久化结果
- **事务回滚**：确认失败前已有写入，事务结束后从事务外核实应回滚的写入均未保留。[真实 HTTP 请求产生的服务端写入](https://docs.spring.io/spring-boot/reference/testing/spring-boot-applications.html)须单独隔离或清理并核实
- **后台任务**：按任务标识核实最终状态和实际产出。涉及重试或消息重投时，确认已完成的操作不会重复生效

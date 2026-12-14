# Java 验证

根据改动影响的机制，判断需要验证编译、容器装配、请求处理还是实际运行的产物。

## 编译与运行

| 受影响的部分 | 验证要求 |
| --- | --- |
| Java 源码、模块依赖、注解处理 | 编译受影响模块，包含相关测试代码、生成代码及引用公共类型的模块。已有测试包含相应编译步骤时可直接使用 |
| JDK、依赖、打包与类加载 | 核对编译目标、运行时版本和依赖。从实际产物验证受影响的类路径、资源、SPI 发现或启动过程 |
| SQL、Mapper XML 与实体 | 执行受影响的 SQL 分支，核对参数绑定、字段和结果映射及数据库约束 |
| Maven Failsafe 集成测试 | 通过项目入口完成 [verify 阶段的结果判定](https://maven.apache.org/surefire/maven-failsafe-plugin/)和已配置的环境清理。仅完成 integration-test 不能判定通过 |

## Spring 容器与代理

配置、扫描或条件装配变化时，核对相应环境下加载的 Bean 和实际绑定值。绑定规则变化时覆盖缺失和非法值，启动过程变化时确认服务能否就绪。

事务和异步行为通过容器中的实际调用路径验证，检查提交、回滚、异常和异步结果。直接实例化对象无法证明代理生效，采用默认的[事务代理](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html)时，同类内部调用不会经过代理。

## 请求处理与真实 HTTP

- 请求映射、参数绑定、序列化、校验分组、过滤器顺序和异常响应，要经过相应请求处理链。Spring MVC 可用包含实际配置的 [MockMvc](https://docs.spring.io/spring-framework/reference/testing/mockmvc/overview.html)，直接调用 Controller 方法无法覆盖这些环节
- 验证监听、网络或真实 Web 容器行为时，检查服务启动和目标端口，按预期核实启动失败或发送真实 HTTP 请求。`@SpringBootTest` 默认不启动监听端口。仅在端口值不影响目标时使用 [RANDOM_PORT](https://docs.spring.io/spring-boot/api/java/org/springframework/boot/test/context/SpringBootTest.WebEnvironment.html)
- 真实 HTTP 请求产生的服务端写入不会随测试方法的事务自动回滚。按 [Spring Boot 测试说明](https://docs.spring.io/spring-boot/reference/testing/spring-boot-applications.html)核实测试数据的隔离或清理结果

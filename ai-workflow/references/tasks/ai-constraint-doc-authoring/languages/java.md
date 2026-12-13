# Java 项目命令识别

用于维护项目协作入口时识别 Java 技术栈、命令候选及需记录的项目差异。

## 识别

以下文件或结构用于发现候选组件，Gradle 项目还要核实 JVM 插件或 Java/Kotlin 源码：`pom.xml`、`build.gradle`、`build.gradle.kts`、`settings.gradle`、`settings.gradle.kts`、`mvnw`、`gradlew`，或 `src/main` 下存在 Java/Kotlin 源码。

需要读取：

- Maven `pom.xml`：确认 Java 版本、插件、Spring Boot、模块和测试设置。
- Gradle 构建文件：确认 toolchain、插件、任务和 wrapper。
- `.java-version`、`.sdkmanrc`、Docker 文件、README 和启动脚本。

## 命令选择

优先使用 Maven wrapper（`./mvnw`）或 Gradle wrapper（`./gradlew`）。项目要求使用 wrapper 时不得绕过。没有此要求且 wrapper 缺失或不可用时，可依据构建配置、CI 或项目说明核实全局 `mvn` 或 `gradle` 的适用版本和命令。

按实际项目入口核实以下命令候选：

- 环境：`java -version`
- 构建工具：`./mvnw -version`、`mvn -version`、`./gradlew --version` 或 `gradle --version`
- 测试：`./mvnw test` 或 `./gradlew test`
- 构建：按项目惯例使用 `./mvnw package`、`./mvnw verify` 或 `./gradlew build`
- 本地启动：只有构建文件或文档确认后，才写 `./mvnw spring-boot:run`、`./gradlew bootRun`、生成 jar 命令或仓库脚本。

## 技术栈特有记录

Java 项目补充仓库声明的 JDK 要求、Maven/Gradle wrapper 使用规则，以及经验证的服务 profile、端口与生命周期配置。

除非仓库确实同时支持 Maven 和 Gradle，否则不要在文档中混写两套命令。

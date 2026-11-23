# Ella 源码审计与优化改造建议

> **用途：** 交给 Trae 按优先级实施的工程改造任务书\
> **审计仓库：** https://github.com/likaiku/ella\
> **审计分支：** `main`\
> **审计基线 Tree SHA：** `c94ba29bb549ec5364228cdabb427b7a3e6f3cbd`\
> **审计日期：** 2026-11-23\
> **审计方式：** GitHub 源码静态审查、目录与依赖检查、关键实现文件阅读\
> **重要限制：** 本次没有在真实运行环境执行
> `pnpm test`、`pnpm check`、E2E、压力测试或安全扫描。文中"建议验证"均需
> Trae 在本地完成后回填结果。

------------------------------------------------------------------------

## 1. 审计结论

Ella 当前已经具备较完整的 Agent 产品工程底座，不应按"从零搭建
Agent"处理，也不建议让 Trae 大规模替换现有 Runtime。

从源码结构可确认，项目包含：

-   多应用：API、Worker、Web、Desktop、Mobile、官网。
-   核心包：`core`、`adapters`、`contracts`、`db`、`auth`、`memory`、`logging`、`testkit`。
-   Agent Runtime：基于 `@earendil-works/pi-agent-core` /
    `@earendil-works/pi-ai` 的 Pi Runtime 适配层。
-   工具体系：内置工具、延迟加载工具目录、`find_tool` / `use_tool`、MCP
    与外部连接器。
-   多 Agent：后台 Helper/Subagent，支持独立
    Thread、Task、Run、结果回传和并发上限。
-   Computer Runtime：多种沙箱/计算机 Provider，包含
    Docker、E2B、Daytona、Kubernetes、Incus、云桌面等适配。
-   Memory：独立 Memory 包及多个外部 Memory Provider。
-   工程质量：Biome、TypeScript、Vitest、Turbo、CI
    工作流、集成测试、E2E、Eval、性能测试入口。

本次递归目录检查得到 **6,170 个 Git 跟踪文件**，其中约 **2,205
个路径符合测试文件命名特征**。这只是文件数量统计，不代表测试覆盖率或测试全部通过。

### 总体判断

项目当前主要矛盾不是缺少框架，而是系统能力已经比较丰富，后续应优先加强：

1.  **Agent
    执行成本与失控保护**：默认工具调用次数不设上限，需要建立明确的生产预算。
2.  **Telemetry 内容采集的数据安全**：开启内容采集时会把工具参数 JSON
    写入 Span，需要做字段级脱敏和白名单。
3.  **Runtime / API 关键文件复杂度**：核心执行器和 API Composition Root
    文件较大，后续维护成本高。
4.  **多 Agent 的资源治理**：现有并发数量限制较好，但仍应补齐
    Token、费用、执行时长、递归深度、失败重试等统一预算。
5.  **企业级多模态评估闭环**：已有图像、语音、Computer、工具和 Eval
    能力，需要进一步建立跨模态端到端质量指标。
6.  **安全验证自动化**：重点覆盖 MCP SSRF、工具权限、沙箱边界、跨 Space
    数据隔离、遥测脱敏。

**不建议：** 把 Pi Runtime 整体迁移到
LangGraph，或为了"架构升级"引入第二套通用 Agent
Runtime。当前已经存在可运行的 Agent Runtime、持久化 Run
Executor、Checkpoint、工具调用和后台 Subagent 机制。若后续需要可视化 DAG
/ 长流程编排，可在明确的业务边界上做独立评估，而不是替换全部对话执行链。

------------------------------------------------------------------------

## 2. 审计范围与证据

### 2.1 已重点检查的源码

  ---------------------------------------------------------------------------------------------------------
  子系统                              重点文件
  ----------------------------------- ---------------------------------------------------------------------
  Runtime                             `packages/adapters/src/runtime/pi/pi-runtime.ts`

  Runtime 流式传输                    `packages/adapters/src/runtime/pi/stream/pi-runtime-stream.ts`

  Runtime 工具调度                    `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`

  工具目录                            `packages/adapters/src/tools/builtin-tool-bridge.ts`

  Skill                               `packages/adapters/src/tools/skill-tools.ts`

  Context / Token 管理                `packages/adapters/src/runtime/context/runtime-context.ts`

  多模态上下文裁剪                    `packages/adapters/src/runtime/context/context-pruning.ts`

  Telemetry                           `packages/adapters/src/runtime/pi/usage/pi-telemetry.ts`

  后台 Subagent                       `packages/adapters/src/tasks/background-helpers.ts`

  Run Executor                        `packages/adapters/src/runs/executor/executor.ts`

  API Composition Root                `apps/api/src/app.ts`

  API Router                          `apps/api/src/router.ts`

  MCP 管理与校验                      `apps/api/src/integrations/mcp-servers.ts`

  Computer 控制                       `apps/api/src/computers/computer-control.ts`

  Docker Sandbox                      `packages/adapters/src/providers/computer/docker/docker-sandbox.ts`

  Web SSRF 防护                       `packages/adapters/src/web/web-ssrf.ts`

  Egress 域名策略                     `packages/core/src/primitives/egress.ts`

  DB Schema                           `packages/db/prisma/schema.prisma`

  工程入口                            根目录 `package.json`、`pnpm-workspace.yaml`、`turbo.json`、CI
                                      Workflow
  ---------------------------------------------------------------------------------------------------------

### 2.2 关键代码入口链接

-   [Pi Agent
    Runtime](https://github.com/likaiku/ella/blob/main/packages/adapters/src/runtime/pi/pi-runtime.ts)
-   [Runtime Tool
    Adapter](https://github.com/likaiku/ella/blob/main/packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts)
-   [Runtime Context
    Policy](https://github.com/likaiku/ella/blob/main/packages/adapters/src/runtime/context/runtime-context.ts)
-   [Background
    Helpers](https://github.com/likaiku/ella/blob/main/packages/adapters/src/tasks/background-helpers.ts)
-   [Run
    Executor](https://github.com/likaiku/ella/blob/main/packages/adapters/src/runs/executor/executor.ts)
-   [API App
    Bootstrap](https://github.com/likaiku/ella/blob/main/apps/api/src/app.ts)
-   [MCP Server
    Policy](https://github.com/likaiku/ella/blob/main/apps/api/src/integrations/mcp-servers.ts)
-   [Docker Sandbox
    Provider](https://github.com/likaiku/ella/blob/main/packages/adapters/src/providers/computer/docker/docker-sandbox.ts)
-   [Web SSRF
    Guard](https://github.com/likaiku/ella/blob/main/packages/adapters/src/web/web-ssrf.ts)

------------------------------------------------------------------------

## 3. 问题清单与优先级

优先级定义：

-   **P0：** 已确认的高危安全/数据完整性问题，立即处理。
-   **P1：** 企业级生产稳定性、成本、安全治理的重要缺口，优先处理。
-   **P2：** 可维护性、性能、可观测性与测试体系优化。
-   **P3：** 体验、开发效率和长期架构演进。

本次静态审查没有确认需要直接定为 P0 的漏洞。以下 P1
项目属于应优先完善的生产防护，不等同于已经发生故障。

### 3.1 P1：为 Agent 工具调用建立默认预算，避免无限执行

**证据：**

`packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`

-   第 58 行：`toolCallBudgetsByRun` 采用进程内 Map 保存有上限的 Run
    预算。
-   第 66-73 行：`MAX_TOOL_CALLS_PER_TURN` 未配置、为空或设置为 `0`
    时，表示无限制。
-   第 919-934 行：只有 `limit > 0` 时才把预算写入 Map。
-   第 947-970 行：达到预算后停止继续发起工具调用。

**问题判断：**

代码已经有工具调用熔断机制，这是正确方向。但默认值为无限制，意味着自托管部署如果没有主动配置环境变量，模型可能在工具循环、错误恢复、重复执行或复杂任务中持续消耗模型调用、外部
API、沙箱资源。

单纯限制"工具调用次数"也不足以完整控制成本：一次工具可能运行很久、返回大量内容，Subagent
还会产生独立的模型调用和工具执行。

**改造要求：**

1.  为生产部署提供非零的默认工具调用预算；自托管用户仍可显式调整，但不能让"忘记配置"自动等于无限制。
2.  将预算拆分为：
    -   单 Run 最大工具调用次数；
    -   单 Run 最大模型调用次数；
    -   单 Run 最大输入/输出 Token；
    -   单 Run 最大执行时长；
    -   单 Run 最大 Subagent 数量与总 Subagent 深度；
    -   单 Run 最大沙箱命令时长 / 总沙箱用量。
3.  预算耗尽时写入结构化终止原因，例如
    `TOOL_BUDGET_EXCEEDED`、`TOKEN_BUDGET_EXCEEDED`，而不是只返回普通文本。
4.  所有预算都必须在 Resume / Checkpoint
    恢复时正确继承，不能通过暂停、重试、Helper 派生绕过。
5.  在 Space / Organization 维度增加并发 Run 与费用限额，防止多个 Run
    并行放大消耗。
6.  对预算拒绝、熔断、恢复行为补充单元测试和集成测试。

**验收标准：**

-   未设置环境变量时，生产配置仍有明确的非零安全预算。
-   Run 暂停、恢复、Worker 切换后预算不会重置。
-   并发工具调用达到上限时不会超额启动。
-   Subagent 的模型调用和工具调用纳入父任务或组织级总预算。
-   用户可在 Activity / Run 详情中看到具体的预算终止原因。

### 3.2 P1：Telemetry 内容采集必须增加字段级脱敏

**证据：**

`packages/adapters/src/runtime/pi/usage/pi-telemetry.ts`

-   第 57-69 行：`recordPiTelemetryContent()` 在
    `OTEL_CAPTURE_CONTENT === "true"` 时，对传入内容执行
    `JSON.stringify` 并写入 Span Attributes。
-   `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts` 第
    516-535 行：工具执行路径记录 `pi.agent.tool.arguments`，其中 `args`
    是工具参数对象。

**问题判断：**

内容采集通过环境变量显式开启，默认关闭，这一点是合理的。但采集函数本身没有体现统一的字段级白名单/脱敏流程。工具参数可能包含用户输入、文件路径、业务数据、连接器参数或其他敏感字段。若把完整参数序列化到
OTLP 后端，数据会扩散到日志/Tracing 的存储、检索、备份和访问控制体系。

不能只依赖工具调用前某几个字段的局部脱敏，因为新增工具时容易遗漏。

**改造要求：**

1.  增加统一的 `sanitizeTelemetryPayload()`，在写入 Span 前执行。
2.  默认只采集结构化元数据：工具名、参数字段名、参数大小、结果大小、耗时、成功/失败、错误码。
3.  对
    `password`、`token`、`secret`、`authorization`、`cookie`、`apiKey`、`credential`、`headers`
    等敏感键递归脱敏。
4.  默认不采集完整文本、图片、音频、文件内容、模型
    Prompt、模型原始响应。
5.  若确实需要内容采样，必须增加独立配置、环境级保护、保留期限、权限控制和审计记录。
6.  增加测试：嵌套对象、数组、大小写变体、Authorization Header、MCP
    参数、工具错误信息都不能泄露凭证。
7.  不要把原始 Secret 写入异常消息或 Span Event。

**验收标准：**

-   `OTEL_CAPTURE_CONTENT=true` 也不能采集明文凭证。
-   普通 Trace 可完成 Run / Tool 的定位、耗时、错误归因。
-   内容采集配置与脱敏策略有文档说明和自动化测试。

### 3.3 P1：多 Agent 需要统一的成本、深度和生命周期预算

**现状与证据：**

`packages/adapters/src/tasks/background-helpers.ts`

-   第 43 行：Helper 结果长度上限为 12,000 字符。
-   第 94 行起：创建后台 Helper。
-   第 133-152 行：在事务内锁定 Group / Thread / Bot，再统计该 Bot
    正在运行的 Helper，并执行并发上限检查。
-   第 170-200 行：Helper 创建独立 Thread、Task、Run，并保存
    `delegatedFromRunId`。
-   `packages/adapters/src/runtime/pi/tools/pi-runtime-subagent.ts` 第 3
    行：`MAX_PARALLEL_SUBAGENTS = 4`。

**优点：**

当前不是简单地在主 Agent 进程里 `Promise.all()` 执行几个临时任务，而是把
Helper 建模为独立的持久化 Run；有自己的 Thread / Task / Run，带来源 Run
ID，且在创建时通过数据库事务锁定 Bot
并控制并发。这种设计有利于重启恢复、任务可追踪和并发约束，应保留。

**需要补齐：**

1.  增加最大委派深度，避免 Helper 再委派 Helper 形成多层任务树。
2.  增加父子任务总 Token / 费用 / 时间预算，不能只控制同时运行数量。
3.  增加 Helper 超时、取消传播、父任务取消后的策略、孤儿任务回收策略。
4.  明确 Helper
    失败重试策略，区分可重试错误与不可重试错误，并保证重试幂等。
5.  在 Run 详情展示父子关系、各 Helper
    的模型、耗时、Token、费用、状态和失败原因。
6.  为"同时启动多个 Helper""达到并发上限""父 Run 结束""Worker
    重启""重复请求"补齐测试。

**验收标准：**

-   同一 Bot 的 Helper 并发上限始终有效。
-   父 Run 与子 Run 的取消、失败、重试状态可解释且可追踪。
-   Helper 不会无限递归委派。
-   父任务可以查询完整的子任务树与聚合资源消耗。

### 3.4 P2：拆分 Pi Runtime 的职责，降低单文件修改风险

**证据：**

-   `packages/adapters/src/runtime/pi/pi-runtime.ts`：约 1,390 行。
-   `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`：约
    1,012 行。
-   `packages/adapters/src/runtime/context/runtime-context.ts`：约 840
    行。
-   `packages/adapters/src/providers/computer/docker/docker-sandbox.ts`：约
    860 行。

**问题判断：**

这些文件承载了多个变化速度不同的职责。尤其 `pi-runtime.ts`
同时涉及模型选择、消息历史、工具执行、流式事件、Checkpoint、恢复、Computer
Mode、预算与错误终止；`pi-runtime-tools.ts`
同时涉及工具适配、参数归一化、调用预算、Activity、审批与执行桥接。

这不意味着代码实现错误，但会增加修改时的认知负担、回归风险和冲突概率。

**改造要求：**

优先按职责抽取，不要改变现有公开接口和行为：

-   `runtime/pi/run-lifecycle.ts`：Run 启动、Abort、结束、资源清理。
-   `runtime/pi/turn-orchestrator.ts`：Turn
    生命周期、模型调用循环、继续生成与终止判定。
-   `runtime/pi/checkpoint.ts`：Checkpoint
    创建、恢复、未完成工具调用处理。
-   `runtime/pi/computer-mode.ts`：保留现有 Computer Mode 逻辑，逐步从
    Runtime 主文件剥离。
-   `runtime/pi/tools/tool-adapter.ts`：ConnectorTool 到 AgentTool
    的转换。
-   `runtime/pi/tools/tool-budget.ts`：预算解析、统计、恢复和释放。
-   `runtime/pi/tools/tool-activity.ts`：Activity 描述和展示事件。
-   `runtime/context/context-projection-cache.ts`：Context Projection
    缓存及容量策略。

拆分过程中： 1. 先补行为特征测试，再移动代码。 2. 不要同时重写业务逻辑。
3. 避免循环依赖，依赖方向保持
`adapter-kit/contracts -> core -> adapters -> apps`
的边界约束（以项目实际依赖规则为准）。 4.
每次抽取后运行对应包测试、TypeScript Check 和全量检查。

**验收标准：**

-   对外 `AgentRuntime` 行为和事件协议不变。
-   Checkpoint / Resume / Abort / Tool Pause / Computer Mode
    的测试全部通过。
-   抽取后单个文件职责清晰，避免出现一个新的"万能 orchestrator"。

### 3.5 P2：拆分 API Composition Root，保持应用装配可读

**证据：**

-   `apps/api/src/app.ts`：约 1,478 行。
-   `apps/api/src/router.ts`：约 212 行，已经把业务路由拆分到独立模块。

**问题判断：**

Router 本身已有模块化，但 `app.ts` 作为 Composition Root 同时处理大量
Provider 初始化、服务装配、后台任务启动、HTTP
Middleware、路由挂载、关闭流程。Composition Root
可以集中装配，但不应让初始化、生命周期和 HTTP 细节持续堆在同一个文件里。

**改造要求：**

按"装配函数"拆分，不要把业务逻辑搬进新的全局容器：

-   `app/create-infrastructure.ts`：DB、Pool、Secret
    Store、Logger、Realtime。
-   `app/create-agent-services.ts`：Runtime、Run
    Executor、Sandbox、Memory、Connector。
-   `app/create-background-services.ts`：Worker / Scheduler / Sweep /
    Messaging 启动与关闭。
-   `app/mount-http.ts`：Middleware、HTTP Routes、RPC Handler。
-   `app/lifecycle.ts`：Shutdown、Drain、资源释放。

保持 `createApp()`
作为唯一公开装配入口。依赖通过显式参数传入，避免隐式全局单例。

**验收标准：**

-   API 启动顺序、关闭顺序和测试覆盖不变。
-   关键资源只初始化一次、只关闭一次。
-   启动失败时已创建的资源能够按逆序释放。
-   不引入隐式服务定位器。

### 3.6 P2：补充跨模态 Eval 与线上质量指标

**现状：**

源码中存在图像上下文处理、语音 Provider、Media Provider、Computer
Runtime、工具执行与 Eval / Testkit
入口。`runtime/context/context-pruning.ts`
已对过期页面状态和截图做上下文裁剪；`runtime/context/runtime-context.ts`
有 Token 估算、历史压缩和 Context Policy；根 `package.json` 提供
`test:evals`、`test:computer-replay`、`test:computer`、`test:flows`、`perf:web-chat`
等入口。

**问题判断：**

基础能力和测试入口存在，但本次没有执行
Eval，也没有确认所有多模态链路已有统一质量门槛。多模态 Agent
的质量不能只看文本回复是否正确，还要覆盖图像理解、音频转写、语音响应、Computer
操作成功率、工具参数正确率和跨模态上下文保留情况。

**改造要求：**

建立统一 Eval 数据结构，至少包含：

-   `taskId`、`scenario`、`modality`、`model/provider`、`toolsetVersion`、`promptVersion`；
-   预期行为、实际行为、关键断言、失败分类；
-   Token、模型调用数、工具调用数、耗时、费用；
-   是否需要人工确认、是否触发审批、是否发生重试；
-   数据集版本、评估器版本和运行环境。

建立以下评估套件：

1.  文本对话与长上下文记忆。
2.  图片输入、图片理解和图像生成结果引用。
3.  语音输入、转写、打断、TTS 输出。
4.  Browser / Computer 多步任务。
5.  MCP 工具成功、失败、超时、重试和权限拒绝。
6.  Multi-Agent 任务拆分、汇总、失败恢复。
7.  恶意 Prompt / 工具输出注入与数据外泄。
8.  多租户隔离和权限边界。

把关键 Eval 纳入 CI 的轻量门禁，完整评估放入 Nightly / Release
Pipeline。

**验收标准：**

-   每次 Runtime / Prompt / Tool 升级都能比较基线与当前结果。
-   失败有稳定分类，不只记录一个最终 pass/fail。
-   线上质量指标与离线 Eval 使用相同的核心指标定义。

### 3.7 P2：为 MCP / Connector 增加持续安全回归

**现状与优点：**

`apps/api/src/integrations/mcp-servers.ts`：

-   第 91-94 行：私有 MCP Endpoint 必须由部署配置显式允许。
-   第 103-120 行：stdio MCP Server
    受部署开关、命令白名单和管理员权限限制。
-   第 123-137 行：远程 Endpoint 通过 `assertSafeRemoteUrl()`
    校验，并拒绝把凭证直接放在 Endpoint URL 中。

`packages/adapters/src/web/web-ssrf.ts` 有 DNS
解析、请求超时、响应大小限制、重定向限制和 AbortSignal 控制；Docker
Sandbox 对成功响应与错误响应分别设置大小上限和读取超时。

**建议：**

保留现有安全策略，增加端到端安全测试，避免后续 Provider
增加时绕过公共安全边界：

1.  DNS Rebinding：解析后 IP
    与实际连接目标必须一致，重定向每一跳重新验证。
2.  IPv4 / IPv6 私网、Loopback、Link-local、保留地址和 IPv4-mapped
    IPv6。
3.  HTTP 重定向到私网、非 HTTP 协议、URL 编码绕过。
4.  MCP stdio 命令白名单边界、参数注入和环境变量泄露。
5.  MCP Tool Assignment 的 Space / Bot / Tool 级权限组合。
6.  工具返回内容中的 Prompt Injection，不得自动提升权限或绕过审批。
7.  远程连接器异常响应、超大 Body、慢速 Body、超时和取消。

**验收标准：**

-   SSRF 安全逻辑由公共模块统一执行，新增 Provider 不允许自己绕过。
-   恶意重定向、私网地址、超大响应、慢响应均有测试。
-   安全拒绝事件有审计记录，但不记录明文凭证。

### 3.8 P2：完善数据库与多租户隔离自动化检查

**证据：**

-   `apps/api/src/app.ts` 第 250-252
    行说明启动后台任务跨租户运行，请求按路由进入 tenant/system 上下文。
-   `apps/api/src/app.ts` 第 330 行执行 Row Security
    检查并在发现问题时记录 Warning。
-   `packages/db/prisma/schema.prisma` 中多处实体通过
    `spaceId`、`userId`、Membership 关系建模。
-   API / Adapter 存在大量 `.postgres.test.ts` 测试。

**改造要求：**

1.  将 Row Security Warning 纳入部署健康检查或 Release
    Gate，生产环境不应只依赖启动日志提醒。
2.  为核心租户表维护 RLS
    策略清单：表名、租户键、策略、例外访问路径、测试用例。
3.  测试跨 Space 读、写、更新、删除、关联查询、批量操作、导入导出。
4.  测试 `runAsSystem`
    只在明确的系统任务/系统路由中使用，避免普通业务路径误入 System
    Context。
5.  检查缓存 Key 是否包含足够的租户和用户作用域；尤其
    Memory、Context、Connector、Provider Catalog、Artifact。
6.  对异步 Job 验证租户上下文是从持久化 Run / Job 重新建立，而不是依赖
    API 请求的 AsyncLocalStorage 上下文。

**验收标准：**

-   关键表的 RLS 策略有自动化测试和部署检查。
-   跨 Space 的负向测试全部通过。
-   后台任务在 Worker 重启、重试和重新领取后仍使用正确租户上下文。

------------------------------------------------------------------------

## 4. 应当保留的现有设计

以下实现有明确价值，不要让 Trae 为了"重构"而删除。

### 4.1 Pi Runtime 适配层

`packages/adapters/src/runtime/pi/pi-runtime.ts` 通过 `AgentRuntime`
接口对接 Pi Agent，具备流式事件、Abort、模型回退、工具执行、Checkpoint /
Resume、Computer Mode 和 Context Policy。

建议做职责拆分和预算增强，不要直接换掉 Runtime。

### 4.2 工具延迟发现机制

`packages/adapters/src/tools/builtin-tool-bridge.ts`
将常用工具和延迟工具分开；未全部暴露给模型的工具通过 `find_tool` /
`use_tool` 发现和调用。这有助于降低初始 Tool Schema 数量和上下文成本。

建议增加工具元数据版本、权限摘要和观测指标，不要简单改成一次性把所有工具定义都塞进模型上下文。

### 4.3 持久化后台 Helper

`packages/adapters/src/tasks/background-helpers.ts` 将 Helper 保存为独立
Run，并在事务中执行锁与并发上限判断。保留独立生命周期和恢复能力，继续完善预算与任务树视图。

### 4.4 Context 压缩与多模态裁剪

`packages/adapters/src/runtime/context/runtime-context.ts` 与
`context-pruning.ts` 已经考虑
Token、模型窗口、缓存前缀、过期页面状态和截图数量。不要用简单的"只保留最近
N 条消息"替换这套策略。

### 4.5 Computer / Sandbox Provider 抽象

`packages/adapters/src/providers/computer/` 下有多种 Provider，Docker
Sandbox 对响应 Body、读取时间和文件导出做了边界限制。建议增加统一
Provider Conformance Test，而不是把所有云厂商逻辑写进一个 Provider。

### 4.6 MCP 安全入口

MCP 私网 Endpoint、stdio
命令和管理员权限已有显式校验。新增连接器应复用统一校验逻辑，不能直接在
Provider 内发起未经验证的网络请求。

------------------------------------------------------------------------

## 5. 关于 LangGraph：是否应该引入

本次检查的根目录依赖、`packages/adapters/package.json`、Runtime
实现和文件树中，没有发现 `langgraph` 依赖或 LangGraph 实现目录。

当前项目的多 Agent 机制主要体现为：

-   Pi Agent Runtime 执行单个 Agent 的 Tool Calling Loop；
-   `run_subagent` 创建持久化后台 Helper；
-   Helper 拥有独立 Thread / Task / Run；
-   Run Executor 负责 Run Lease、Checkpoint、恢复、终止与最终状态；
-   Tool / MCP / Computer 等能力作为 Agent Tool 接入。

这已经是一套项目自有的 Agent 执行架构。

**建议决策：**

-   不要把 LangGraph 当成这次审计的必改项。
-   如果产品需要显式
    DAG、条件分支、人工审批节点、长周期状态机、可视化流程版本管理，可单独做一个
    `Workflow Orchestration` 领域模块。
-   先定义 Workflow 与 Agent Run 的边界：Workflow
    管任务状态与节点依赖，Agent Runtime 管单节点中的模型与工具循环。
-   只有当真实需求无法通过现有 Run / Checkpoint / Helper 满足时，再做
    LangGraph
    PoC，对比状态持久化、恢复语义、并发、可观测性、部署复杂度和迁移成本。
-   禁止在没有性能/可靠性对照数据的情况下同时运行两套重复的执行状态机。

------------------------------------------------------------------------

## 6. 推荐实施顺序

### Phase 0：基线与保护

1.  固定审计基线 Commit / Tree SHA。
2.  在本地安装依赖，运行 `pnpm check`、`pnpm lint`、`pnpm test`。
3.  运行 `pnpm test:integration`、`pnpm test:e2e` 中可执行的目标套件。
4.  运行现有 `pnpm test:evals`，保存 JSON / 报告作为改造前基线。
5.  确认 CI 当前实际通过状态。
6.  先不要做目录级大迁移。

### Phase 1：P1 生产护栏

1.  工具调用默认预算和多维 Run Budget。
2.  Telemetry 统一脱敏。
3.  Helper 总预算、委派深度、取消和孤儿回收。
4.  补齐相关单元 / Postgres 集成测试。

### Phase 2：安全与多租户验证

1.  MCP / SSRF 安全回归套件。
2.  工具权限与审批绕过测试。
3.  RLS / Space 隔离测试。
4.  Worker Job 租户上下文恢复测试。

### Phase 3：低风险结构重构

1.  拆分 Pi Runtime。
2.  拆分 Tool Adapter / Tool Budget。
3.  拆分 API Composition Root。
4.  每次只移动一个职责，保持行为不变。

### Phase 4：多模态评估和可观测性

1.  统一 Eval Schema。
2.  建立文本、图像、语音、Computer、MCP、多 Agent 测试集。
3.  线上 Trace 增加 Run / Tool / Model / Helper 关联信息。
4.  建立质量、成本、延迟、失败率仪表盘。

------------------------------------------------------------------------

## 7. 给 Trae 的执行指令

请 Trae 严格按以下要求执行：

1.  先阅读本文件和相关源码，不要直接开始批量修改。
2.  以 `main`
    当前代码为基线，重新确认文件路径和行号；行号可能随分支变化。
3.  先生成实施计划，按 P1、P2 排序，并列出预计修改文件。
4.  **先处理 P1**：工具预算、Telemetry 脱敏、多 Agent 预算与生命周期。
5.  每个改造点先补测试，再改实现；不要只改代码不补测试。
6.  不得删除现有 Checkpoint、Run Lease、工具审批、RLS、MCP SSRF、Sandbox
    限制或 Context Pruning 逻辑。
7.  不要整体迁移 Pi Runtime，不要未经评估引入
    LangGraph，不要顺手升级一批无关依赖。
8.  不要修改数据库
    Schema，除非先说明必要性、迁移兼容策略、回滚策略和数据影响。
9.  不要更改现有 API / Event / Tool 协议，除非先列出兼容方案。
10. 所有新增配置必须有默认值、校验、文档和测试。
11. 完成每个 Phase 后运行相关包测试、TypeScript
    Check、Lint；最终运行完整测试。
12. 发现现有测试失败时，区分"改造前已有失败"和"本次引入回归"，不得通过跳过测试掩盖。
13. 每个 PR / Commit 只处理一个主题，避免一次提交覆盖所有架构变更。
14. 不要自动提交或推送，先输出改造 diff 与测试报告供人工检查。

### Trae 最终交付物

-   `docs/architecture/14-Ella源码审计与优化改造建议.md`（本文件）
-   `docs/architecture/15-Ella优化实施计划.md`
-   `docs/architecture/16-Ella优化验收报告.md`
-   每个 P1 改造的测试报告与关键 Diff 摘要
-   未完成项、风险项和需要人工决策的事项清单

------------------------------------------------------------------------

## 8. 本次审计边界

本报告基于 GitHub `main`
分支可读取源码进行静态审查。由于没有在项目实际运行环境中执行命令，因此：

-   不宣称当前测试全部通过。
-   不宣称已经验证生产环境性能。
-   不把待验证的风险写成已确认漏洞。
-   不凭空假设 LangGraph、RAG、向量数据库或某个多模态模型已经接入。
-   对未深入检查的业务模块，不作"没有问题"的结论。

**最终建议：先补齐运行预算、遥测脱敏、多 Agent
生命周期和安全回归，再做结构重构。Ella
已经有相当多的基础能力，最重要的是让现有系统更可控、更可测、更容易维护，而不是再堆一层新框架。**

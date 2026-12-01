# Workflow V6 Orchestration - Product Requirements Document

## Overview
- **Summary**: 为 Ella 增加可视化、可恢复、可审计的工作流编排能力：定义有向无环图（DAG）工作流，发布不可变版本，执行 Workflow Run，支持 Agent / Tool / Condition / Transform / Delay / Approval / Notification / End 节点、并行与 Join、人工审批、重试、取消、超时、补偿与运行监控。
- **Purpose**: 让用户把“分析 → 并行查询 → 汇总 → 人工审批 → 副作用执行 → 通知”这类多步骤业务流程编排为可恢复、可审计的工作流，而不是靠一段 Prompt 或一次性脚本。
- **Target Users**: 在 Space 内构建与运行业务流程的成员；审批节点的授权审批人；查看运行监控与审计的管理员。

## Goals
- 工作流可创建、校验、发布为不可变 Revision，并启动执行。
- Worker 重启后可从持久状态恢复，不丢失进度、不重复外部副作用。
- 人工审批可暂停并恢复；审批前后重新校验当前权限。
- Agent 节点始终复用现有 Task → Run → Attempt → Pi Runtime，不新建第二套执行器。
- Tool / MCP / Webhook 调用始终走当前授权与 Tool Gate，Workflow 调用不扩大权限。
- 所有 Workflow 数据严格 Workspace / Space 隔离，受 RLS 约束。
- Secret / Token / Credential 不进入 Definition、Revision、Run、Node 输出、Event、日志或前端状态。

## Non-Goals
- 不重写 Pi Agent Runtime，不新增第二套 Agent Runtime、Job Queue、Authorization Engine、Tool Gate 或 Secret Broker。
- 不支持有环图 / 循环（V6 仅无环 DAG；现有 `workflow-graph.ts` 的循环原型不接入）。
- 不把 Workflow 状态塞进 Run 状态，不创建 root Run，不复用 Thread Event 作为 Workflow Event。
- 不实现任意代码执行：Condition 禁止 `eval` / `new Function`，Transform 仅受限 JSON 映射，禁止系统调用。
- 不假定所有外部副作用都可逆：补偿只在业务明确支持时建模，不描述为真正回滚已发生事实。
- 首期不构建复杂灰度策略引擎与画布自动布局（可后续增强）。

## Background & Context
- 仓库已完成 V6 E0 审计与架构决策，见 [adr-workflow-orchestration.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-workflow-orchestration.md)（状态 **Proposed**，带评审门禁）与 [workflow-v6-existing-runtime-audit.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/workflow-v6-existing-runtime-audit.md)（CURRENT 源码审计）。两份文档均已提交（commit `1b561c41a`），是本规格的绑定架构依据。
- 现有可复用资产：Task / Run / Attempt 与 Pi Runtime（[schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma)）、Graphile Worker 与 `JobPublisher`（[wakeup.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/wakeups/wakeup.ts)）、Tool Gate / ExternalEffect / Tool Approval（[run-tool-gate.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/tools/run-tool-gate.ts)）、RLS（[row-security.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/database/row-security.ts)）、Realtime fanout（[event-stream.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/threads/event-stream.ts)）、审计（[audit-events.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/account/audit-events.ts)）。
- 现有 [workflow-graph.ts](file:///Users/likai/Desktop/Ella/ella/packages/core/src/workflows/workflow-graph.ts) 只是支持循环与坐标入口的图算法原型，ADR 明确其“仅作语义参考，不能直接作为 V6 Compiler”。
- schema.prisma 中尚无任何 Workflow 模型（已 grep 确认）。
- 工作树中存在未提交的 V7 Agent（E1/E2）改动与大量无关 BEUI/UI 改动；本次 V6 工作不得触碰、暂存或回退它们。
- ADR 生效条件：“架构与安全评审通过；通过前只允许文档变更，不允许新增 Workflow Prisma Model 或 Migration。” 本规格的 Specify / Plan 阶段仅产文档，不写 schema / migration。

## Functional Requirements
- **FR-1 Definition Schema**: Workflow Definition 含 `schemaVersion`、稳定 `nodeKey` 节点、边、可选 input/output Schema；节点身份不依赖画布坐标或数组下标。
- **FR-2 Graph Validation & Compiler**: 发布前校验 schema、引用、类型、尺寸、深度、环（拒绝有环）、可达性、Bot/Space 归属、连接器与工具可用性；计算 Canonical Graph 与稳定 Digest。
- **FR-3 Revision**: 发布产生不可变 Workflow Revision（绑定 Version ID + Digest）；旧 Revision 可查但不可改。若仓库已有通用版本体系则复用，否则新增最小模型。
- **FR-4 Workflow Run**: 启动产生 WorkflowExecution，绑定 Revision 与 Digest；状态机 `PENDING/RUNNING/WAITING_APPROVAL/WAITING_RETRY/COMPLETED/FAILED/CANCELLED/TIMED_OUT`，由服务端 Domain Service 控制迁移。
- **FR-5 Node Execution**: 每个节点一次逻辑执行记录，状态 `PENDING/READY/RUNNING/WAITING/SUCCEEDED/FAILED/SKIPPED/CANCELLED`；持久化输入输出引用、已完成节点、重试次数、错误码、下次调度时间、幂等键。
- **FR-6 Node Executors**: 统一 `validate(config)` + `execute(context, config)` 契约；上下文含 Run ID、Node ID、Space、发起用户、授权上下文引用、输入数据引用、取消信号、Trace ID，且不含 Secret Value。
- **FR-7 AGENT Node**: 经现有 Task → Run → Attempt 执行，使用 Bot 身份与（若可用）指定 Agent Revision；不绕过 Run Policy；每个业务 Attempt 独立私有 Thread；输出经受限 JSON 投影传下游。
- **FR-8 TOOL Node**: 调用现有 Tool / MCP / Plugin，执行前检查当前权限；写操作记录审计；高风险操作可触发 Approval；不得旁路 Tool Gate。
- **FR-9 CONDITION Node**: 受限表达式（比较、逻辑、受限路径读取），禁止 eval/Function；有深度与计算时间限制；仅激活匹配分支，其余分支 SKIPPED。
- **FR-10 PARALLEL / JOIN**: 支持多分支并行，定义并行上限、失败策略、超时策略、部分成功策略与 Join 等待条件；不得无限创建 Worker Job。
- **FR-11 APPROVAL Node**: 暂停 Workflow 等待授权人员处理；审批记录含审批对象、审批人/组、摘要、风险等级、过期时间、结果、意见、时间；结果只能服务端确认，不信任前端提交的审批人身份；创建者不能自动成为唯一审批者。
- **FR-12 DELAY Node**: 用现有队列延迟能力或可恢复调度，不新增第二套队列。
- **FR-13 TRANSFORM Node**: 受限 JSON 映射 / 指针 / 模板插值，Schema 校验，限执行时间与输入体积，禁止系统调用，记录失败原因。
- **FR-14 NOTIFICATION Node**: 复用现有 Notification 系统。
- **FR-15 Scheduler & Recovery**: 仅新增 `workflow.schedule` 与 `workflow.execute_node` 两个 Job Kind；状态持久化，Worker 重启可恢复；对账复用现有 Reconciler 作为安全网，不新增常驻轮询器。
- **FR-16 Failure & Retry**: 每节点可配 timeout、maxRetries、retryPolicy、failurePolicy（FAIL_FAST/CONTINUE/RETRY/COMPENSATE）、idempotencyKeyStrategy；外部副作用结果不确定时不自动重放。
- **FR-17 Cancellation & Timeout**: 取消与超时经现有 Run cleanup 完成语义；不得在 cleanup 完成前宣告最终取消/超时。
- **FR-18 API**: 创建/列表/获取 Definition、更新 Draft、校验 Definition、发布 Revision、启动 Run、查询 Run 状态、查询 Node Execution、取消 Run、重试失败节点、查询待审批、提交审批结果。
- **FR-19 UI**: 画布（拖拽/连接/缩放/错误定位/配置侧栏）、节点配置、运行监控（执行路径/状态/耗时/输入输出摘要/错误/审批等待/重试）；敏感内容按当前权限脱敏。

## Non-Functional Requirements
- **NFR-1 Security**: Worker 执行时重新检查权限；节点有效范围 = 实时主体权限 ∩ Bot/Space 策略 ∩ Assignment ∩ Org Grant ∩ 节点能力；客户端输入不得扩大范围。
- **NFR-2 Isolation**: 所有 Workflow 表显式含 `spaceId`，注册 RLS，子表通过父表 EXISTS 继承；跨 Workspace/Space 查询默认拒绝，并有 PostgreSQL 负向测试。
- **NFR-3 Secrets**: Secret/Token/Credential 不进入 Definition、Revision、Run、Node 输出、Event、日志或前端状态；JSON 列经 `readJsonColumn`，关键值 `reject`。
- **NFR-4 Durability**: 执行状态不依赖内存；Worker 重启可恢复；外部副作用用幂等键防护。
- **NFR-5 Determinism**: Scheduler 计算与 Canonical Digest 稳定可复现；Job payload 仅含 ID 与稳定 transition/ordinal。
- **NFR-6 Idempotency**: 状态迁移、事件追加、Hook 投递均幂等；重复投递不重复写事件或推进状态。
- **NFR-7 Realtime**: 提交后发布无内容窄信号，客户端重连 catch-up，不增加定时轮询。
- **NFR-8 Compatibility**: 迁移 additive 且 previous-release-safe；旧代码忽略新表；删除表/列用 `-- deferred`。
- **NFR-9 Shared Contracts**: Web、Desktop、Mobile 共用 contracts / API / Policy，不产生多端权限分叉。
- **NFR-10 Observability**: 每次状态变化写 WorkflowExecutionEvent（独立审计时间线）；安全事件可审计。

## Constraints
- **Technical**: 不新增第二套 Runtime / Queue / Auth / Tool Gate / Secret 系统；仅两个 Workflow Job Kind；Node 长工作复用共享 `withLease`，禁止新增手写 lease/claim/attempt/fence 标量列（仓库检查 `no-hand-rolled-leases` 会拦截）；Node Attempt 用 `ordinal` 而非 `attemptNo`。
- **Business**: ADR 评审门禁通过前不写 schema / migration；每阶段独立提交，附迁移、测试与回滚说明；不编辑 `CHANGELOG.md`（release skill 负责）。
- **Dependencies**: 依赖现有 Prisma 7 / PostgreSQL、Graphile Worker、V3 Authorization、Tool Gate、RLS；Agent Revision 绑定依赖 V7 E1/E2（当前部分落地），未落地时 Agent Node 不绑定 Revision 但仍走现有 Run。
- **Working Tree**: 不触碰未提交的 V7 Agent 改动与无关 BEUI/UI 改动；不暂存无关文件；不提交。

## Assumptions
- 用户的“严格按照文档执行”构成对本规格方向的认可，但 ADR 的 8 项评审门禁仍需用户在 Approve 阶段显式确认（见 Open Questions），确认后才进入 E1 实现。
- 现有 Reconciler（30s）足以作为恢复安全网，无需新增 poller。
- 画布编辑器首期可使用仓库已有的前端基础设施；自动布局后置。

## Acceptance Criteria

### AC-1: Definition Schema 与稳定节点身份
- **Type**: `rule`
- **Given**: 一个含节点与边的 Workflow Definition
- **When**: 编译时
- **Then**: 每个节点以稳定 `nodeKey` 为身份；画布坐标或数组下标变化不改变执行身份
- **Pass Condition**: 存在单元测试证明坐标重排后 Canonical Digest 不变、节点身份不变
- **Evidence**: `packages/contracts` 或 `packages/core` 下新增 graph compiler 测试

### AC-2: DAG 环检测
- **Type**: `rule`
- **Given**: 含环的 Definition
- **When**: 校验/发布
- **Then**: 校验失败并拒绝发布
- **Pass Condition**: 环检测测试失败用例被拒绝，无环用例通过
- **Evidence**: graph validation 测试

### AC-3: 不可变 Revision 与 Digest
- **Type**: `rule`
- **Given**: 已发布的 Revision
- **When**: 尝试修改其配置
- **Then**: 修改被拒绝；Digest 由 Canonical Graph 稳定计算
- **Pass Condition**: DB 层 Revision 列不可更新（触发器或应用层）+ Digest 确定性测试
- **Evidence**: PostgreSQL 不可变性测试 + digest 测试

### AC-4: Agent Node 复用现有 Runtime
- **Type**: `rule`
- **Given**: 一个 Agent 节点
- **When**: 执行
- **Then**: 创建私有 Thread / Task / Run 并经现有 Pi Runtime 执行；不创建 root Run，不绕过 Run Policy
- **Pass Condition**: 集成测试证明 Agent Node 产生 Run 且 Run 走现有 claim/fence/finalize 生命周期
- **Evidence**: PostgreSQL/集成测试

### AC-5: Tool Node 不旁路授权
- **Type**: `rule`
- **Given**: 一个 Tool 节点引用当前主体无权使用的工具
- **When**: 执行
- **Then**: 调用被拒绝，不产生 ExternalEffect
- **Pass Condition**: 负向测试证明越权 Tool Node 被阻断且无副作用记录
- **Evidence**: 工具授权负向测试

### AC-6: Condition 无任意代码执行
- **Type**: `rule`
- **Given**: 含 `eval`/`new Function` 或超深度表达式的 Condition
- **When**: 校验/执行
- **Then**: 被拒绝或安全中止，不执行任意代码
- **Pass Condition**: 表达式引擎测试覆盖禁用构造与深度/时间限制
- **Evidence**: condition 表达式测试

### AC-7: 审批暂停与恢复 + 权限重验
- **Type**: `rule`
- **Given**: 一个 APPROVAL 节点
- **When**: 执行到该节点；审批前权限被撤销
- **Then**: Workflow 进入 WAITING_APPROVAL；恢复时重新鉴权，撤权后拒绝恢复
- **Pass Condition**: 审批暂停测试 + 撤权后恢复被拒负向测试
- **Evidence**: approval 测试

### AC-8: 审批人身份不可由前端伪造
- **Type**: `rule`
- **Given**: 前端提交审批结果
- **When**: 服务端处理
- **Then**: 审批人身份取自服务端当前授权上下文，不信任请求体中的审批人字段
- **Pass Condition**: 测试证明请求体伪造审批人被忽略/拒绝
- **Evidence**: approval API 测试

### AC-9: Worker 重启恢复且不重复副作用
- **Type**: `rule`
- **Given**: 执行中途 Worker 进程重启
- **When**: 恢复
- **Then**: 从持久状态继续；已提交的外部副作用不重复执行
- **Pass Condition**: 故障注入测试：重启后幂等键阻止重复副作用，状态正确推进
- **Evidence**: 恢复/幂等测试

### AC-10: 跨 Workspace/Space 隔离
- **Type**: `rule`
- **Given**: Space A 的 Workflow
- **When**: Space B 主体尝试读取/执行
- **Then**: 被 RLS 与授权拒绝
- **Pass Condition**: PostgreSQL 跨 Space 负向测试通过
- **Evidence**: RLS 测试

### AC-11: Secret 不进入持久化产物
- **Type**: `rule`
- **Given**: 节点配置或输出含 Secret Value
- **When**: 写入 Revision / Run / Node / Event
- **Then**: 被拒绝或脱敏，不落库
- **Pass Condition**: 测试证明含 secret 的 config 无法持久化，Event/日志不含 secret
- **Evidence**: secret 过滤测试

### AC-12: 取消/超时等待 cleanup 完成
- **Type**: `rule`
- **Given**: 运行中的 Workflow 被取消或超时
- **When**: Run cleanup 尚未完成
- **Then**: Node/Execution 停在 cancelling，不提前宣告最终取消/超时
- **Pass Condition**: 测试证明 cleanup 完成前不写最终终态
- **Evidence**: cancellation/timeout 测试

### AC-13: 迁移 additive 且 previous-release-safe
- **Type**: `rule`
- **Given**: 新增 Workflow 表的迁移
- **When**: 上一版本代码仍在运行
- **Then**: 旧代码忽略新表，不报错；迁移可 dry-run
- **Pass Condition**: 迁移 dry-run 通过 + 旧代码兼容性验证
- **Evidence**: migration 验证

### AC-14: 画布与运行监控可用
- **Type**: `rubric`
- **Dimension**: 前端编辑器与监控的完整性与可用性
- **Scale**: 1-5
- **Anchors**: 1 = 仅 JSON 编辑器无画布；3 = 画布可拖拽连接、可配置节点、可看运行状态；5 = 画布 + 诊断定位 + 运行监控时间线 + 脱敏 + 移动端基础适配
- **Pass Threshold**: >= 4
- **Evidence**: Web 测试打开 Builder 与 Monitor 屏幕；CI 截图

## Open Questions（状态：待决策）

> 逐项分析、备选方案、对 Schema / API / Runtime / Worker / UI 的影响、兼容与迁移方案、13 个任务的阻塞关系见 [workflow-v6-open-questions.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/workflow-v6-open-questions.md)。依据用户决策记录 §3，未获最终决策前不修改受影响实现。

- [ ] **OQ-1（ADR 评审门禁）**：是否批准 ADR 的 8 项决策（独立 WorkflowExecution 状态源与独立 Event；仅两个 Workflow Job Kind；Completion Hook 扩展点与 cleanup 完成语义；Node Attempt 与 Worker attempt 分离 + 共享 `withLease`；Agent Node 独立私有 Thread；Service Principal 安全映射前 fail closed；新增 `workflow:manage`/`workflow:run` 且审批复用 `approval:decide`；所有 Workflow 表显式 `spaceId`/RLS/跨 Space 测试）？批准后才进入 E1（写 schema/migration）。
- [ ] **OQ-2（节点类型对齐）**：用户文档列 `PARALLEL`/`JOIN`/`NOTIFICATION` 为显式节点类型；ADR 用 DAG 扇出/扇入表达并行与 Join，通知复用现有系统。是否接受 ADR 的表达方式（并行上限/失败/超时/部分成功/Join 条件作为边或上游节点策略，而非强制 PARALLEL/JOIN 节点）？
- [ ] **OQ-3（Webhook 节点）**：用户文档未列出站 webhook，但 ADR 将其列为节点并标记出站 webhook dispatcher 为 GAP（需 SSRF-safe）。是否纳入首期，还是后置？
- [ ] **OQ-4（V7 Agent Revision 绑定）**：V7 E3+ 未完成。首期 Agent Node 是否接受“不绑定 Revision、走当前 Published 配置”，待 V7 完成后再接 Revision 绑定？
- [ ] **OQ-5（交付范围与节奏）**：V6.0–V6.8 全量在本会话推进，还是先交付 E1–E2（Definition/Compiler + Execution/Scheduler）并验证，再继续 E3+？建议后者以控制风险。

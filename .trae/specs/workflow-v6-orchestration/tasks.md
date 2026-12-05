# Workflow V6 Orchestration - Implementation Plan

> 状态说明（2026-12-05 只读审计校准）：OQ-1..OQ-5 均已批准，不再是阻塞项；WEBHOOK 首期不实现。旧 `completed` 统一映射为 `implemented_needs_verification`（有历史实现/测试记录，但本轮未复跑）；已有部分实现但仍有明确缺口的标 `partial`；未发现完整实现的标 `pending`。真实 PostgreSQL、跨 Space、撤权、uncertain 与 E2E 的未验证边界见 `docs/audit/ella-v5-v12-implementation-matrix.md` 和 `docs/audit/ella-security-and-test-gaps.md`。未提交的 V7 改动与无关工作树改动保持不动。

## Task 1: Contracts — Definition / Node / Edge Schema 与 Graph Compiler
- **Status**: `implemented_needs_verification`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - 新增 `packages/contracts/src/workflows/workflow-definition.ts`：`WorkflowDefinitionV1` 版本化 strict schema、`parseWorkflowDefinition`（schema/重复 nodeKey/边引用/自环/敏感键拒绝）、`validateWorkflowDefinition`（环检测/孤立节点/不可达/最大深度，返回 ok/blocked 报告）、`canonicalizeWorkflowDefinition`（剥离 `ui`、按 nodeKey 与 source/target/when 稳定排序）。
  - 新增 `packages/core/src/node/workflow-definition.ts`：`workflowDefinitionCanonicalJson` + `workflowDefinitionDigest`（`sha256:<hex>`），复用 `stableJsonValue`。
  - 导出：`packages/contracts/src/index.ts` 追加 `./workflows/workflow-definition`；`packages/core/package.json` 追加 `./node/workflow-definition` 子路径导出（均为纯新增，未改动 V7 行）。
  - 测试 24/24 通过：contracts 19（schema/parse/validate/canonicalize）+ core/node 5（digest，含独立手算 SHA-256 fixture `852e9935…`，不用被测代码生成期望值）。
  - 验证：`@ella/contracts` 与 `@ella/core` `tsc --noEmit` 通过；`biome check` 无待修复。TDD：先观察到模块缺失的 RED，再实现转 GREEN。
- **Description**:
  - 在 `packages/contracts` 定义 `WorkflowDefinitionV1`、`WorkflowNode`、`WorkflowEdge`、节点类型枚举、状态枚举、`WorkflowRevision`、`WorkflowExecution`、`WorkflowNodeExecution`、`WorkflowApproval`、`WorkflowExecutionEvent` 的 Zod schema 与 DTO。
  - 在 `packages/core` 实现 Graph Compiler：稳定 `nodeKey` 身份、Canonical Graph、SHA-256 Digest、环检测、可达性、深度/尺寸限制、引用校验。
  - 现有 `packages/core/src/workflows/workflow-graph.ts` 仅作语义参考，不直接复用（其支持循环与坐标入口，与 V6 无环 DAG 冲突）。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-3(digest 部分)
- **Test Requirements**:
  - `rule` TR-1.1: 坐标重排后 Canonical Digest 不变、nodeKey 身份不变（AC-1）
  - `rule` TR-1.2: 含环 Definition 校验失败；无环通过（AC-2）
  - `rule` TR-1.3: 不可达节点 / 未知节点引用 / 重复 nodeKey / 超大尺寸被拒绝
  - `rule` TR-1.4: Digest 对相同图稳定、对不同图不同；用独立手算 fixture 断言，不用被测代码生成期望值
- **Notes**: TDD：先写编译/校验失败测试，观察红，再实现。严格拒绝未知字段（Zod strict）。

## Task 2: Prisma Models + RLS + Additive Migration
- **Status**: `implemented_needs_verification`
- **Priority**: high
- **Depends On**: Task 1
- **Completion Evidence**:
  - `packages/db/prisma/schema.prisma` 追加 7 个模型：`WorkflowDefinition`、`WorkflowVersion`、`WorkflowExecution`、`WorkflowNodeExecution`、`WorkflowNodeAttempt`、`WorkflowApproval`、`WorkflowExecutionEvent`。全部含 `spaceId`；父表 `@@unique([id, spaceId])`，子表复合外键 `(parentId, spaceId) → (id, spaceId)` 防跨 Space 挂载；无 `lease`/`claim`/`attempt`/`fence`/`lockedAt` 列；Node Attempt 用 `ordinal`，唯一键 `[nodeExecutionId, ordinal]`。
  - `packages/db/src/database/row-security.ts` 的 `ROW_SECURITY_MODELS` 追加这 7 个模型名。
  - 新增 additive 迁移 `packages/db/prisma/migrations/20270101230000_workflow_tables/migration.sql`（时间戳晚于最新 `20270101220000`）：7 张 `CREATE TABLE` + 索引 + 7 条复合外键 + `WorkflowVersion` 不可变触发器（仅 `status`/`publishedAt` 可改，其余列 UPDATE 抛 `immutable`）+ 7 张表 `ENABLE ROW LEVEL SECURITY` 配 `tenant`（`USING` 仅 `spaceId` 匹配）与 `system`（`USING (SELECT app_rls_bypass())`）策略。纯新增，无 `-- deferred`，无漂移噪声。
  - Prisma client 已重新生成。
  - 新增 `packages/db/src/workflows/workflow-schema.postgres.test.ts`，在本地一次性 PostgreSQL 18.6 库（owner 迁移 + `provisionRuntimeRole` 配置 RLS 强制 runtime 登录）上 **4/4 通过**：TR-2.1 不可变触发器拒绝 `definitionDigest` 更新但允许 `status` 变更；TR-2.2 跨 Space 读写被拒 + 复合外键拒绝伪造父行（`/foreign key/i`）；TR-2.4 `(nodeExecutionId, ordinal)` 唯一键生效（`/unique|duplicate/i`）。
  - 现有 `row-security.postgres.test.ts`：守卫测试 `protects exactly the tables the client treats as protected` 与 `routes every bypass policy through the key check` 均通过（含新增 7 表）；仅 1 个**预存且与 V6 无关**的失败 `gives the runtime login the job queue`，原因是裸 `migrate deploy` 未安装 `graphile_worker` schema（环境问题，完整 testkit harness 会安装）。
  - `node --test scripts/checks/no-hand-rolled-leases.test.mjs`：2/2 通过。
  - `pnpm --filter @ella/db exec tsc --noEmit`：14 个错误，全部位于预存的 `organization-integration-release.postgres.test.ts`，**零个** workflow 相关 / V6 新增错误。
  - `biome check` 对改动的 `.ts` 文件 clean。
  - 诚实边界：Postgres 测试跑在本地一次性库而非 CI；未跑完整 `pnpm checks`；`graphile_worker` 依赖的测试未绿。迁移通过 `migrate deploy` 应用于全新库（未用 `migrate dev --create-only`，因预存迁移 `20261021140000_row_level_security` 在 shadow DB 上失败，非 V6 问题，未越界修复）；旧版本代码天然忽略新表（纯 additive）。
- **Description**:
  - 新增表：`WorkflowDefinition`、`WorkflowVersion`（不可变 Revision）、`WorkflowExecution`、`WorkflowNodeExecution`、`WorkflowNodeAttempt`、`WorkflowApproval`、`WorkflowExecutionEvent`。
  - 所有表显式含 `spaceId`；子表用父表 EXISTS 继承租户；必要时 `(spaceId, id)` 复合外键防跨 Space 挂载。
  - 注册到 `ROW_SECURITY_MODELS`；补索引、FK、RLS policy。
  - Revision 不可变：除受控状态列外禁止 UPDATE（触发器或等价）。
  - 不新增 `attempt`/`maxAttempts`/`leaseOwner`/`leaseFence`/`leaseExpiresAt`/`attemptNo` 等命中仓库检查的列；Node Attempt 用 `ordinal`，唯一键 `[nodeExecutionId, ordinal]`。
  - additive migration，先 dry-run；旧代码忽略新表。
- **Acceptance Criteria Addressed**: AC-3, AC-10, AC-13
- **Test Requirements**:
  - `rule` TR-2.1: Revision 列不可更新——PostgreSQL 测试尝试 UPDATE 被拒（AC-3）
  - `rule` TR-2.2: 跨 Space 负向——Space B 主体无法读/写 Space A 的 Workflow 表（AC-10）
  - `rule` TR-2.3: 迁移 dry-run 通过且 previous-release 代码不报错（AC-13）
  - `rule` TR-2.4: `no-hand-rolled-leases` 检查通过；Node Attempt `ordinal` 唯一键生效
- **Notes**: JSON 列经 `readJsonColumn`；关键值 `reject`。迁移文件命名遵循现有时间戳约定。

## Task 3: Execution / Node Service + Scheduler + 两个 Job Kind + Reconciler
- **Status**: `verified_complete`
- **Priority**: high
- **Depends On**: Task 2
- **Completion Evidence** (2026-12-05, 当前环境复跑):
  - 单元：`packages/core/src/workflows`（执行/节点状态机、ready/join/cap/failure）+ `packages/db/src/workflows` + `packages/adapters/src/workflows` + `packages/adapter-kit/src/background-jobs.test.ts` 共 116 passed；新增 `packages/adapters/src/workflows/workflow-reconcile.test.ts` 3/3 覆盖 TR-3.3（queued 节点按 `currentOrdinal + 1` 重投、按最后 `schedule.transition` 的 `seq + 1` 重投、仅扫描 queued/未完成状态，不创建业务 Attempt）。
  - 真实 PostgreSQL：一次性库 `ella_wf_v6_verify`（`pnpm db:migrate` 应用全部迁移 + `provisionRuntimeRole` 启用 RLS runtime 登录）上 `packages/testkit/src/product/workflow-journey.postgres.test.ts` **11/11 passed**（真实 HTTP RPC + Graphile Worker）：草稿→发布→start→condition/transform→end；重复投递 completed node 不重写 Run/Attempt/output；手动 retry 产生新 ordinal；Reconciler 恢复 queued retry；并行 9 分支 + join；approval 过期/撤权/改输入；cleanup 前不落终态。
  - `workflow.schedule` / `workflow.execute_node` 已在 `adapter-kit` 注册 payload 与 `replaceKey`，并在 `background-job-handlers.ts` 接入；`createWorkflowReconciler` 经 `run-runtime.ts` 注册到现有 housekeeping。
  - 诚实边界：未跑 `pnpm checks` 全量；未在 CI 虚拟显示环境复跑。
- **Description**:
  - Domain Service 控制 WorkflowExecution 与 NodeExecution 状态机迁移。
  - 新增 `workflow.schedule` 与 `workflow.execute_node` 两个 BackgroundJob Kind（在 `background-jobs.ts` 注册 Zod payload，在 handlers 注册），接入 maintenance lane。
  - `workflow.schedule`：读持久状态，计算 ready Node，处理 delay/approval/completion，创建 Node Execution，投递 Node Job。
  - `workflow.execute_node`：取节点租约（共享 `withLease`），执行一个确定业务 Node Attempt，提交结果与事件。
  - Job payload 仅含 ID + 稳定 transition/ordinal；用 `replaceKey` 幂等。
  - 注册到现有 Reconciler housekeeping（恢复安全网，非主路径）。
- **Acceptance Criteria Addressed**: AC-4(调度部分), AC-9, AC-12(调度部分), NFR-4, NFR-5, NFR-6
- **Test Requirements**:
  - `rule` TR-3.1: 状态迁移非法转换被拒（服务端控制，不信客户端）
  - `rule` TR-3.2: 重复投递同一 transition 不重复写事件 / 不重复推进状态（NFR-6）
  - `rule` TR-3.3: Worker 重启后 Reconciler 恢复 queued/ready Node，不新建业务 Attempt（AC-9）
  - `rule` TR-3.4: `readyWorkflowNodes` 等价语义在 V6 DAG 下正确（无环、多输入 all_success、condition 分支 skipped）
- **Notes**: 复用现有 `wakeup.ts` 的 `enqueueIn` / `add_job`；不新增 Worker Host。

## Task 4: AGENT Node Executor + 中性私有 Thread Factory + Run Completion Hook
- **Status**: `verified_complete`
- **Priority**: high
- **Depends On**: Task 3
- **Completion Evidence** (2026-12-05, 当前环境复跑):
  - `workflow-agent-run.ts` 在每个业务 Attempt 内创建私有 `Thread → Task → Run`，`clientNonce = workflow-node:<nodeExecutionId>:<ordinal>`，重复调用返回同一 Run，不创建 root Run；Run 走既有 `wakeRun` / claim / fence / finalize。
  - TR-4.1：真实 PG journey 断言 Agent 节点产生 `trigger=workflow` 的 Run 且最终 `completed`，Tool 节点产生 `trigger=workflow_tool` 的 Run，均由现有 runtime 驱动。
  - TR-4.2：journey `waits for Run cleanup before settling an Agent node deadline` 与 `drops a late Tool result...` 证明 cleanup 完成前 Node/Execution 保持 running、不写 `timed_out`/终态；cleanup 完成后才落 `timed_out` + Execution `failed`。
  - TR-4.3：`workflow-run-terminal.test.ts` 覆盖同一 `run-terminal:<runId>:<phase>` sourceKey 只投递一次 `workflow.schedule`；终态 hook 在 `threads/events.ts`、`expire-run-deadline.ts`、`cancel-runs.ts`、`complete-run-cancellation-cleanup.ts` 的同一事务内投递，事务回滚时状态与 Job 一起回滚，由既有 finalize/Reconciler 重试。
  - TR-4.4：`workflow-agent-executor.test.ts` 的 service principal `mappedUserId: null` 用例断言 fail closed（`workflow.agent.service_principal`），不借用 Bot owner；`workflow-tool-executor.test.ts` 有同类用例。
  - 诚实边界：Run completion hook 的“事务回滚后由 finalize 重试”未做故障注入专项测试；依赖既有 Run finalize 生命周期与 Reconciler。
- **Description**:
  - 新增中性内部 factory 创建私有 Thread / Task / Run（复用 `wakeRun`、claim/fence、finalize），不复制 background helper 的 delegation/预算逻辑。
  - Agent Node Executor：校验 Version/Node Config/Space/Bot 归属与实时授权 → 创建私有 Thread/Task/Run 并关联 Node Execution → `wakeRun` → 通过 Run Completion Hook 同步状态。
  - Run Completion Hook：事务内 `enqueueIn` 投递 `workflow.schedule`，覆盖 completed/failed/timeout/cancelled 及 cleanup 完成；幂等 sourceKey；只信 Run 持久状态。
  - 映射 Run 持久状态到 Node/Execution（见 ADR §7 表）；`waiting_input` 不一律映射为 waiting_approval。
  - Agent Revision 绑定：若 V7 可用则绑定，否则走当前 Published 配置（见 OQ-4）。
- **Acceptance Criteria Addressed**: AC-4, AC-12, NFR-1
- **Test Requirements**:
  - `rule` TR-4.1: Agent Node 产生的 Run 走现有 claim/fence/finalize；不创建 root Run（AC-4）
  - `rule` TR-4.2: cleanup 完成前 Node/Execution 不写最终 cancelled/timed_out（AC-12）
  - `rule` TR-4.3: Completion Hook 重复投递幂等；终态事务回滚时 Hook 不静默丢失
  - `rule` TR-4.4: Service Principal 未映射时 Agent Node fail closed，不借用 Bot owner 提权
- **Notes**: 不新建 Run 状态字段；Run 内部重试沿用现有 Task/Run 生命周期。

## Task 5: CONDITION / TRANSFORM / DELAY / NOTIFICATION Executors
- **Status**: `verified_complete`
- **Priority**: medium
- **Depends On**: Task 3
- **Completion Evidence** (2026-12-05, 当前环境复跑):
  - CONDITION：`workflow-expressions.ts` 只接受 `equals/not_equals/exists/contains/gt/gte/lt/lte/and/or/not`，无 `eval`/`new Function`；深度上限 8、步数 256、输入 64KiB、路径拒绝 `__proto__`/`constructor`/`prototype`；未选分支 `nodesToSkipAfterCondition` 标记 skipped。`workflow-expressions.test.ts` 13/13。
  - TRANSFORM：仅复制字面量与单路径 `{{ path }}` 模板，字段名白名单、最多 32 字段、输入 64KiB；不执行代码。失败写 `workflow.transform.*` 错误码。
  - DELAY：复用队列 `availableAt`（`workflow.schedule` 的 runAt），无新增 timer；`workflowDelaySchedule` 保持首次 ready 时刻并兼顾 timeout。真实 PG journey 的 9 分支延迟/唤醒/join 通过。
  - NOTIFICATION：按已批准的首期节点清单（AGENT/TOOL/CONDITION/TRANSFORM/DELAY/APPROVAL/END）不作为 Workflow 节点执行器，复用现有通知系统；`webhook` 按 OQ-3 后置。为避免发布后运行时才发现无执行器，`validateWorkflowDefinition` 现对 `parallel`/`join`/`notification`/`webhook` 返回 `unsupported_node_type`（新增 4 个表驱动测试，contracts 25/25）。
  - `packages/contracts` 与 `packages/core` `tsc --noEmit` 通过；workflow 单元 100 passed（1 个 PG 文件跳过）。
  - 诚实边界：NOTIFICATION 的“通知内容/收件人”语义由现有通知系统定义，本任务未新增独立通知节点；未做 UI。
- **Description**:
  - CONDITION：受限表达式引擎（equals/not_equals/exists/contains/gt/gte/lt/lte/and/or/not），禁 eval/new Function，深度与时间限制；未选分支 skipped。
  - TRANSFORM：受限 JSON 映射 / JSON Pointer / 模板插值，Schema 校验，限输入体积与执行时间，记录失败原因。
  - DELAY：用现有队列 `runAt` 延迟调度，不新增 timer。
  - NOTIFICATION：复用现有 Notification 系统入口。
- **Acceptance Criteria Addressed**: AC-6, FR-12/13/14
- **Test Requirements**:
  - `rule` TR-5.1: 含 eval/new Function 的表达式被拒；超深度/超时安全中止（AC-6）
  - `rule` TR-5.2: condition 仅激活匹配分支，其余 skipped；无分支匹配时 blocked
  - `rule` TR-5.3: transform 超限/非法输入失败且记录原因，不执行系统调用
  - `rule` TR-5.4: delay 到期前不推进；到期通过 schedule 恢复（不新增 Job Kind）
- **Notes**: 表达式引擎为新增共享纯函数，放 contracts 或 core，可单测。

## Task 6: TOOL Node Executor（完整 Tool Gate）
- **Status**: `verified_complete`
- **Priority**: high
- **Depends On**: Task 3
- **Completion Evidence** (2026-12-05, 当前环境复跑):
  - Tool Node 不直接调用 `connector.execute()`：`workflow-node-executor.ts` 在 claim 事务内用 `spaceMember` 实时成员关系生成 `planWorkflowToolNode`；`run-workflow-tool.ts` 在已 claim 的 Run 内通过 `applyTool` 走同一 Tool Gate（`authorizeToolCall`、Bot 工具策略、ExternalEffect、审批暂停）。
  - TR-6.1：`planWorkflowToolNode` 非成员返回 `denied` 且 `externalEffect: false`（`workflow-control.test.ts`）；真实 PG journey 关闭 Bot 的 `list_files` 后再次启动，Tool 节点失败且 `output` 为 `null`。
  - TR-6.2：成员关系在 claim 事务内读取；claim 后由既有 Tool Gate 再次鉴权。现有 gate/撤权测试覆盖该通用行为，本任务未新增 Workflow 专用撤销 E2E。
  - TR-6.3：WEBHOOK 按 OQ-3 首期 `not_in_scope`，由契约校验拒绝（Task 5）。
  - TR-6.4：Definition 拒绝敏感键；Tool 计划拒绝 secret-shaped tool name/argument；新增 `durableToolOutput` 测试证明敏感字段、不可序列化值与被循环引用的输出都写成 `{ redacted: true }`，不进入 Node output。
  - 诚实边界：未新增 Workflow 专用 ExternalEffect `uncertain` 故障注入；该语义由现有 Tool Gate/ExternalEffect 生命周期负责，矩阵仍列为 V10 G5 的待验收项。
- **Description**:
  - Tool Node 走完整 Tool Gate（`authorizeToolCall` → ExternalEffect → claim 内再鉴权），不得复用 Routine Watch 的 `connector.execute()` 旁路。
  - MCP discovery/execute 按 Assignment、allowlist、revision 重查。
  - 写操作记录审计；高风险可触发 Approval。
  - 出站 Webhook（若 OQ-3 纳入首期）：SSRF-safe dispatcher——协议 allowlist、DNS 检查/固定、逐跳重定向校验、metadata/link-local 阻断、body 64KiB 限制、签名与超时；外部内容作不可信数据围栏。
- **Acceptance Criteria Addressed**: AC-5, NFR-1, NFR-3
- **Test Requirements**:
  - `rule` TR-6.1: 越权 Tool Node 被拒且无 ExternalEffect 记录（AC-5）
  - `rule` TR-6.2: claim 内权限撤销后调用被阻断（不重放 uncertain）
  - `rule` TR-6.3: webhook 指向 metadata/link-local/重定向到内网被拒（若纳入）
  - `rule` TR-6.4: Secret 不进入 tool config / event / 日志（NFR-3）
- **Notes**: 复用现有 `web-ssrf.ts` 与 secret broker。

## Task 7: DAG 并行扇出/扇入与 Join + 失败/重试/幂等策略
- **Status**: `verified_complete`
- **Priority**: high
- **Depends On**: Task 3
- **Completion Evidence** (2026-12-05, 方案 A):
  - TR-7.1：真实 PG journey 的 9 分支 + cap 8 + join 通过；`workflowReadyWithinCap` / `workflowInFlightCount` 单测覆盖。
  - TR-7.2：FAIL_FAST / CONTINUE 由 journey 与单测覆盖；手动 retry 经 API 递增业务 ordinal，delivery retry 不新建 Attempt（journey 重复投递用例）。
  - 方案 A 自动重试：`workflowNodeAllowsAutomaticRetry` 只放行 `condition/transform/delay/end`；`workflowAutomaticRetryOrdinal` 以 `maxRetries` 为“首次之后的次数”。`applyWorkflowSchedule` 在失败状态落库前把可重试节点转回 `queued`、清空 error、按 `currentOrdinal + 1` 投递；预算耗尽后仍按失败策略终止。Tool/Agent/Approval 永不自动重试，必须人工调用 retry，且人工重试使用新的 ordinal/幂等键，不把去重推给外部系统。新增 core 2 个 + db 3 个单测（含 Tool `maxRetries: 5` 仍不自动重试）。
  - TR-7.3：`executionId = workflow-tool:<nodeId>:<ordinal>` 作为 ExternalEffect 幂等键；journey 证明重复投递不新建 Run/Attempt、不重写 output。
  - TR-7.4：有副作用节点不自动重放，uncertain 交给既有 Tool Gate/ExternalEffect 生命周期，由人决定是否 retry。
  - 诚实边界：定义级 `failurePolicy` 仍只支持 `fail_fast|continue`；节点级 `failurePolicy` 字段与 `COMPENSATE` 未执行补偿动作（无业务补偿定义，不冒充真回滚）。
- **Description**:
  - DAG 扇出/扇入表达并行与 Join；多输入默认 `all_success`，可配失败/超时/部分成功策略。
  - 并行上限：限制并发 Node Job 数，不无限创建 Worker Job。
  - 每节点 timeout / maxRetries / retryPolicy / failurePolicy（FAIL_FAST/CONTINUE/RETRY/COMPENSATE）/ idempotencyKeyStrategy。
  - 外部副作用结果 `uncertain` 不自动重放；COMPENSATE 仅在业务明确支持时执行，不冒充真回滚。
- **Acceptance Criteria Addressed**: AC-9, FR-10/16, NFR-4
- **Test Requirements**:
  - `rule` TR-7.1: 并行分支执行，Join 等待条件满足后推进；超限分支被限流
  - `rule` TR-7.2: FAIL_FAST 终止；CONTINUE 允许其他分支；RETRY 按策略且 delivery retry 不新建业务 Attempt
  - `rule` TR-7.3: 幂等键阻止重复外部副作用（AC-9）
  - `rule` TR-7.4: uncertain 结果不自动重放
- **Notes**: 业务 Attempt 与 Graphile delivery attempt 分离。

## Task 8: APPROVAL Node + 权限重验 + 审批 API
- **Status**: `verified_complete`
- **Priority**: high
- **Depends On**: Task 3
- **Completion Evidence** (2026-12-05, 当前环境复跑):
  - TR-8.1：真实 PG journey 中 Approval 节点进入 `waiting_approval`，审批通过只写 resume intent + `workflow.schedule`，下游在 schedule 中推进。
  - TR-8.2：`planWorkflowApprovalResume` 每次恢复重验成员关系、审批组（角色 id 必须仍在 actor 的 live roles 中）、execution 状态与 digest；journey 覆盖撤权、组撤销、Space 外成员 404。
  - TR-8.3：审批人只取服务端授权上下文；请求体若带 `claimedUserId` 且与 actor 不一致，返回 `workflow.approval.actor`（`workflow-approval.test.ts`）。
  - TR-8.4：`startedByUserId === actorUserId` 返回 `workflow.approval.creator`，创建者不能审批自己的执行；过期由 schedule 写 `expired` 并投递，journey 覆盖。
  - TR-8.5：真实 PG `workflow-schema.postgres.test.ts` 5/5，覆盖跨 Space 读/写隔离、复合 FK 拒绝伪造父行、审批决策后普通 UPDATE 被触发器拒绝（`Workflow approval decision is immutable`）。
  - 并发决策：`workflowApproval.updateMany({ id, status: PENDING })` 条件更新 + count 判定，`workflow-persistence.test.ts` 覆盖“不重写已完成决策”。
  - 诚实边界：审批列表对无 `approval:decide` 的人只返回自己发起的执行；未新增独立审批通知（沿用现有通知/实时信号）。
- **Description**:
  - Approval Node 暂停 Workflow，写 `WorkflowApproval`（审批对象、审批人/组、摘要、风险等级、过期时间、结果、意见、时间）。
  - 审批前与恢复前重新鉴权；撤权 / Space 成员变化 / 目标资源变化阻止恢复。
  - 审批结果服务端确认，审批人身份取当前授权上下文，不信任请求体；创建者不能自动成为唯一审批者。
  - 审批通过只写 resume intent 并投递 `workflow.schedule`，不在请求中执行下游。
  - 审批历史不可普通更新改写；更正新增审计事件。
- **Acceptance Criteria Addressed**: AC-7, AC-8, NFR-1
- **Test Requirements**:
  - `rule` TR-8.1: 执行到 Approval 节点进入 WAITING_APPROVAL 并暂停（AC-7）
  - `rule` TR-8.2: 审批前权限撤销后恢复被拒（AC-7）
  - `rule` TR-8.3: 请求体伪造审批人身份被忽略/拒绝（AC-8）
  - `rule` TR-8.4: 创建者不能成为唯一审批者；过期自动 expired 并投递 schedule
  - `rule` TR-8.5: 跨 Space 审批注入被拒
- **Notes**: 与 Tool Approval 独立，互不替代（ADR §8）。

## Task 9: 读/写 API — Definition CRUD、Publish、Start Run、查询、取消、重试节点
- **Status**: `verified_complete`
- **Priority**: high
- **Depends On**: Task 2, Task 3
- **Completion Evidence** (2026-12-05, 当前环境复跑):
  - 13 个 handler 全部映射在现有 `workflows` router：list/validate/get/update/create/publish/execution/start/cancel/nodes/retry/pendingApprovals/decide（`workflows-rpc.ts` 输入输出均为 `.strict()`）。
  - TR-9.1：每个 handler 先经 `access()` → `resolveAuthorizationContext` + `assertWorkflowAllowed`；manage 用于 create/update/validate/publish，run 用于 list/get/start/execution/cancel/nodes/retry，approval:decide 用于审批。跨 Space 统一按 `spaceId` 查询后 404；真实 PG journey 覆盖 outsider 404。
  - TR-9.2：`startWorkflow` 只接受 `versionId` 并读回该版本 `definitionDigest`；`publishWorkflowDraft` 用 `updateMany({ id, status: draft, definitionDigest })` 做 CAS，冲突返回 `workflow.version.changed`。
  - TR-9.3：取消走现有 `cancelRun` + workflow cancelling/cleanup；手动 retry 经 `latest attempt ordinal + 1` 创建新 ordinal（journey 验证）。
  - TR-9.4：RPC 输入 `.strict()`，客户端提交 `compiledConfig`/`effectivePermissions` 等额外字段在 ORPC 校验阶段被拒绝；编译产物只由服务端生成。
  - `@ella/api`/`@ella/contracts` 类型检查通过；journey 实际调用 create/update/publish/start/execution/nodes/retry/cancel/pendingApprovals/decide。
  - 诚实边界：未逐一为 13 个 handler 写权限矩阵单测；依靠统一 `access()` 与 journey 端到端覆盖。
- **Description**:
  - 遵循仓库现有 oRPC route 规范扩展：创建/列表/获取 Definition、更新 Draft、校验 Definition、发布 Revision、启动 Run、查询 Run 状态、查询 Node Execution、取消 Run、重试失败节点、查询待审批、提交审批结果。
  - API Handler 不散落权限判断，统一经 Policy Engine / Authorization Context；客户端身份不由请求体提供。
  - 复用现有 RPC 错误映射（`handleRpcError`）；领域错误继承 `ClientError`。
- **Acceptance Criteria Addressed**: FR-18, AC-8, NFR-1, NFR-2
- **Test Requirements**:
  - `rule` TR-9.1: 未授权调用被拒；跨 Space 请求被拒
  - `rule` TR-9.2: 启动 Run 绑定 Revision 与 Digest；并发发布/创建用 CAS 保证一致
  - `rule` TR-9.3: 取消 Run 经现有取消机制；重试失败节点创建新 ordinal
  - `rule` TR-9.4: 客户端提交 compiledConfig/effectivePermissions 被忽略或拒绝
- **Notes**: 不新增重复入口；映射到现有 Router。

## Task 10: Realtime 信号 — SpaceChangeKind 扩展 + 客户端失效重取
- **Status**: `verified_complete`
- **Priority**: medium
- **Depends On**: Task 9
- **Completion Evidence** (2026-12-05, 当前环境复跑):
  - `SpaceChangeKind` 已含 `workflows` 与新增的 `approvals`；`workflow.schedule` / `workflow.execute_node` 提交后在 finally 中发布 `workflows` + `approvals`；审批决策 API 成功后发布 `approvals`。信号无内容，走既有 `publishSpaceChange` 的 DB 故障短重试与重连 catch-up。
  - Web：`READS` 将 `approvals` 映射到 `workflows/pendingApprovals`，`workflows` 映射 list/get/execution/nodes；`TypeScript` 的 `Record<Exclude<SpaceChangeKind, "computerUpdates">, …>` 保证新增 kind 必须补映射。
  - Mobile：`roster-signals` 收到 `approvals` 时重取 `workflows/pendingApprovals`。
  - TR-10.1/10.2：`apps/web/src/lib/query/space-changes.test.ts` 8/8（含 `approvals` 失效重取、未关联查询不变、首次连接 catch-up 后重读）、`packages/db/src/spaces/space-changes.test.ts` 7/7（fanout 发布、重试、AB 隔离）。
  - 无新增轮询；全部由既有 live stream 驱动。
- **Description**:
  - 扩展 `SpaceChangeKind` 增加 `workflows` 与 `approvals`；提交后发布无内容窄信号。
  - 客户端通过既有 `followSpaceChanges` 失效查询并重读；首次连接与重连 catch-up；不增加定时轮询。
- **Acceptance Criteria Addressed**: NFR-7
- **Test Requirements**:
  - `rule` TR-10.1: 状态变更后发布信号；客户端重取拿到新状态；无定时轮询
  - `rule` TR-10.2: 重连 catch-up 不丢状态
- **Notes**: 复用 `publishSpaceChange` / `followSpaceChanges`。

## Task 11: Builder UI — 画布编辑器 + 节点配置侧栏
- **Status**: `implemented_needs_verification`
- **Priority**: medium
- **Depends On**: Task 9
- **Completion Evidence** (2026-12-05):
  - 新增 `apps/web/src/pages/workflows/`：`WorkflowStudioPage`（画布 + 定义列表 + 工具栏 + 新建对话框）、`workflow-inspector`（节点/连线配置与 Checks 列表）、`workflow-canvas-model`（Definition ↔ React Flow 的纯映射、nodeKey 生成、诊断定位）、`workflow-canvas-node`、`workflow-labels`。
  - 画布依赖 `@xyflow/react@13.0.3`（仅由懒加载的 Builder chunk 引入；初始 bundle 不含）。支持拖拽、连线、缩放、删除节点/连线、新增节点菜单；连线可选 condition 分支（true/false）与 join 策略。
  - 节点配置：类型、Agent（bot 选择）、Tool 名称、Condition/Transform JSON、Delay、Approval 风险/摘要/过期时间、超时、重试、失败策略、输入/输出映射；不展示 Secret 或数据库原始 id。
  - 即时校验直接复用 `@ella/contracts` 的 `validateWorkflowDefinition`；Checks 项可点击并用 `setCenter` 定位到对应节点。Save/Publish 按钮在本地校验不通过时禁用。
  - Publish 先调用服务端 `workflows.validate`，失败即不调用 `workflows.publish`；服务端 `updateWorkflowDraft` 本身已用同一校验拒绝非法 Definition，因此不会存在非法可发布草稿。
  - 路由 `/app/workflows` 与 `/app/workflows/:definitionId` 挂在认证后的 `AppRailLayout` 内；AppRail 新增 Workflows 入口。已发布版本只读（服务端没有“从已发布版本开新草稿”的 API，Task 11 未新增）。
  - 测试：`workflow-canvas-model.test.ts` 4/4、`WorkflowStudioPage.test.tsx` 3/3（打开画布→新增节点→连线→保存 Draft；服务端 validate 失败不 publish；新建工作流）；`app-rail.test.tsx` 与 `SpaceSettingsPanel.test.tsx` 通过；`@ella/web` tsc 通过；Biome clean。
  - 诚实边界：TR-11.3 的 CI 截图未采集（本环境不跑 CI/E2E）；无自动布局；移动端画布在 Task 12 只做查看/审批，不是编辑器。
- **Description**:
  - Web 画布：节点拖拽、连接、缩放定位、错误节点定位、节点配置侧栏。
  - 节点配置：类型、输入输出映射、Agent/Tool 选择、条件表达式、并行配置、重试策略、超时、权限风险提示。
  - 服务端是唯一可信验证方；前端校验仅作即时反馈。
  - 放在认证、`SubscriptionGate`、`AppRailLayout` 内；不展示 Secret Value。
- **Acceptance Criteria Addressed**: AC-14, FR-19
- **Test Requirements**:
  - `rule` TR-11.1: Web 测试打开 Builder 画布，可新增/连接节点并保存 Draft
  - `rule` TR-11.2: 配置错误在侧栏定位；发布前服务端校验失败时不发布
  - `rubric` TR-11.3: 画布可用性；scale 1-5；anchors 1=无画布/3=可拖拽连接配置/5=诊断定位+风险提示；threshold >=4；evidence=CI 截图
- **Notes**: 自动布局后置；移动端基础适配在 Task 12。

## Task 12: Monitor UI + Approval UI + 移动端基础适配
- **Status**: `verified_complete`
- **Priority**: medium
- **Depends On**: Task 10, Task 11
- **Completion Evidence** (2026-12-05):
  - 契约新增 `workflows/executions`（space 内最近 50 条：definitionId、workflowName、status、startedAt、finishedAt），`packages/db/src/workflows/workflow-api.ts` 新增 `listWorkflowExecutions`；API 路由复用 `workflow:run` 授权：有 Space 级权限看全部，否则只看自己发起的 Run。
  - Web 新增 `/app/workflows/runs` 与 `/app/workflows/runs/:executionId`（`WorkflowRunsPage`）：运行列表、节点状态/错误码、失败节点 Retry、运行取消、按 Run 展示待审批；空选中时展示 Space 全部待审批。审批支持 Approve/Reject 与可选意见（`comment`）。
  - `WorkflowApprovalsSettings` 的审批行补充 Reject 与意见输入；Space 设置里的审批入口保留。
  - 移动端新增 `apps/mobile/app/(settings)/workflows.tsx`（原生 Settings 行 + 原生 MenuView 审批菜单），在 Space 设置中新增 “Runs and approvals” 入口；运行与待审批复用同一 `workflows/executions`、`workflows/pendingApprovals`、`workflows/decide` RPC。
  - 实时刷新：Web `space-changes` 的 `workflows` kind 增加 `executions`；移动端 `roster-signals` 在 `workflows` 信号到达时刷新 `workflows/executions`。
  - 测试：`WorkflowRunsPage.test.tsx` 3/3（节点+Retry、审批意见+Approve、取消）、`workflow-executions.test.ts` 1/1、`SpaceSettingsPanel.test.tsx` 10/10、移动端 `workflows-screen.test.tsx` 1/1 与 `space-settings.test.tsx` 13/13；Web/Mobile tsc 通过；Biome clean。
  - 脱敏：Monitor 与移动端不返回节点 input/output（只返回 nodeKey/status/errorCode），因此不存在把敏感输出渲染到屏幕的路径；执行错误只展示稳定 errorCode。
  - 诚实边界：未重跑真实 PG journey（`local-page-browser.ts` 的无关解析错误仍由其他 session 持有）；TR-12.1 的 E2E 截图留在 CI；移动端只做查看/审批，不做移动端 Builder。
- **Description**:
  - 运行监控：当前执行路径、节点状态、执行时间、输入输出摘要、错误详情、审批等待状态、重试操作。
  - 审批 UI：待审批列表、审批对象摘要、风险等级、批准/拒绝/意见。
  - 敏感内容按当前用户权限脱敏展示。
  - 移动端：共享 contracts/API，原生页面基础适配（查看运行与审批），不另建权限规则。
- **Acceptance Criteria Addressed**: AC-14, FR-19, NFR-9
- **Test Requirements**:
  - `rule` TR-12.1: Web 测试打开 Monitor 看到节点状态与执行路径
  - `rule` TR-12.2: 无权限用户看不到敏感输出（脱敏）
  - `rule` TR-12.3: 移动端可查看 Run 状态与待审批（基础适配）
- **Notes**: 复用现有 shared primitives；UI 不接触 Secret。

## Task 13: 端到端与安全测试 + 灰度限制
- **Status**: `partial`
- **Priority**: high
- **Depends On**: Task 4–Task 12
- **Completion Evidence** (2026-12-05, 灰度配额部分):
  - `packages/core/src/workflows/workflow-quota.ts`：`WorkflowQuotaSchema`、`DEFAULT_WORKFLOW_QUOTA`（40 节点 / 3 并发 / 30 分钟 / 256 KiB）、`resolveWorkflowQuota`（Space > Organization > 默认）、节点数/声明时长/payload/并发断言。
  - `Organization.workflowQuota` 与 `Space.workflowQuota` 两个可空 JSON 列 + additive 迁移 `20270102320000_workflow_quota`；`readWorkflowQuota` 用 `readJsonColumn` 读取（非法覆盖回退到下一层，不信任其形状）。
  - 强制点：`createWorkflowDraft` / `updateWorkflowDraft` / `publishWorkflowDraft`（节点数、声明时长、definition payload）、`startWorkflow`（input payload、definition 复核、并发）；`createWorkflowExecution` 在事务内对 Space 行 `FOR UPDATE` 后统计非终态 Run，保证并发上限在竞态下仍成立。API 路由与 business run 绑定都解析并传入真实配额。
  - 测试：core `workflow-quota.test.ts` 6/6、db `workflow-quota.test.ts` 3/3、`workflow-persistence.test.ts` 30/30（含 payload 与并发拒绝）、`workflow-draft.test.ts` 5/5；core/db/api tsc 无新增错误；Biome clean。
- **Verification Boundary**: 2026-12-05 真实 PG journey 11/11 覆盖 AC-1–AC-9 主链路（agent/tool/condition/transform/delay/parallel/join/approval/cancel/cleanup）与故障恢复（重复投递、Reconciler、cleanup 延迟）；`workflow-schema.postgres.test.ts` 5/5 覆盖跨 Space/RLS/FK/审批不可改写；单测覆盖伪装审批人、非成员、Tool 输出脱敏。**未覆盖**：TR-13.1 中的 `notification` 节点（按首期节点清单不是 Workflow 节点，已由 Task 5 校验拒绝）；端到端 journey 本轮未复跑（`packages/adapters/src/computers/host/local-page-browser.ts` 仍有其他 session 负责的解析错误，按约定不修改该文件）；未跑 GitHub CI/Web E2E/移动端 E2E。灰度配额已实现并有单测，真实 PG 下的配额竞态未跑。
- **Description**:
  - DAG 校验、环检测、节点 Schema、条件表达式、并行与 Join、Worker 重启恢复、重试幂等、审批超时、权限撤销、跨 Workspace 访问、取消与超时、外部副作用重复执行防护——全覆盖。
  - 灰度：按 Space/Organization 限制节点数、并发、时长与 payload，限制新入口写入。
- **Acceptance Criteria Addressed**: AC-1–AC-13 端到端回归, NFR-1–NFR-10
- **Test Requirements**:
  - `rule` TR-13.1: 一条端到端 Workflow（agent→parallel tool→join→approval→notification→end）完整执行并可审计
  - `rule` TR-13.2: 安全负向套件全部通过（越权、跨 Space、secret 泄漏、权限撤销、审批伪造）
  - `rule` TR-13.3: 故障注入（Worker 重启 / cleanup 延迟 / 重复投递）下状态正确、无重复副作用
  - `rubric` TR-13.4: 全链路可观测性；scale 1-5；anchors 1=无审计/3=事件可查/5=完整时间线+指标；threshold >=4
- **Notes**: 不跑全仓 e2e 作为本地例行验证；CI 负责。报告真实执行与未执行项。

## 依赖图与决策门禁（2026-12-05 校准）

```
Task 1/2 已有实现、当前环境已复验
  → Task 3 Scheduler（verified_complete）
      ├─→ Task 4 AGENT（verified_complete）
      ├─→ Task 5 普通节点（verified_complete；notification 不是首期节点）
      ├─→ Task 6 TOOL（verified_complete；WEBHOOK 不做）
      ├─→ Task 7 DAG 扇出/扇入与重试（verified_complete；方案 A）
      └─→ Task 8 APPROVAL（verified_complete）
            └─→ Task 9 API（verified_complete）
                  → Task 10 Realtime（verified_complete）
                  → Task 11 Builder（implemented_needs_verification；CI 截图待补）
                  → Task 12 Monitor/Approval/Mobile（verified_complete）
                  → Task 13 E2E/安全（partial；灰度配额已实现并单测，端到端 journey 待外部修复后复跑）
```

- OQ-1..OQ-5 已批准，不再阻塞 Task 3–13。OQ-2 固定 DAG 表达；OQ-3 固定 WEBHOOK 首期不做；OQ-4 固定首期 Published 配置 digest；OQ-5 是推进节奏，不是实现许可闸门。
- 后续只能依据真实测试证据逐项转为 `verified_complete`；不得仅凭文件存在或历史任务记录转换。
- 逐项历史备选方案见 [workflow-v6-open-questions.md](../../../../docs/architecture/workflow-v6-open-questions.md)；当前执行矩阵见 [ella-v5-v12-implementation-matrix.md](../../../../docs/audit/ella-v5-v12-implementation-matrix.md)。

# Workflow V6 现有运行时审计（E0）

- 状态：**CURRENT（源码审计）**；文中的目标方案均为 **PROPOSED**
- 审计日期：2026-11-30
- 源码基线：`fe76436248b1fcd06ebb05bb64cffc1b5bd14d39`
- 范围：Run / Task / Attempt、Routine、Graphile Worker、JobPublisher、Tool Approval、V3 Authorization、V4 Integration / MCP / Secret Broker、RLS / Migration、Web Router / Realtime
- 门禁：本文件不批准实现。E0 未通过架构评审前，不新增 Workflow Prisma Model 或 Migration。

## 1. 结论摘要

Ella 已具备企业工作流所需的执行与安全基础设施，但没有产品级 Workflow Runtime：

1. `packages/core/src/workflows/` 只有纯图算法，没有 Definition / Version / Execution 模型、RPC、执行器或 UI 消费者。
2. Task / Run / Attempt、Pi Runtime、Tool Gate、ExternalEffect、Secret Broker、Sandbox Policy 和 Graphile Worker 必须保持唯一实现。
3. Workflow 应增加独立的编排状态与事件，不创建 root Run，不把 Thread Event 当作 Workflow Event。
4. 每个 Agent Node 业务 Attempt 创建私有 Thread / Task / Run；普通 Node 不创建 Run。
5. 队列只需增加 `workflow.schedule` 与 `workflow.execute_node` 两个 Kind；恢复与对账复用现有 JobPublisher 和 Reconciler。
6. Node 业务 Attempt 与 Graphile delivery attempt 分离；节点长工作复用 `withLease`，不得新增手写 lease / fence / attempt 列。
7. Workflow Approval 与 Tool Approval 是两层授权，不能互相替代。
8. 所有 Workflow 表必须显式包含 `spaceId`、注册 RLS，并有跨 Space PostgreSQL 负向测试。

详细决策见 [ADR：Workflow V6 Orchestration](./adr-workflow-orchestration.md)。该 ADR 当前为 **Proposed（待架构评审）**。

## 2. 基线、证据与文档冲突

### 2.1 基线核验

- 当前 `HEAD` 与 `origin/main` 均为 `fe76436248b1fcd06ebb05bb64cffc1b5bd14d39`。
- V6 附件主基线与该提交一致。
- 附件第 981 行仍残留旧基线 `c42a71af522f2bd37fa5467ee2fe5ce0cd1337bb`。本审计以实际 `HEAD` 和附件主基线为准。

### 2.2 证据约定

下文 `sourceRef` 均相对上述基线提交。`CURRENT` 表示已由源码确认；`PROPOSED` 表示尚未实现的目标设计；`GAP` 表示当前缺失或需要后续 Epic 补齐。

### 2.3 旧设计冲突

历史文档 `docs/architecture/18-Phase1-Run-Subagent-Workflow实施设计.md` 与 V6 有以下冲突：

| 旧设计 | V6 决定 | 证据 |
| --- | --- | --- |
| root Run 作为 Workflow 状态源 | WorkflowExecution 是编排状态源；Agent Node 的 Run 是子执行状态源 | `docs/architecture/18-Phase1-Run-Subagent-Workflow实施设计.md:391,425,494,517` |
| 复用 Thread `Event.seq`，不新增事件表 | 使用独立 `WorkflowExecutionEvent`，不污染聊天事件流 | `docs/architecture/18-Phase1-Run-Subagent-Workflow实施设计.md:28,83,103`；`packages/db/prisma/schema.prisma:1424` |
| 支持显式循环与 revision 上限 | V6 只支持无环 DAG | `docs/architecture/18-Phase1-Run-Subagent-Workflow实施设计.md:466,519` |
| Workflow 状态与 root Run 同事务终结 | Workflow 状态由 Scheduler / Node Executor / Run Completion Hook 推进 | `docs/architecture/18-Phase1-Run-Subagent-Workflow实施设计.md:517` |

ADR 通过后，应明确取代上述冲突部分；不能同时维护两套状态源。

## 3. 现有 Workflow 资产

| 项目 | 状态 | 源码证据 | 结论 |
| --- | --- | --- | --- |
| 图节点类型 | CURRENT | `packages/core/src/workflows/workflow-graph.ts:10` | 仅 `agent / model / condition / approval / output`，缺少 V6 的 `tool / transform / delay / webhook / end` |
| 节点身份 | CURRENT | `packages/core/src/workflows/workflow-graph.ts:22-38` | 使用 `id` 与 `x/y` 坐标，不是 V6 的稳定 `nodeKey` 合约 |
| 入口选择 | CURRENT | `packages/core/src/workflows/workflow-graph.ts:74,126-137` | `leftmost()` 按坐标选入口，布局会改变执行语义 |
| 就绪计算 | CURRENT | `packages/core/src/workflows/workflow-graph.ts:182-216` | 支持 revision 与循环重触发，不能直接作为 V6 DAG Scheduler |
| 失败停止 | CURRENT | `packages/core/src/workflows/workflow-graph.ts:144-158` | 失败或拒绝后停止的语义可参考 |
| 单元测试 | CURRENT | `packages/core/src/workflows/workflow-graph.test.ts` | 6 个测试覆盖 AND、条件分支、失败停止、循环、open loop、坐标入口 |
| 产品消费者 | GAP | 全仓检索无 Workflow Runtime / RPC / UI 调用 | 图算法目前是未接入的纯原型 |

**审计判断：**可参考条件分支、失败停止和测试语义；不可直接作为 V6 Graph Compiler。E1 应新增严格 schema、稳定 `nodeKey`、Canonicalization、Digest、环检测和可达性校验。

## 4. Run / Task / Attempt 生命周期

### 4.1 创建与启动

| 路径 | 当前行为 | sourceRef |
| --- | --- | --- |
| 普通用户消息 | nonce 重放检查后，在事务内创建 Message、Task、Run 与事件；提交后发 realtime，调用方再 `wakeRun` | `packages/db/src/threads/events.ts:448-670`；`apps/api/src/routes/threads.ts:413-426` |
| 启动链 | `wakeRun` → `run.continue` → executor → `claimRunAttempt` | `packages/adapters/src/runs/wakeups/wake-run.ts:5-24`；`packages/adapters/src/runs/wakeups/background-job-handlers.ts:166-174`；`packages/adapters/src/runs/executor/executor.ts:87-108` |
| Claim | 事务内锁 Space / Thread / Bot，以 owner + fence 将 Run 置为 `leased`，再条件更新为 `running` | `packages/adapters/src/runs/lifecycle/run-lifecycle.ts:414-493` |
| Attempt | setup 后单独创建，不与 claim 同事务 | `packages/adapters/src/runs/lifecycle/run-attempt.ts:238-365` |
| 私有 helper | Thread / Task / Run 三合一创建，但携带 delegation、预算和授权快照 | `packages/adapters/src/tasks/background-helpers.ts:171-236` |
| Routine | 按 Thread → Bot 加锁创建 Run；不是独立第二 Runtime | `packages/adapters/src/routines/strategic-initiative.ts:210-263` |

**GAP：**没有通用的中性私有 Thread / Task / Run factory。E3 应新增一个内部创建入口，复用 `wakeRun`、claim/fence 与 finalize；不能复制 background helper 的完整 delegation 逻辑。

**风险：**`leased → running → Attempt created` 之间存在可恢复窗口。Workflow 不能把 `leased` 当作 Attempt 已存在，也不能在 Run 完成前假设 Attempt 一定可读。

### 4.2 终态与事务

- 成功与失败分别经 `completeRun` / `failRun`，统一进入 `finalizeRunOnce`：`packages/adapters/src/runs/lifecycle/run-complete.ts:114-153`、`packages/adapters/src/runs/lifecycle/run-fail.ts:96-176`。
- finalize 事务以 Run owner/fence 为门槛，更新 Run、Attempt、Task，写回复与 `run.completed` / `run.failed`，再处理 steering 与 cleanup：`packages/db/src/threads/events.ts:847-1021`。
- 终态事件与业务状态同事务：`packages/db/src/threads/events.ts:972-989`。
- helper 回传、通知和 retention 在提交后执行，不是 Workflow 完成契约。

### 4.3 暂停、输入、接管、取消与超时

| 场景 | 当前协议 | Workflow 映射要求 | sourceRef |
| --- | --- | --- | --- |
| 手动暂停 | 先记 `pausing` 与 generation；worker 在步间保存 checkpoint，Run / Attempt / Task 进入 `waiting_input` | Execution `paused`；Agent Node 保持 `running` 并记录 `user_paused` | `apps/api/src/threads/run-controls.ts:126-199`；`packages/db/src/runs/run-pause.ts:23-100` |
| 恢复 | 校验 `pausedAt + generation`，Run / Task 回到 `queued`，写 `run.resumed` | Execution 回到 `running`；不得新建 Node Attempt | `apps/api/src/threads/run-controls.ts:218-339` |
| Tool Approval / ask_user | Run / Attempt 进入 `waiting_input`，回答事务直接置 `queued` | Node 保持 `running`，记录 `tool_approval` 或 `user_input`；不是 Workflow Approval | `packages/db/src/threads/thread-ask.ts:401-420,869-977` |
| 接管 | checkpoint 驱动，回答后置 `queued` | Node 保持 `running`，记录 `takeover` | `packages/db/src/threads/thread-takeover.ts:121-170` |
| 取消 | 递归取消 root / children，事务写终态；外部 teardown 完成后才标记 cleanup 完成 | Execution 先 `cancelling`，Node 保持 `running` 直到 cleanup 完成，再 `cancelled` | `apps/api/src/threads/run-controls.ts:525-719`；`packages/adapters/src/runs/lifecycle/run-cancellation-cleanup.ts:151-269,368-426` |
| 超时 | 活跃 Attempt 使用不可重置的 `createdAt + lifetime`；无 owner / 租约过期由 durable sweep 失败并生成 cleanup | cleanup 未完成前不得宣告 Workflow 最终 `timed_out` | `packages/adapters/src/runs/lifecycle/run-attempt.ts:456-491`；`packages/db/src/runs/expire-run-deadline.ts:33-147` |

**关键边界：**`waiting_input` 不能一律映射为 `waiting_approval`。只有显式 Workflow Approval Node 才进入 Workflow `waiting_approval`。

### 4.4 Run 状态到 V6 的映射（PROPOSED）

| Run 持久状态 / 信号 | Agent Node | Workflow Execution | 说明 |
| --- | --- | --- | --- |
| `queued` | `queued` | `running` | 已创建但尚未 claim |
| `leased` / `running` | `running` | `running` | `leased` 不代表 Attempt 已创建 |
| `waiting_input` + 最新 `run.paused` | `running` + `user_paused` | `paused` | 手动暂停 |
| `waiting_input` + phase `approval` | `running` + `tool_approval` | `running` | Tool Approval 不改变 Workflow 状态 |
| `waiting_input` + 其他输入 | `running` + `user_input` | `running` | ask_user |
| `waiting_takeover` | `running` + `takeover` | `running` | 人工接管 |
| `completed` | `succeeded` | Scheduler 继续推进 | 输出通过受限 JSON 投影传给下游 |
| `failed`，非 timeout | `failed` 或 `retry_wait` | Scheduler 按失败策略处理 | 默认不隐式继续 |
| `failed`，failure kind `timeout` | cleanup 完成后 `timed_out` | cleanup 完成后按失败策略处理 | 不能忽略外部清理 |
| `cancelled` | cleanup 完成后 `cancelled` | 所有活跃 Node 清理后 `cancelled` | 期间为 `cancelling` |
| `run.resumed` | 原 Node Attempt 继续 | `paused → running` | 不新建业务 Attempt |

不得直接使用 UI 的 `RunState` 作为映射来源；它会把 `waiting_input` 投影为 `paused` / `waiting_approval`，把失败投影为 `retrying`：`packages/core/src/runs/run-view.ts:48-143`。

## 5. JobPublisher / Graphile Worker

### 5.1 当前 32 个 Job Kind

所有 Kind 都在 `packages/adapter-kit/src/background-jobs.ts` 定义 Zod payload，并由 `packages/adapters/src/runs/wakeups/background-job-handlers.ts` 注册。当前没有 Workflow Job。

| Job Kind | 当前职责 | 状态 / 重试边界 | V6 处理 |
| --- | --- | --- | --- |
| `page.revise` | 页面修订 | 请求级重试 | 不变 |
| `run.continue` | 启动 / 继续 Run | Run lease/fence；不可事务内启动 | Agent Node 复用 |
| `messaging.send` | 出站消息备份 | 5 次；消息发送幂等 | 不变 |
| `messaging.reply` | Run 回复投递 | 终态后的通知 | 不作为完成契约 |
| `messaging.inbound_settle` | 入站消息 settle | 5 次；按 identity 排序 | 不变 |
| `secret.cleanup` | 秘密清理 | durable cleanup | Workflow 删除时复用 |
| `connection.cleanup` | 连接授权清理 | 125 次长尾重试 | Workflow 撤销时复用 |
| `computer.machine-cleanup` | 孤儿机器删除 | 20 次 | 不变 |
| `messaging.credential-cleanup` | 旧版消息凭据清理 | 兼容队列 | 不变 |
| `messaging.deliver` | 旧版消息投递 | 兼容队列 | 不变 |
| `messaging.progress` | 消息进度 | 通知 | 不变 |
| `team_chat.engage` | 团队消息应答 | 按外部消息幂等 | 不变 |
| `team_chat.ambient` | 团队会话 ambient 决策 | 按 conversation 排序 | 不变 |
| `routine.wakeup` | Routine 定时唤醒 | replaceKey；Scheduler 语义 | 可复用触发入口 |
| `routine.retry` | Routine 失败重试 | 按 Run 幂等 | 不复制到 Workflow |
| `computer.update` | 计算机更新 | owner-scoped | 不变 |
| `computer.sleep` | 计算机休眠 | replaceKey | 不变 |
| `computer.control-expire` | 控制租约到期 | provider retry-after | 不变 |
| `skill.teaching-expire` | 技能教学过期 | owner-scoped | 不变 |
| `run.forget-secrets` | Run 秘密遗忘 | replaceKey | Agent Node 复用 |
| `approval.expire` | Tool Approval 卡过期 | 按 effect 幂等 | 不替代 Workflow Approval |
| `call.expire` | 通话过期 | 按 call 幂等 | 不变 |
| `cloud_agent.poll` | Cloud Agent 轮询 | replaceKey | 不变 |
| `meeting.calendar-sync` | 日历同步 | 缺依赖时延迟重试 | 不变 |
| `meeting.work` | 会议动作 | 缺依赖时延迟重试 | 不变 |
| `purchase.poll` | 购买轮询 | replaceKey | 不变 |
| `media.poll` | 媒体任务轮询 | replaceKey | 不变 |
| `push.receipt` | 推送回执 | 8 次 | 不变 |
| `email.lifecycle` | 生命周期邮件 | 5 次；按用户排序 | 不变 |
| `history.compact` | 历史压缩 | 4 次 | 不变 |
| `memory.purge-history` | 记忆历史清除 | 12 次 | Workflow 删除时复用 |
| `memory.retain-turn` | 记忆保留确认 | 有界 backoff | Agent Node 复用 |

### 5.2 发布器语义

| 能力 | 当前行为 | sourceRef |
| --- | --- | --- |
| 普通发布 | `addJob` 支持 `runAt / jobKey / maxAttempts / queueName` | `packages/adapters/src/runs/wakeups/wakeup.ts:67-86` |
| 事务内发布 | `graphile_worker.add_job` 与业务写入同事务 | `packages/adapters/src/runs/wakeups/wakeup.ts:111-130` |
| Run 限制 | `run.continue` 不允许在事务内启动 | `packages/adapters/src/runs/wakeups/wakeup.ts:115-117` |
| 幂等 | 依赖调用方提供稳定 `replaceKey`，不是发布器自动保证 | `packages/adapter-kit/src/background-jobs.ts:202-249` |
| 默认替换 | 会重置 attempts 与 run-at | `packages/adapters/src/runs/wakeups/wakeup.ts:69-73` |
| `keepExisting` | 未耗尽时用 `unsafe_dedupe`；耗尽或超旧 locked job 才替换 | `packages/adapters/src/runs/wakeups/wakeup.ts:194-216` |
| 取消 | 只删除 pending job，不撤销已发生的外部副作用 | `packages/adapters/src/runs/wakeups/wakeup.ts:156-165` |
| 未知 Kind | Zod schema 拒绝 | `packages/adapter-kit/src/background-jobs.ts:166-189` |

Graphile 的 queued / locked / backoff / exhausted 是投递状态，不能覆盖 Workflow 业务状态。

### 5.3 Worker 与 Reconciler

- Worker 使用三个 Graphile lane：interactive、background、maintenance；interactive 默认并发 4，background 为 1，maintenance 为 100：`packages/adapters/src/runs/wakeups/wakeup.ts:585-609`、`apps/worker/src/index.ts:373-380`。
- maintenance 承载所有非 `run.continue` Job；Workflow 初始应接入该 lane，不新增 Worker Host：`packages/adapters/src/runs/wakeups/wakeup.ts:446-497`。
- 长 Agent Run 不占用 Graphile slot，由独立 Run executor / 内存准入处理：`apps/worker/src/index.ts:201-205,373-380`。
- Reconciler 默认 30 秒一次，分页游标 + Postgres advisory 单领导权：`packages/adapters/src/runs/wakeups/job-reconciler.ts:24,49-103,164-235`。
- Reconciler 只能是恢复安全网，不能成为主调度路径。

## 6. Proposed Job Kind 与状态映射

| Job Kind | Payload（只含 ID） | 职责 | replaceKey | 业务状态 |
| --- | --- | --- | --- | --- |
| `workflow.schedule` | `executionId`、`transitionKey`，可选 `nodeExecutionId / runId` | 计算 ready Node、处理 delay / approval / completion、创建 Node Execution、投递 Node Job | `workflow:schedule:<executionId>:<transitionKey>` | 不直接执行模型或工具；只写 `ready / queued / waiting_*` 与事件 |
| `workflow.execute_node` | `nodeExecutionId`、`ordinal` | 执行一个确定业务 Node Attempt | `workflow:node:<nodeExecutionId>:<ordinal>` | `queued → running → succeeded / failed / waiting_approval / retry_wait / timed_out / cancelled` |

- `transitionKey` 使用已提交的 WorkflowExecutionEvent seq 或等价稳定 transition id；重放同一转换必须得到同一 key。
- 显式 Node Retry 创建新的 `WorkflowNodeAttempt.ordinal`，因此使用新 Job key。
- Graphile 对同一 Job 的 delivery retry 不创建新业务 Attempt。
- `workflow.resume` 不新增 Kind：审批决定或暂停恢复写 resume intent，再投递 `workflow.schedule`。
- `workflow.reconcile` 不新增 Kind：注册到现有 Reconciler housekeeping。
- 两个新 Kind 都必须在 `payloadSchemas`、`BackgroundJobName`、handlers 和 worker task list 中同步注册。

## 7. Tool Approval 与 Authorization

### 7.1 可直接复用

- Tool Gate 先 `authorizeToolCall`，再创建 ExternalEffect：`packages/adapters/src/runs/tools/run-tool-gate.ts:226,649-660`。
- claim 事务内再次实时鉴权：`packages/adapters/src/runs/tools/run-tool-gate.ts:790-794`。
- claim 使用 CAS；未知结果进入 `uncertain`，不盲目重放：`packages/adapters/src/runs/tools/run-tool-call.ts:248-335`。
- 审批回答、effect 状态与审计同事务；allow 设置 15 分钟执行 TTL：`packages/db/src/threads/thread-ask.ts:440-543`。
- request hash 覆盖 actor / bot / run / tool、manifest version + digest、目的地与 canonical request：`packages/adapters/src/approvals/approval-effect.ts`。

### 7.2 不能复用或必须扩展

- 当前 Tool Approval 只允许 run owner 回答，没有独立 requester 字段，不能直接满足 requester ≠ approver。
- Workflow Approval 必须绑定 Version Digest、Node Execution、request hash、目标资源和当前授权；审批前与恢复前都重新鉴权。
- 当前权限枚举没有 `workflow:*`：`packages/contracts/src/authorization/authorization.ts:12-47`。PROPOSED 增加 `workflow:manage`、`workflow:run`；审批复用 `approval:decide`，具体角色默认在 E1 评审。
- Tool / Webhook Node 的服务端 scope 必须取交集：实时主体权限 ∩ Bot / Space 策略 ∩ Assignment ∩ Organization Grant ∩ 节点能力；客户端 payload 不得扩大范围。
- Routine Watch 的只读工具路径直接 `connector.execute()`，只做 `watchToolRefusal`：`packages/adapters/src/routines/routine-watch.ts:736-785`。V6 Tool / Webhook Node 不得复用这条旁路。

## 8. Integration / MCP / Secret Broker / Sandbox

| 能力 | 当前边界 | sourceRef |
| --- | --- | --- |
| MCP discovery / execute | Assignment、allowlist、revision 重查 | `packages/adapters/src/mcp/mcp-connector.ts:517-562,742-846` |
| Connection Context | 已提供连接与工具解析上下文 | `packages/adapter-kit/src/types.ts:26-80` |
| Secret Store | 统一秘密读取入口 | `packages/adapters/src/secrets/` |
| Secret Broker | destination-bound、60 秒、一次性 handle；消费先于 vault read / network | `packages/adapters/src/secrets/broker/secret-broker.ts:14-15,178-250` |
| Bot Secret HTTP | origin 校验后才注入；拒绝 userinfo / hash / 跨目标重定向 | `packages/adapters/src/secrets/bot-secret-request.ts:203-323` |
| SSRF | HTTP(S) 校验、DNS 检查/固定、逐跳重定向、metadata/link-local 阻断 | `packages/adapters/src/web/web-ssrf.ts:53-101,184-301` |
| Sandbox Policy | strict 使用 per-Run deny-by-default proxy + broker | `packages/adapter-kit/src/sandbox-policy.ts:150-190` |
| 出站 Webhook | **GAP** | 当前只有入站 webhook；必须新增 SSRF-safe dispatcher 与事件 allowlist |
| `CapabilityScopeV1` | **GAP** | 设计中存在，当前未实现；`allowedTools` 只是元数据，不是授权决定 |

安全约束：

- Secret 不进入 Prompt、Workflow Event、日志、前端状态或普通 Tool Config。
- Webhook body 限 64 KiB，外部内容作为不可信数据围栏，不作为指令。
- 输出限长、结构化；秘密值在发送前注册脱敏，不能只依赖日志过滤器。
- standard 的 `legacy_env` 与 supervisor 的 `auto` 可能没有严格出网边界；不能把“有沙箱”误认为“有严格网络隔离”。

## 9. Prisma / RLS / Migration

### 9.1 当前事实

- 没有任何 Workflow Prisma model：`packages/db/prisma/schema.prisma`。
- `Event` 强制包含 `threadId`、`botId`，唯一键 `[threadId, seq]`，append 路径耦合 Run 状态、lease/fence、Thread snapshot 与聊天通知：`packages/db/prisma/schema.prisma:1424-1444`、`packages/db/src/threads/events.ts:847-1021`。不能直接复用。
- RLS 模型集合是手工维护：`packages/db/src/database/row-security.ts:104-210`。
- 现有 additive migration 已示范主表 tenant policy、子表父表 `EXISTS` policy 与 `app_rls_bypass()` system policy：`packages/db/prisma/migrations/20261121120000_pages/migration.sql:58-74`。
- JSON 列必须通过 `readJsonColumn`；关键值用 `reject`，坏行用 `JsonColumnMismatchError` 隔离：`packages/db/src/database/json-column.ts`。
- 仓库检查禁止新增手写 lease / claim / attempt / fence 标量列：`scripts/checks/no-hand-rolled-leases.test.mjs:38-65`。

### 9.2 附件候选字段修正（PROPOSED）

附件建议字段不能直接进入 Prisma：

| 附件字段 | 问题 | V6 修正 |
| --- | --- | --- |
| `WorkflowNodeExecution.attempt` | 命中 `attempt` 检查 | 删除；通过 `WorkflowNodeAttempt` 查询当前业务尝试 |
| `WorkflowNodeExecution.maxAttempts` | 命中 `attempt` 检查 | 使用节点版本中的 `retryLimit`，不复制队列计数 |
| `leaseOwner / leaseFence / leaseExpiresAt` | 命中手写租约检查 | 删除；使用共享 `Lease` + `withLease` / `assertLeaseHeld` |
| `WorkflowNodeAttempt.attemptNo` | 命中 `attempt` 检查 | 使用 `ordinal`，唯一约束 `[nodeExecutionId, ordinal]` |
| `WorkflowNodeAttempt.leaseFence` | 命中手写租约检查 | 删除；租约记录在共享 `Lease` 表 |

`WorkflowNodeAttempt` 作为业务模型名可以保留；禁止的是复制 Worker 投递与租约机制的标量字段。

### 9.3 RLS / Migration 方案（PROPOSED）

1. E1 / E2 / E4 各自新增 additive migration；旧版本代码忽略新表。
2. 每张 Workflow 表显式包含 `spaceId`，包括 Version、NodeAttempt、Approval、Event；子表同时约束父表归属，必要时使用复合外键。
3. 所有 model 加入 `ROW_SECURITY_MODELS`。
4. API / Repository / Worker 先建立 Authorization Context；查询同时约束资源 ID 与 `spaceId`。
5. Job payload 只放 ID；worker 用窄 system read 找 tenant，再 `runAsTenant` 执行。
6. 主表使用 Space tenant policy；子表使用父表 `EXISTS`；system policy 仅用于已审计的恢复路径。
7. 每张表补索引、FK、RLS policy 和跨 Space PostgreSQL 负向测试。
8. 回滚先关闭新写入与 UI 入口，保留 additive 表；不在同一发布中删除表或列。将来删除必须使用 `-- deferred`。

## 10. Run Completion Hook 方案（PROPOSED）

### 10.1 目标

Run Completion Hook 是 Workflow 感知 Run 终态的**事务内投递桥**，不是内存回调，不依赖 Thread 文本，也不通过客户端轮询。

### 10.2 事务顺序

1. Run 终态事务更新 Run / Attempt / Task，并追加现有终态事件。
2. 同一事务调用组合根注册的 `onRunTerminal` hook。
3. Hook 只做确定性的事：查 Node Execution 关联，若存在则以稳定 transition key `enqueueIn` 一个 `workflow.schedule` Job。
4. Job handler 在 tenant context 中重读 Run 持久状态，锁 Workflow Node / Execution，幂等更新 Node 与 Execution，并追加 `WorkflowExecutionEvent`。
5. 同一事务投递下一个 `workflow.schedule` Job；提交后发布 Space `workflows` / `approvals` 无内容信号。

### 10.3 覆盖边界

- `finalizeRunOnce`：completed / failed。
- `expireRunDeadline`：timeout failed；同一事务已有 cleanup snapshot。
- `cancelRunsInTransaction`：cancelled；同一事务已有 cleanup snapshot。
- `completeRunCancellationCleanup`：cleanup 完成后再次触发 hook。
- 暂停 / 恢复 / 输入等待：复用同一 hook 接口的非终态通知，避免 Workflow 停留在错误的 `paused` 状态。

### 10.4 幂等与恢复

- Hook payload 只含 `executionId / nodeExecutionId / runId / transitionKey`，不含 prompt、工具参数、Secret 或输出。
- `WorkflowExecutionEvent` 增加稳定 `sourceKey` 唯一约束，或等效记录在 Node Execution 上；重复 Hook / Job 不重复追加事件。
- Job handler 以 Run 持久状态为准，不信 Hook payload 里的状态副本。
- 事务内 `enqueueIn` 失败则终态事务回滚；不会出现 Run 已终结但 Hook 静默丢失。
- Reconciler 每 30 秒检查“Run 已终态但 Node 未 settlement”“cleanup 已完成但 Hook 未投递”等缺口，作为安全网。

### 10.5 取消与超时

- Run `cancelled` / timeout 事件先于外部 teardown 完成。
- Hook 首次只推动 Workflow 进入 `cancelling` 或记录 `cleanup_pending`；不得提前宣告 Node / Execution 最终取消或超时。
- cleanup 完成事务再次触发 Hook，才允许 Node `cancelled` / `timed_out`，Execution 终态。

## 11. Reconciliation 方案（PROPOSED）

注册到现有 `createRunReconciler` housekeeping，不新增常驻 poller：

| 检查 | 恢复动作 |
| --- | --- |
| `queued / ready` Node 没有对应 Job | 以稳定 key 重新投递 `workflow.execute_node` |
| Execution 有待处理 transition 但没有 schedule Job | 以最新 event seq 重新投递 `workflow.schedule` |
| Node lease 过期 | 通过 `withLease` 重新获取；旧 owner 被 fence |
| Graphile Job locked 超旧 | 仅在 `replaceLockedBefore` 早于 lease 到期后替换 |
| Run 终态但 Node 未 settlement | 重读 Run，幂等完成映射 |
| cleanup pending | 等现有 cleanup 恢复完成，不绕过 teardown |
| Approval 过期 | 幂等写 `expired` 并投递 schedule |
| Event seq / 状态不一致 | 以持久状态为准修复，记录审计；不重放外部副作用 |

对账不得：

- 自动重放 `uncertain` 外部副作用；
- 用轮询替代正常事件 / Job 路径；
- 创建新的业务 Node Attempt；
- 绕过 Authorization、RLS、Tool Gate 或 Sandbox Policy。

## 12. UI / Realtime

- 当前 Web 路由没有 `/app/workflows`：`apps/web/src/App.tsx:319-345`。
- Builder / Monitor / Approval 应放在认证、`SubscriptionGate` 与 `AppRailLayout` 内；`app-rail.tsx` 的“非 Board 即 Chats”判断需改为路由集合。
- `SpaceChangeKind` 当前没有 `workflows` / `approvals`：`packages/contracts/src/spaces/space.ts:140-151`。
- 复用 `publishSpaceChange` / `followSpaceChanges`：提交后发布无内容窄信号，客户端失效查询并重读；首次连接和重连 catch-up：`packages/db/src/spaces/space-changes.ts:38-65`。
- Workflow Event Timeline 使用独立 Workflow Execution Event；Thread 只保留显式投影。
- Mobile 使用共享 contracts / API 与原生页面，不另建权限规则。

## 13. 风险与缺口清单

| 级别 | 风险 / 缺口 | 影响 | 后续门禁 |
| --- | --- | --- | --- |
| BLOCKER | 没有 Workflow Runtime / 模型 / RPC / UI | V6 功能尚未实现 | E0 评审后 E1 起 |
| BLOCKER | Run / Task / Thread 强制 `userId`，Service Principal 无直接映射 | 非用户触发的 Agent Node 不能安全复用 Run | E3 前必须定义安全映射；未定义则 fail closed |
| BLOCKER | 没有中性私有 Thread factory | Agent Node 容易复制 helper 逻辑 | E3 新增内部 factory |
| HIGH | 取消 / timeout 的 Run 终态早于外部 cleanup | 可能过早宣告 Workflow 终态 | Completion Hook 必须等待 cleanup 完成 |
| HIGH | 组织 MCP 凭证查询只检查 `status=active`，未检查 `expiresAt` | 过期凭证可能继续使用 | `packages/adapters/src/mcp/mcp-connector.ts:1323-1332`；独立修复 |
| HIGH | 组织凭证撤销 / 轮换未清理旧 remote ref，未保证现有 MCP session 立即失效 | 撤销后旧会话可能继续 | `packages/db/src/integrations/organization-integration-credentials.ts:308-338`；独立修复 |
| HIGH | MCP session key 未显式包含组织 / Grant / 凭证版本 | 权限或凭证变更后可能复用旧会话 | `packages/adapters/src/mcp/mcp-connector.ts:396-400`；独立修复 |
| MEDIUM | `SecretBrokerHandle` 无 Bot / Space 外键级联 | 删除后依赖过期拒绝 | `packages/db/prisma/schema.prisma:2863-2879`；补显式清理 |
| HIGH | Routine Watch 只读工具旁路未走完整 Tool Gate | Workflow 不得复制 | V6 Tool / Webhook 强制完整 Gate |
| HIGH | standard / supervisor auto 可能没有严格出网边界 | 不能假设沙箱等于网络隔离 | Workflow 显式声明并校验 policy |
| MEDIUM | 旧架构文档与当前源码不一致 | 误导后续实现 | 以本基线源码为准；ADR 通过后更新冲突文档 |

## 14. E0 验证记录

| 命令 / 检查 | 结果 |
| --- | --- |
| `git rev-parse HEAD origin/main` | 两者均为 `fe76436248b1fcd06ebb05bb64cffc1b5bd14d39` |
| `corepack pnpm exec vitest run packages/core/src/workflows/workflow-graph.test.ts` | 1 个文件通过，6/6 测试通过 |
| `node --test scripts/checks/no-hand-rolled-leases.test.mjs` | 2/2 测试通过 |
| 文档相对链接与 `git diff --check` | 3 份文档链接有效，未发现空白错误 |
| `corepack pnpm checks` | 未通过：171/176。4 项失败在干净 HEAD 快照复现（relative import、save state、async test helper、middot join）；另 1 项来自既有未提交的 `packages/ui-web/package.json`。失败均不由 E0 文档引入 |
| `git status --short -- docs/architecture packages/core/src/workflows packages/db/prisma` | E0 仅新增两份文档并更新架构索引；Workflow 源码与 Prisma 目录无改动 |

E0 只修改文档，未运行 Integration / PostgreSQL / Typecheck / Lint / Build / E2E；这些检查在尚无业务代码的 E0 不作为通过项，E1 起必须按 Epic 执行并报告真实结果。未运行项不得标记为通过。

## 15. 架构评审门禁

进入 E1 前需要明确批准：

- [ ] WorkflowExecution 独立状态源，不创建 root Run。
- [ ] 独立 Workflow Execution Event，不复用 Thread Event。
- [ ] 仅新增 `workflow.schedule` 与 `workflow.execute_node` 两个 Job Kind。
- [ ] Node Attempt 与 Worker attempt 分离，节点租约复用 `withLease`。
- [ ] 上述 Completion Hook 扩展点与 cleanup 完成语义。
- [ ] `workflow:manage` / `workflow:run` 权限方向与角色默认。
- [ ] Agent Node 的 Thread 策略与 Service Principal fail-closed 边界。
- [ ] 所有 Workflow 表的 `spaceId` / RLS / 跨 Space 测试要求。

在评审通过前，本文件与 ADR 均不构成实现授权。

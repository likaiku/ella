# ADR：Workflow V6 Orchestration 复用现有 Agent Runtime

- 状态：**Accepted**（2026-12-02，实施总文档批准 OQ-1 方案 A）
- 日期：2026-11-30
- 基线：`fe76436248b1fcd06ebb05bb64cffc1b5bd14d39`
- 关联审计：[Workflow V6 现有运行时审计](./workflow-v6-existing-runtime-audit.md)
- 决策记录：[V6 决策记录](../../.trae/specs/workflow-v6-orchestration/decisions.md)
- 生效条件：OQ-1 的 8 项已经批准，可以按 additive 迁移新增 Workflow 表。OQ-2 用边的 Join Policy，不新增 PARALLEL / JOIN 节点。OQ-3 首期不做 WEBHOOK 节点。OQ-4 首期只记录 Published 配置 digest。未写入决策记录的扩展仍然不做。

## Context

V6 需要多 Agent DAG、普通节点、人工业务审批、重试、取消、补偿和可观测执行。现有 Ella 已经有成熟的 Task / Run / Attempt、Pi Runtime、Graphile Worker、Tool Approval、V3 Authorization、V4 Integration / MCP / Secret Broker、Sandbox Policy 与实时订阅。

同时，现有 `packages/core/src/workflows/` 只是支持循环与坐标入口的图算法原型，没有产品 Runtime。若另建一套执行器、队列、授权或秘密通道，会形成双重状态源与安全旁路。

历史 Phase 1 设计提议 root Run、复用 Thread Event 并支持循环，与 V6 的无环 DAG 和独立 Workflow Execution 不一致。必须在本 ADR 中明确取舍。

## Decision Drivers

1. 复用现有强执行与安全边界，不重建 Agent Runtime。
2. Workflow 状态可恢复、可审计、可跨进程调度。
3. 普通节点不承担 Agent Run 的开销与语义。
4. 外部副作用必须幂等、可授权、可审计；结果不确定时不盲目重放。
5. 所有租户数据默认受 RLS 与 Authorization Context 约束。
6. 不引入第二套队列、轮询器或全局执行槽。
7. 每个 Epic 可独立交付、验证与回滚。

## Decision

### 1. 分层状态模型

采用以下模型：

```text
WorkflowDefinition
  └─ WorkflowVersion（不可变发布版本）
      └─ WorkflowExecution（一次编排执行）
          ├─ WorkflowNodeExecution（每个 nodeKey 一份逻辑状态）
          │   └─ WorkflowNodeAttempt（业务尝试历史）
          ├─ WorkflowApproval
          └─ WorkflowExecutionEvent（独立审计时间线）

WorkflowNodeAttempt（agent）
  └─ 私有 Thread → Task → Run → Attempt → 现有 Pi Agent Runtime
```

- `WorkflowExecution` 是编排状态源。
- Agent Node 的 `Run` 是该节点 Agent 工作的状态源。
- 普通 Node 不创建 Task / Run / Attempt。
- 不创建 root Run，不把 Workflow 状态塞进 Run 状态。
- Workflow 持久状态与 `WorkflowExecutionEvent` 同事务；事件用于审计与时间线，不引入完整 Event Sourcing。

Execution 状态为 `queued → running → succeeded | failed`，并可进入 `waiting_approval`、`paused`、`cancelling` 后恢复或终结。Node 状态为 `pending → ready → queued → running`，终态或等待态为 `succeeded / failed / waiting_approval / retry_wait / timed_out / cancelled / skipped / blocked`。Condition 未选分支为 `skipped`；因上游失败且策略禁止继续时为 `blocked`。

### 2. Graph Contract 与 Compiler

- 节点使用稳定 `nodeKey`；数组下标、画布坐标和节点 ID 都不作为执行身份。
- V6 节点类型为 `agent / tool / condition / transform / delay / approval / webhook / end`。
- 发布前校验 schema、引用、类型、尺寸、深度、环、可达性、Bot / Space 归属、连接器与工具可用性。
- 只支持无环 DAG，不提供循环。
- Condition 只激活匹配分支，其余分支 `skipped`。
- 多输入默认 `all_success`；不提供隐式失败后继续。
- 表达式只允许 `equals / not_equals / exists / contains / gt / gte / lt / lte / and / or / not`；禁止 `eval` 与 `new Function`。
- Transform 只允许受限 JSON Mapping / JSON Pointer / 模板插值。
- Canonical Graph 计算稳定 Digest；Execution 固定绑定 Version ID 与 Digest。

现有 `workflow-graph.ts` 仅作为语义参考，不能直接作为 V6 Compiler。

### 3. Scheduler 与 Job Kind

只新增两个 BackgroundJob Kind：

| Kind                    | 职责                                                                                                  | 不负责                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `workflow.schedule`     | 读取持久状态，计算 ready Node，处理 delay / approval / completion，创建 Node Execution，投递 Node Job | 不直接执行模型、工具或 webhook     |
| `workflow.execute_node` | 获取节点租约，执行一个确定业务 Node Attempt，提交结果与事件                                           | 不自行遍历整张图，不创建第二个队列 |

关键规则：

- Scheduler 与 Node Executor 都通过现有 `JobPublisher` / Graphile Worker。
- 初始接入现有 maintenance lane，不新增 Worker Host；E5 / E7 依据真实负载再决定是否调优。
- Job payload 只含 ID 与稳定 transition / ordinal，不含 Secret、Prompt、完整工具参数或输出。
- `workflow.schedule` 使用 `workflow:schedule:<executionId>:<transitionKey>`。
- `workflow.execute_node` 使用 `workflow:node:<nodeExecutionId>:<ordinal>`。
- 同一业务转换重放使用同一 key；显式 Node Retry 使用新的 ordinal 与新 key。
- `workflow.resume` 不新增 Kind：审批或恢复写 intent 后投递 `workflow.schedule`。
- Delay 与 Approval 到期使用 `workflow.schedule.availableAt`，不新增 timer / expiry Kind。
- `workflow.reconcile` 不新增 Kind：加入现有 Reconciler housekeeping。

### 4. Node Attempt、租约与重试

- `WorkflowNodeAttempt` 是 Workflow 业务尝试历史，与 Graphile delivery attempt、Run Attempt 均不同。
- Node Execution 不保存当前 attempt 指针；通过 `[nodeExecutionId, ordinal]` 查询最新业务尝试。
- 队列重投同一 Node Job 不创建新业务 Attempt。
- 节点长工作使用共享 `Lease` 表的 `withLease()`；提交前用 `assertLeaseHeld()` 校验 fence。
- 不在 Workflow 表新增 `leaseOwner / leaseFence / leaseExpiresAt`，也不新增 `attempt / maxAttempts / attemptNo` 等命中仓库检查的字段。
- 节点版本保存 `retryLimit` 与 backoff 策略；基础设施重试与业务重试分别记录。
- 外部副作用结果 `uncertain` 时不自动重放；只能由明确补偿或人工决策处理。
- 不把失败 Run 原地置回 `queued`；Run 内部重试沿用现有 Task / Run 生命周期。

### 5. Agent Node 与现有 Runtime

Agent Node Executor 只负责：

1. 校验 Version、Node Config、Space / Bot 归属与实时授权。
2. 为当前业务 Node Attempt 创建私有 Thread / Task / Run，并建立 Node Execution 关联。
3. 提交后调用现有 `wakeRun`。
4. 通过 Run Completion Hook 同步状态与输出。
5. 取消时调用现有 Run 取消与 cleanup 机制。

约束：

- 不复用 `sendUserMessage` 的聊天消息语义，不复制 background helper 的 delegation / 预算逻辑；E3 新增中性内部 factory。
- 每个 Agent Node Attempt 使用独立私有 Thread，绑定该节点 Bot 与执行用户；Workflow Monitor 是主入口，Thread 用于 Run / Tool Approval 审计与 drill-down。
- 普通节点不创建 Thread。
- 当前 Run / Task / Thread 要求 `userId`。Service Principal 尚无安全映射；在映射评审通过前，非用户触发的 Agent Node 必须 fail closed，不得借用 Bot owner 身份提权。
- 节点输出通过受限、有大小上限的 JSON 投影传给下游；不传递完整聊天历史、Secret 或原始 provider error。

### 6. Run Completion Hook

Run Completion Hook 是事务内投递桥，不是内存回调：

1. Run 终态事务更新 Run / Attempt / Task 与现有终态事件。
2. 同一事务调用组合根注册的 `onRunTerminal`。
3. Hook 查 Node Execution 关联，并以稳定 transition key 调用 `enqueueIn` 投递 `workflow.schedule`。
4. Job handler 在 tenant context 中重读 Run 持久状态，幂等更新 Workflow，并追加 Workflow Event。
5. 下一次调度 Job 与状态变更同事务提交。

覆盖：

- `finalizeRunOnce`：completed / failed。
- `expireRunDeadline`：timeout。
- `cancelRunsInTransaction`：cancelled。
- `completeRunCancellationCleanup`：cleanup 完成。
- 同一 hook 接口接收 pause / resume / input-wait 通知，避免状态停留在旧的 `paused`。

幂等要求：

- Hook / Job 使用稳定 `sourceKey`；重复投递不重复写事件或推进状态。
- Handler 只信 Run 持久状态，不信 payload 中的状态副本。
- `enqueueIn` 与终态同事务；失败则回滚，不静默丢 Hook。
- Reconciler 检查终态 Run 未 settlement、cleanup 完成未投递等缺口。

取消与 timeout 的 Run 终态早于外部 cleanup。因此：

- 第一次 Hook 只让 Execution 进入 `cancelling` 或记录 cleanup pending。
- cleanup 完成前 Agent Node 保持 `running` 并记录等待原因。
- cleanup 完成后才允许 Node `cancelled / timed_out` 与 Execution 终态。

### 7. Run 状态映射

| Run 信号                           | Node                        | Execution                            |
| ---------------------------------- | --------------------------- | ------------------------------------ |
| `queued`                           | `queued`                    | `running`                            |
| `leased / running`                 | `running`                   | `running`                            |
| `waiting_input` + `run.paused`     | `running` + `user_paused`   | `paused`                             |
| `waiting_input` + phase `approval` | `running` + `tool_approval` | `running`                            |
| `waiting_input` + 其他输入         | `running` + `user_input`    | `running`                            |
| `waiting_takeover`                 | `running` + `takeover`      | `running`                            |
| `completed`                        | `succeeded`                 | Scheduler 推进                       |
| `failed`                           | `failed / retry_wait`       | 默认失败停止                         |
| timeout failed                     | cleanup 后 `timed_out`      | cleanup 后失败停止                   |
| `cancelled`                        | cleanup 后 `cancelled`      | 所有活跃 Node cleanup 后 `cancelled` |
| `run.resumed`                      | 原业务 Attempt 继续         | `paused → running`                   |

不得使用 UI `RunState` 作为恢复或授权事实。

### 8. Workflow Approval 与 Tool Approval

Workflow Approval 是业务阶段授权；Tool Approval 是具体外部副作用授权。两者独立：

- Workflow Approval 绑定 Version Digest、Node Execution、request hash、目标资源与当前授权。
- 审批前和恢复前都重新鉴权；撤权、Space 成员变化、目标资源变化都会阻止恢复。
- 审批历史不可普通更新改写；更正新增审计事件。
- Workflow Approval 通过只写 resume intent 并投递 Job，不在 API 请求中执行下游。
- Workflow Approval 不创建、不批准、不替代 ExternalEffect。
- Agent / Tool / Webhook Node 的外部副作用仍走 Tool Gate、ExternalEffect 与 Secret Broker。
- requester ≠ approver 需要显式建模；当前 Tool Approval 的 run-owner 回答模型不能直接复用。

### 9. Authorization 与调用范围

- PROPOSED 新增 `workflow:manage` 与 `workflow:run`；审批复用 `approval:decide`。角色默认与自定义角色行为在 E1 实现时评审并测试。
- API Handler 不散落权限判断；统一经 Policy Engine / Authorization Context。
- 节点有效范围取服务端交集：实时主体权限 ∩ Bot / Space 策略 ∩ MCP Assignment ∩ Organization Grant ∩ 节点能力。
- 客户端输入、节点自报 capability 与 discovery 结果都不能扩大范围。
- Worker payload 只含 ID；先窄 system read 找 tenant，再 `runAsTenant`。
- 跨 Space 查询默认拒绝，并补 PostgreSQL 负向测试。

### 10. Integration、Secret 与网络边界

- Tool Node 必须走完整 Tool Gate，不得复用 Routine Watch 的直接 `connector.execute()` 旁路。
- MCP discovery / execute 继续按 Assignment、allowlist、revision 重查。
- Secret 只经 Secret Store / Broker；Workflow Event、日志、Prompt 和前端状态不保存 Secret。
- 出站 Webhook 新增 SSRF-safe dispatcher：协议 allowlist、DNS 检查/固定、逐跳重定向校验、metadata/link-local 阻断、body 大小限制、签名与超时。
- 外部内容作为不可信数据围栏，不作为指令。
- Workflow 显式校验 Sandbox Policy；不把 standard / auto 模式当作严格出网边界。
- 补偿动作同样需要授权、幂等与审计；补偿不是数据库事务回滚。

### 11. RLS、Migration 与事件

- 所有 Workflow 表显式包含 `spaceId`，包括 Version、NodeAttempt、Approval、Event。
- 所有 model 加入 `ROW_SECURITY_MODELS`。
- 主表使用 Space tenant policy；子表通过父表 `EXISTS` 继承租户约束；system policy 仅服务已审计恢复路径。
- 子表外键必须防止跨 Space 挂载；必要时使用 `(spaceId, id)` 复合约束。
- E1 / E2 / E4 分别提交 additive migration；旧代码忽略新表。
- 回滚先停止新写入与 UI 入口，保留 additive 表；删除表或列必须 `-- deferred`。
- JSON 列通过 `readJsonColumn`；关键值 `reject`，坏行隔离报告。
- `WorkflowExecutionEvent` 使用 `[workflowExecutionId, seq]` 唯一；不复用 Thread `Event.seq`。
- 需要进入聊天的内容必须显式投影，不双写同一语义事件。

### 12. Realtime 与 UI

- 扩展 `SpaceChangeKind` 增加 `workflows` 与 `approvals`。
- 提交后发布无内容窄信号；客户端通过既有 `followSpaceChanges` 失效查询并重读。
- 首次连接与重连负责 catch-up；不增加定时轮询。
- Builder / Monitor / Approval 放在现有认证、`SubscriptionGate` 与 `AppRailLayout` 内。
- Web 与 Mobile 共用 contracts / API / Policy，不为某一端复制权限逻辑。
- UI 复用现有 shared primitives；Workflow Monitor 是编排主入口，Thread drill-down 只展示 Run / Tool Approval 细节。

## Alternatives Considered

### A. 使用 root Run 作为 Workflow 状态源

不采纳。普通节点会被迫制造无意义 Run，Workflow 与 Run 双重状态难以一致，取消与 cleanup 边界也更复杂。

### B. 复用 Thread Event

不采纳。Thread Event 强制 `threadId / botId`，append 与 Run lease/fence、Thread snapshot、聊天通知耦合；清聊天可能删除 Workflow 所需审计。

### C. 直接调用 connector 或复制 Tool Runtime

不采纳。会绕过实时授权、ExternalEffect、Tool Approval、Secret Broker 与审计。

### D. 新建队列或 orchestration framework

不采纳。Graphile Worker、JobPublisher、Reconciler 与 Run executor 已满足持久投递与恢复；新框架会增加部署、安全和运维成本。

### E. 完整 Event Sourcing

不采纳。V6 只需要可审计时间线；持久状态 + 同事务事件已足够，完整事件重放会放大复杂度与数据保留风险。

## Consequences

### Positive

- Agent 执行、工具授权、秘密与沙箱边界保持单一实现。
- 普通节点轻量，Agent Node 复用现有恢复与取消机制。
- Job、事件、RLS 与租户上下文可跨进程恢复。
- Workflow Approval 与 Tool Approval 边界清晰。
- 每个 Epic 可独立迁移、测试与回滚。

### Negative

- 需要新增 Workflow contracts、模型、repository、scheduler、executor、hook 与 UI。
- Completion Hook 需要扩展现有终态事务组合根，必须有事务与故障注入测试。
- Agent Node Attempt 使用独立 Thread 会增加 Thread / Run 数量；需要保留与清理策略。
- Service Principal 尚不能直接驱动 Agent Node，早期必须 fail closed。
- 两类 Attempt 与两类 Approval 需要明确术语和 UI 表达，避免混淆。

### Risks and Mitigations

| 风险                    | 缓解                                                    |
| ----------------------- | ------------------------------------------------------- |
| Hook 丢失或重复         | 事务内 `enqueueIn` + 稳定 sourceKey + Reconciler        |
| 取消过早终结            | 等待现有 cleanup 完成事务                               |
| 跨 Space 数据泄漏       | 显式 `spaceId`、RLS、tenant context、负向测试           |
| 节点重试重复副作用      | 业务 Attempt 与 delivery attempt 分离；uncertain 不重放 |
| 权限被节点 payload 扩大 | 服务端 scope 求交；claim 前实时鉴权                     |
| Secret / 敏感输出泄漏   | payload allowlist、脱敏、大小限制、独立事件 schema      |
| 旧设计继续被实现        | ADR 通过后标记冲突章节 Superseded                       |

## Rollout and Rollback

1. E0 文档评审；不写 Schema。
2. E1 Definition / Version / Compiler + RLS + PostgreSQL 测试。
3. E2 Execution / Node / Scheduler + 两个 Job Kind + Reconciler。
4. E3 Agent Node + Completion Hook + Thread / Run 映射。
5. E4 Workflow Approval / Resume。
6. E5 Retry / Timeout / Compensation / Concurrency 与故障注入。
7. E6 Builder / Monitor / Approval UI。
8. E7 按 Space / Organization 灰度，限制节点数、并发、时长与 payload。

每阶段独立 Conventional Commit。回滚时先关闭新入口与写入，保留 additive 表和审计数据；不删除上一发布仍可能读取的列。

## Review Gate

本 ADR 通过前不得进入 E1。评审必须明确回答：

- [ ] 是否批准 WorkflowExecution 独立状态源与独立 Event？
- [ ] 是否批准仅两个 Workflow Job Kind？
- [ ] 是否批准 Completion Hook 扩展点与 cleanup 完成语义？
- [ ] 是否批准 Node Attempt 字段修正与共享 `withLease`？
- [ ] 是否批准 Agent Node 独立私有 Thread 策略？
- [ ] 是否批准 Service Principal 在安全映射前 fail closed？
- [ ] 是否批准新增 `workflow:manage` / `workflow:run`，审批复用 `approval:decide`？
- [ ] 是否批准所有 Workflow 表的显式 `spaceId` / RLS / 跨 Space 测试？

## References

- `packages/core/src/workflows/workflow-graph.ts:10-216`
- `packages/adapters/src/runs/wakeups/wakeup.ts:58-216,585-609`
- `packages/adapters/src/runs/wakeups/background-job-handlers.ts:162-414`
- `packages/db/src/threads/events.ts:847-1021`
- `packages/adapters/src/runs/tools/run-tool-gate.ts:226,649-660,777-794`
- `packages/db/src/database/row-security.ts:104-210`
- `packages/db/prisma/migrations/20261121120000_pages/migration.sql:58-74`
- `packages/contracts/src/authorization/authorization.ts:12-47`
- `packages/contracts/src/spaces/space.ts:140-151`
- `scripts/checks/no-hand-rolled-leases.test.mjs:38-65`

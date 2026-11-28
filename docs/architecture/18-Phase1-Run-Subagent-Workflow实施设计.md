# Phase 1：Run + Subagent + Workflow 实施设计

## 1. 目标与边界

本设计对应需求文档 §12 Phase 1，前置审计是 `17-Phase0代码审计与边界确认.md`。

目标：

1. 完善 Run 状态、事件、取消、重试、恢复和查询控制。
2. 保持 Subagent 为独立 child Run，补齐结构化结果、能力范围和运行中预算。
3. 新增版本化 Workflow 定义、节点执行、并行/条件/审批、取消和安全恢复。
4. 提供 Web/Electron 任务看板与 Run 详情，并为移动端提供适用的状态、审批和取消入口。

非目标：

- 不替换 Pi Agent Runtime，不引入 LangGraph。
- 不新建第二套 Run 调度、租约、队列或事件存储。
- 不让 Workflow/Extension 直接调用模型或工具绕过 Ella Tool Runtime。
- 不在 Phase 1 实现 Agent Team、Skill Engine、Memory 2.0、Extension Runtime 或 Provider Health。
- 不把前端本地状态、画布坐标或轮询结果当作任务事实来源。
- 不顺手修复与 Phase 1 无关的 BEUI、移动端或 contracts 目录重构。

## 2. 关键架构决策

| 决策                | 选择                                                     | 理由与兼容性                                               |
| ------------------- | -------------------------------------------------------- | ---------------------------------------------------------- |
| Run 持久状态        | 保留现有枚举和迁移表                                     | worker、聊天、审批、恢复和旧客户端已依赖；目标状态先做投影 |
| Run Event           | 现有 `Event` 的版本化投影                                | 已有 Thread 序号、事务写入、游标回放；禁止第二存储和双写   |
| 事件序号            | `Event.seq` 作为 per-Run 单调子序列                      | Run 事件天然不连续；API 明确游标语义，不伪造连续序号       |
| 实时更新            | 现有 `notifications.subscribe` 内容-free 信号 + RPC 重读 | 不新增 `runs.subscribe`，不轮询，重连即补读                |
| 瞬时事件            | 可删除，不作为恢复事实                                   | 与当前 progress purge 一致；生命周期/审计事件不可变        |
| Subagent            | 独立 Thread/Task/Run                                     | 复用现有取消、租约、审批、审计和结果回传                   |
| Subagent 权限       | 服务端计算并持久化能力范围，与 Tool Runtime 求交         | 客户端/模型不能扩权；父范围只能收紧                        |
| Workflow            | 本地确定性编排器 + 现有 Run 执行节点                     | 先证明可靠性，不引入外部编排依赖                           |
| Workflow 持久化     | 新增 Definition/Run/NodeExecution 三模型                 | 当前审计确认完全不存在，不是重复建设                       |
| Workflow 节点副作用 | 复用 Run、Attempt、ExternalEffect、审批消息块            | 不另建审批或副作用执行通道                                 |
| UI 状态             | RPC snapshot + 事件投影                                  | 前端只渲染，不能提交伪造状态                               |
| 移动端              | Run 详情、审批、取消；完整画布编辑延后                   | 原生模式更适合移动端，明确降级边界                         |

## 3. 目标边界

```text
Web / Electron / Mobile
  |  RPC snapshot、用户控制请求
  v
API Run/Workflow Services ---- authorization / validation / idempotency
  |                                  |
  |                                  +--> notifications signal（无内容）
  v
Run Control / Workflow Orchestrator
  |  leases / fences / state transactions / events
  v
Ella Run Runtime ----------------> Ella Tool Runtime ----------------> Providers / Sandbox / MCP
  |
  +--> Subagent child Run
  +--> Workflow node Run

Postgres: Thread / Event / Task / Run / Attempt / ExternalEffect
          + WorkflowDefinition / WorkflowRun / WorkflowNodeExecution
```

模型调用、任务调度、权限审批和持久化保持分离。Workflow Orchestrator 只决定“下一步允许什么”，不亲自执行模型或工具。

## 4. PR 切片与依赖

| 切片  | 单一能力                 | 依赖         | 主要交付                                                             |
| ----- | ------------------------ | ------------ | -------------------------------------------------------------------- |
| B0    | 恢复可验证基线           | 无           | contracts 导入、重复导出、规则检查；独立于功能 PR                    |
| P1-01 | Run Event 投影与详情 API | B0           | 事件元数据、纯投影、get/events/children、可靠通知                    |
| P1-02 | Run 控制一致性           | P1-01        | 单 Run 取消、手动重试、超时分类；暂停/恢复作为同一控制契约的后续提交 |
| P1-03 | Subagent 结构化运行时    | P1-02        | typed input/output、能力范围、运行中预算                             |
| P1-04 | Workflow 定义与校验      | P1-01        | 版本化定义、publish、完整 validator、布局/执行分离                   |
| P1-05 | Workflow 执行与恢复      | P1-03、P1-04 | 节点 Run、并行/条件/审批、取消、重试、恢复                           |
| P1-06 | 任务看板与 Run 详情 UI   | P1-01、P1-02 | Web/Electron 路由、权限/异常态、移动端适用入口                       |
| P1-07 | Workflow UI              | P1-05        | 定义编辑、运行节点态、审批/取消/重试                                 |

每个切片单独 PR。B0 不是功能，不与功能改动混合。任何切片未完成对应测试和门禁不得标记完成。

## 5. Run Event 数据模型与协议

### 5.1 持久模型

复用 `Event`。新增可空字段，旧代码写入时保持 null：

```prisma
model Event {
  // 现有 id / spaceId / threadId / botId / seq / type / payload / runId / createdAt
  payloadVersion Int?
  actorType     String?
  actorId       String?
  traceId       String?
}
```

约束：

- `payloadVersion` 的新写入值为 1；缺失表示 legacy v0，不伪装成 v1。
- `actorType` 只接受 `user | agent | tool | system`，由服务端写入。
- `actorId` 是系统内部主体 ID；API 不返回账号邮箱等身份信息。
- `traceId` 只接受现有 trace 值，不从客户端自由注入。
- `parentRunId` 不重复存储，由 `Run.delegatedFromRunId` 投影。
- `sequence` 直接使用 `Event.seq`，定义为该 Run 在 Thread 中的单调子序列。
- 不新增 Event 副本表，不双写。

迁移只加 nullable 列。回滚代码可忽略这些列；不在回滚中删除数据。

### 5.2 对外 RunEvent

```ts
type RunEvent = {
  id: string;
  runId: string;
  parentRunId?: string;
  sequence: number;
  type: string;
  version: 0 | 1;
  timestamp: string;
  actor?: {
    type: "user" | "agent" | "tool" | "system";
    id: string;
  };
  payload: Record<string, unknown>;
  traceId?: string;
};
```

`payload` 不是原始数据库 JSON 的无条件透传。每种 v1 type 都有 Zod schema 和明确 allowlist；v0 只映射已知安全字段。未知或损坏 payload 使用 `readJsonColumn` 的报告机制，跳过该事件并保留游标推进依据，不能把损坏内容当成功状态。

### 5.3 事件目录

优先复用已有事件，不制造同义事件：

| 事件                                     | 用途                                    | v1 payload 关键字段                                        |
| ---------------------------------------- | --------------------------------------- | ---------------------------------------------------------- |
| `run.phase.changed`                      | planning/model/tool/finalize 等显式阶段 | `phase`, `previousPhase?`                                  |
| `run.retry.scheduled`                    | 可观察的自动/手动重试                   | `attempt`, `retryAt`, `reasonCode`, `retryOfRunId?`        |
| `run.failed`                             | 终态失败                                | `code`, `kind`, `retryable`, `userSummary`                 |
| `run.cancelled`                          | 终态取消                                | `reasonCode`, `requestedBy`                                |
| `run.paused` / `run.resumed`             | 明确暂停控制                            | `generation`, `reasonCode`                                 |
| `workflow.node.started/completed/failed` | 节点运行态                              | `workflowRunId`, `nodeId`, `revision`, `attempt`, `runId?` |
| `workflow.approval.requested/resolved`   | 节点审批                                | `workflowRunId`, `nodeId`, `revision`, `decision?`         |

不复用 transient tool progress 作为重试、审批或完成依据。失败分类复用 `normalizeRunError` 的结构化结果，但持久化稳定 code/kind，不用自由文本做状态判断。

### 5.4 状态投影

新增纯函数，不修改持久状态：

```text
projectRunView(persistedRun, durableRunEvents, childSummaries) -> RunView
```

规则：

| 持久事实/事件                            | 投影状态             | 说明                                           |
| ---------------------------------------- | -------------------- | ---------------------------------------------- |
| `queued`                                 | `queued`             | 无显式阶段时保守显示 queued                    |
| `leased` + `run.phase.changed(planning)` | `planning`           | 没有事件不猜测                                 |
| `running` + phase                        | `planning/running`   | model/tool/finalize 归入 running，阶段单独返回 |
| `waiting_input` + 显式审批阶段           | `waiting_approval`   | 普通提问仍是 waiting_input                     |
| `waiting_input` + 暂停 marker            | `paused`             | 产品子状态；旧客户端仍看到 waiting_input       |
| 显式 child-wait marker + active child    | `waiting_child_runs` | child 全部结束必须有后续事件，不能永久等待     |
| `run.retry.scheduled` + 未来 `wakeAt`    | `retrying`           | 不从普通 `failed + wakeAt` 猜测                |
| `completed`                              | `succeeded`          | 持久终态优先                                   |
| `failed` + timeout kind                  | `timed_out`          | 持久层仍是 failed，恢复语义不变                |
| `failed`                                 | `failed`             | 不伪装重试                                     |
| `cancelled`                              | `cancelled`          | 持久终态优先                                   |

终态优先于任何过期 phase/retry 事件。投影输出同时包含 `persistedStatus`、`state`、`phase`、`retryAt`、`failure`、`children`，避免 UI 反向推断。

第一版不建物化视图表。`runs.list` 批量读取每个 Run 的最后生命周期事件，必须保持线性查询数量；不得逐行查询造成 N+1。

### 5.5 API

新增/扩展 `packages/contracts/src/runs/runs-rpc.ts`：

| RPC                          | 输入                                    | 输出/规则                                                    |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------ |
| `runs.get`                   | `runId`                                 | RunView；Space 授权与可见性检查                              |
| `runs.events`                | `runId`, `cursor?`, `limit?`            | `events/nextCursor/hasMore`；cursor 是 Thread seq            |
| `runs.children`              | `runId`, `cursor?`, `limit?`            | 授权子 Run 摘要；父/子同 Space 且父子关系成立                |
| `runs.cancel`                | `runId`, `idempotencyKey`               | 幂等取消结果；服务端选择目标，不接受客户端 thread/bot 范围   |
| `runs.retry`                 | `runId`, `idempotencyKey`               | 仅失败且可重试；创建 `retryOfRunId` 链，不盲目重放未知副作用 |
| `runs.pause` / `runs.resume` | `runId`, `idempotencyKey`, `generation` | 后续控制提交；过期 generation 返回 conflict                  |

`runs.list` 可增加 `parentRunId` 过滤和 RunView 摘要，但 helper 默认仍不进入全局活动列表。父详情通过 `runs.children` 显式读取。

不新增 `runs.subscribe`。所有写入提交后发布现有窄主题内容-free 信号，客户端收到后调用上述 RPC 重读。

### 5.6 写入与恢复流程

1. API 校验身份、Space、Bot/Thread 可见性和幂等键。
2. DB 事务锁 Thread/Run，检查 lease/fence 和当前状态。
3. 同一事务更新持久状态、节点状态、Attempt/Task，并追加 v1 Event。
4. 提交后短暂重试实时 publish；失败用 `bestEffort` 记录，不静默吞掉。
5. 订阅失败时结束流，让客户端按现有 reconnect 重连；无定时数据补读。
6. 客户端保存 cursor，重连后 `runs.events(after cursor)`，再用 `runs.get` 校准当前状态。
7. 恢复 worker 只依赖持久 Run/checkpoint/ExternalEffect，不依赖 transient progress 或客户端缓存。

## 6. Run 控制一致性

### 6.1 取消

新增 `packages/adapters/src/runs/control/cancel-run.ts`，让 Thread Stop 和 `runs.cancel` 共享同一取消机制：

- Thread Stop 负责选择“会话 Run + 它启动的 helper”的产品策略。
- 单 Run 取消负责选择“该 Run + 它的 active helper”，不能取消无关会话 Run。
- 两者都复用 `cancelRunsInTransaction`、Computer lease 快照、`finishRunCancellation` 的提交后拆除/结算能力和 `expireComputerExecutionLeases`。
- Thread Stop 在取消事务内为每个被取消 Run 写入独立 `RunControlRequest` 和 cleanup snapshot；某个 Run 的 provider 清理失败不会丢失其他 Run 的持久清理依据。
- `run.cancelled` 与状态取消同事务；取消获胜时同时保存仅含稳定引用的严格 cleanup snapshot，提交后才执行拆除。终态 Thread 通知和 Space 信号先于清理工作，provider 失败不得抑制终态通知。重复请求返回已有终态，不重复副作用；提交后进程崩溃由 API/worker reconciler 重放 pending cleanup，只有所有 Computer teardown、必要 screen release 和 lease expiry 都成功才写 `cleanupCompletedAt`；任一 provider teardown 或必要 screen release 失败时保留 Computer execution lease，防止后续 Run 抢占 screen。即使 `expiresAt` 已过，Team 与 dedicated-screen acquisition 也拒绝回收仍有 pending cancel/timeout cleanup 的租约，直到 `cleanupCompletedAt` 成功写入。外部清理保持 at-least-once，必须幂等；通知/publish/card 失败不得跳过 teardown。
- Run claim 与 worker 释放 Computer lease 均按 Thread → Bot → Run 加锁；Computer lease acquisition 先锁 Bot，再检查当前 lease 与 pending cleanup。取消与 timeout cleanup 创建也先锁全部受影响 Thread，再按确定性顺序锁全部 Bot，最后才做终态 Run 更新、lease 快照和持久 cleanup row，避免检查 pending cleanup 与写入 cleanup row 之间被 lease acquisition 插入。cleanup 未完成时，即使租约自然过期也拒绝回收，worker 释放路径保留租约且不唤醒下一 Computer Run 或该 Thread 的等待 Run。
- 取消获胜后，迟到的 checkpoint/event 写入由 fence 拒绝。

这是控制能力重构，不改变已有父停止向 helper 传播的策略。

### 6.2 重试

- 自动重试继续走现有 `wakeAt`、`RunStarter` 和 Graphile backup，不新增轮询器。
- 手动重试通过服务创建新 Task 和新 Run，写 `retryOfRunId`，复用原 Task prompt、来源消息和已固定模型选择。
- 不复制 `clientNonce`：它在 Space 内唯一，复制会阻止第二次 Run 创建；来源 Run 已有直接重试时，即使换幂等键也拒绝。
- 来源 Run 自身不能是 retry；当前全局唯一 `retryOfRunId` 意味着一个来源 Run 最多一个直接手动重试。
- 来源 Run 存在任何 `ExternalEffect` 时都拒绝手动重试，包括 `completed` 和 `media_failed`：副作用仍属于原 Run，且幂等键包含原 Run id，新 Run 不能证明重放安全。最新严格 v1 `run.failed` 存在时必须明确 `retryable: true`。
- 非重试失败、已完成、已取消或越权 Run 拒绝重试；无 v1 失败事件的 legacy Run 仅在完全没有外部副作用时允许重试。
- `run.retry.scheduled` 与队列状态同事务；投影据此显示 retrying。
- 提交后 `wakeRun` 失败不撤销已提交重试，queued row 由恢复接管；Space publish 失败可使 HTTP 失败，但同键重放只返回已提交结果，客户端需重读或重连校准。

### 6.3 超时

- 不增加持久 `timed_out` 枚举；持久终态仍为 `failed`，API 按严格失败 payload 的 `kind: "timeout"` 投影为 `timed_out`。
- 结构化 timeout payload 的持久化、生产失败分类接线和投影已实现；active attempt 使用从 `Run.createdAt` 计算的 abort timer，恢复扫描通过 fenced 事务终结已过期的 queued、confirmed paused、takeover 和 expired-lease 行。
- `RUN_LIFETIME_TIMEOUT_MS` 默认六小时，最低一分钟，非法值回退默认值；API、worker 和 reconciler 使用同一配置。暂停、恢复、重试和 takeover 都不重置 origin。现有 lease expiry 仍是崩溃恢复，不是产品超时。
- lifetime deadline 复用失败终结、Computer 清理和副作用对账路径；严格 `run_deadline_exceeded` 事件投影为 `timed_out`，持久状态仍为 `failed`。durable reconciliation、active model turn 和 setup/runtime assembly 三条超时路径都先提交 pending timeout cleanup；worker 保留 Computer，缺少 settlement callback 时 fail closed，不得提前唤醒 continuation。
- expiry 事务只提交失败终态和 pending timeout cleanup request，不创建 steering continuation，避免同一轮 queued recovery 在 provider teardown 前启动新工作。拆除成功后，`completeRunCancellationCleanup` 在 Thread → Bot → RunControlRequest 锁顺序下创建至多一个 continuation，并与 `cleanupCompletedAt`、`result.continuationRunId` 原子提交；重复/并发完成返回已存 ID。Bot 已归档时只完成清理，不启动新工作。提交后才由 settling caller `wakeRun`，通用下一 Computer 唤醒排除该 continuation，避免重复入队；丢 wake 由持久 queued row 恢复；拆除失败则 request 保持 pending、Computer execution lease 保持有效且不存在 continuation。
- 取消或超时清理成功后，在 Thread → Bot → Run/ControlRequest 锁序之外按已提交结果唤醒下一台 Computer 的 due Run 和等待该 Bot 聊天的 routine/bot-message Run；timeout continuation 仍只由 settling caller 唤醒一次。pending cleanup 的恢复索引同时覆盖 cancel 与 timeout。

### 6.4 暂停/恢复

附件目标状态枚举没有单列 `paused`，因此采用兼容子状态：

- 新增 `Run.pausedAt DateTime?`、`Run.pauseGeneration Int @default(0)`。
- API 暂停事务只持久化暂停请求：保持 `running` 或 `leased` 和现有 lease/fence，设置 `pausedAt` 并递增 generation。queued Run 不提供暂停，只提供取消。
- worker 在现有 lease 检查和 runtime 安全点观察该请求。暂停不 Abort 正在发出的模型/工具调用；quiet watchdog 只 abort pause controller，Pi 在完整 model-only turn 且无 pending join/shell 等未完成工作时交出 checkpoint。
- 收到完整 checkpoint 后，先锁 Thread 再锁 Run 并校验 Space/Thread/Bot、`running`、owner、fence 和非空 pause marker，再在同一事务保存加密 checkpoint、转 `waiting_input`、释放 lease、完成 Attempt、等待 Task 并写 v1 `run.paused`。旧 worker 被替换后返回 null，不得写 checkpoint 或事件。
- checkpoint 未提交时不得提前显示已暂停；重复请求返回同一请求结果，worker 完成后由 `runs.get` 校准。drain 中 live worker 继续续租直到确认暂停。
- 恢复要求 `waiting_input`、非空 `pausedAt` 且 generation 完全匹配；清空 marker、按现有 `waiting_input -> queued` 路径写 v1 `run.resumed` 并唤醒。generation 不重置，下一次暂停继续递增；旧 generation 因状态/marker 已变化而失效。
- claim、recovery lane 和 publisher 均排除带非空 `pausedAt` 的 Run。setup 为下一次 attempt 重排队或释放 takeover hold 时必须清空未确认 marker，放弃该次暂停请求，避免留下无法 resume 也无法恢复的 queued/takeover 行；只有 `leased/running` 且租约已过期的未确认暂停 marker 会被恢复流程清除，confirmed `waiting_input` 和 live 请求不变。
- 投影返回 `paused`；旧客户端显示 waiting_input，不会看到未知持久枚举。
- 旧 worker 不支持 marker 前，不得产生非空 pausedAt；先部署能识别 marker 的 worker 并排空旧 worker，再开放 API。回滚前先恢复或取消所有 confirmed pause，并保留新增列和控制记录。

### 6.5 控制幂等

现有数据库没有通用控制请求表；`Run.clientNonce` 只解决 Run 创建去重，不能记录取消、暂停和恢复结果。新增：

```prisma
model RunControlRequest {
  id             String   @id @default(cuid())
  spaceId        String
  runId          String
  actorId        String
  action         String
  idempotencyKey String
  requestHash    String
  result         Json
  cleanup        Json?
  cleanupCompletedAt DateTime?
  createdAt      DateTime @default(now())
  @@unique([spaceId, actorId, action, idempotencyKey])
  @@index([spaceId, runId, createdAt])
}
```

控制事务先按 Space/actor/action/key 查找记录并校验 request hash：完全相同返回已提交结果，同键不同请求返回 conflict。状态迁移、v1 Event 和记录在同一次提交中完成；提交后 Computer 拆除、helper 结算和通知按现有幂等路径执行。记录只存稳定结果码和引用，不存 prompt、工具输出或凭据。取消记录另存严格 cleanup snapshot；pending snapshot 由 API/worker reconciler 恢复，全部必要拆除成功后才标记完成。pause、resume 和 retry 的回调只由实际提交控制记录的请求执行；同键重放或唯一冲突路径只返回已提交结果。提交后 publish 失败仍可能使 HTTP 失败，但不回滚已提交控制，客户端须重读或重连校准。

## 7. Subagent 结构化运行时

### 7.1 数据契约

复用 `Task` 和 `Run`，新增：

```prisma
model Task {
  // 现有字段
  input  Json?
  output Json?
}

model Run {
  // 现有字段
  capabilityScope Json?
}
```

`input/output` 只存版本化、受限结构，不存任意工具输出或凭据。文件继续引用现有 Artifact。`capabilityScope` 由服务端计算，客户端不能直接写。

```ts
type SubagentInputV1 = {
  version: 1;
  task: string;
  instructions?: string;
  artifactIds: string[];
  model: { provider: string; modelId: string };
};

type SubagentOutputV1 = {
  version: 1;
  status: "completed" | "failed" | "stopped";
  summary: string;
  artifactIds: string[];
  metrics: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
  error?: { code: string; retryable: boolean };
};
```

规则：

- 所有 JSON 经 Zod 校验和 `readJsonColumn` 读取，不使用类型断言。
- 成功结果缺少有效 v1 output 时按协议失败处理，不能把任意模型文本当作成功结构。
- 旧 helper 的纯文本结果在读取层映射为 v1 summary，保持历史卡片可读；不自动回写。
- summary 仍有长度上限，完整内容放 Artifact；事件只放摘要和引用。
- provider 是 opaque catalog id，共享契约和 UI 不出现供应商专属分支。

### 7.2 能力范围

```ts
type CapabilityScopeV1 = {
  version: 1;
  tools: string[];
  computer: "none" | "read" | "interact";
  network: "none" | "allowlisted";
  artifactIds: string[];
};
```

执行策略：

1. 取父 Run 的范围、Bot/Space 策略和 Tool Runtime descriptor。
2. 子请求只能取交集；模型不能通过参数增加工具、网络或 Computer 权限。
3. 结果持久化到 child Run，后续每次 dispatch 都重新求交，避免策略变更后仍持旧权限。
4. `applyTool/dispatchTool` 是唯一执行入口；Workflow 和 Subagent 不得旁路。
5. 拒绝产生现有审计事件和稳定 reason code，不泄露隐藏工具或策略细节。

### 7.3 运行中预算

保留当前准入检查，并在 executor 的模型/工具迭代边界增加统一预算门：

- lifetime：使用现有 deadline/abort 原语，在下一工作开始前硬停止。
- depth/children/concurrency：事务中继续检查，父级和孩子范围分开。
- token/cost：每次用量回写后检查父子聚合，达到阈值即禁止下一次模型/工具调用。
- 已发出的供应商调用不能撤回，因此允许一次在途调用的有限超出；界面和文档不得宣称数学意义上的零超支。
- 预算拒绝产生 `failed + budget_exceeded`，触发现有取消/Computer 清理和 helper 卡片结算。
- 并行 child 的共享成本检查必须在事务或现有串行化边界内完成，不能各自读取旧总量后同时放行。

### 7.4 查询、控制与兼容

- 父详情通过 `runs.children` 获取 child 状态，不暴露 helper 内部 Thread 的全部聊天内容。
- 用户可取消 child；取消权限按父 Run 的 Space/Bot 关系验证。
- 父停止继续传播；child 完成仍通过一次性 `botOutcomeReturnedAt` 回传。
- 先部署识别 `capabilityScope` 的 worker，确认旧 worker 排空后，才允许写入非空范围。旧 worker 会忽略该字段，因此不能提前启用。

## 8. Workflow 定义、校验与持久化

### 8.1 数据模型

```prisma
model WorkflowDefinition {
  id             String   @id @default(cuid())
  spaceId        String
  ownerUserId    String
  botId          String
  key            String
  version        Int
  status         String
  name           String
  description    String?
  definition     Json
  definitionHash String
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  publishedAt    DateTime?
  @@unique([spaceId, key, version])
  @@index([spaceId, botId, status])
}

model WorkflowRun {
  id               String   @id @default(cuid())
  spaceId          String
  definitionId     String
  definitionVersion Int
  definitionSnapshot Json
  definitionHash String
  rootRunId        String   @unique
  status           String
  input            Json
  output           Json?
  errorCode        String?
  createdAt        DateTime @default(now())
  startedAt        DateTime?
  completedAt      DateTime?
  @@index([spaceId, status, createdAt])
}

model WorkflowNodeExecution {
  id            String   @id @default(cuid())
  workflowRunId String
  nodeId        String
  revision      Int
  attempt       Int
  status        String
  runId         String?
  input         Json
  output        Json?
  errorCode     String?
  startedAt     DateTime?
  completedAt   DateTime?
  @@unique([workflowRunId, nodeId, revision, attempt])
  @@index([workflowRunId, status])
}
```

关系与约束：

- Phase 1 一个 Definition 绑定一个 Bot；多 Bot Agent Team 留到 Phase 2。
- Definition 不可变发布版本；编辑 draft 产生新 version，publish 原子标记该 version 为 published；当前版本是同一 key 下最高 published version。
- WorkflowRun 保存创建时 definition snapshot/hash；后续发布不改变运行中图。
- root Run 使用 `trigger: "workflow"`，进入现有 Run 列表、租约、取消和审计；`WorkflowRun.rootRunId` 一对一关联。
- agent/model 节点创建 child Run，`delegatedFromRunId = rootRunId`，节点记录的 `runId` 指向它。
- condition/output 节点由确定性 orchestrator 执行，不创建无意义模型 Run。
- approval 节点创建现有 ask/approval 消息块，决策事件驱动节点完成/拒绝。
- Attempt 继续用于节点 Run 的执行尝试，不另建 attempt 表。

### 8.2 定义格式与完整校验

复用 `WorkflowNodeKind = agent | model | condition | approval | output`，但把布局移出执行定义：

```ts
type WorkflowDefinitionV1 = {
  version: 1;
  entryNodeId: string;
  nodes: Array<{
    id: string;
    kind: WorkflowNodeKind;
    order: number;
    config: Record<string, unknown>;
  }>;
  edges: Array<{ source: string; target: string; when?: "yes" | "no" }>;
  limits: {
    maxParallelNodes: number;
    maxNodeAttempts: number;
    maxLoopRevisions: number;
    timeoutMs: number;
  };
};

type WorkflowLayoutV1 = {
  definitionHash: string;
  positions: Record<string, { x: number; y: number }>;
};
```

validator 必须拒绝：

- 空图、重复 node ID、重复 order、悬空边、未知 kind/config；
- 无入口、入口不唯一、不可达节点、无终止路径；
- 非 condition 边带 `when`，condition 出边未同时覆盖 yes/no；
- 非法环、`workflowHasOpenLoop` 为真的无终止环；
- 超过节点/边/并行/重试/循环/timeout 上限；
- 引用了当前 Space/Bot 无权使用的模型、工具或 Artifact；
- 含可执行代码、表达式 `eval`、未声明外部端点或凭据字段。

condition 只允许声明式 allowlist 运算符和字段路径。坐标不参与执行排序；现有 graph 算法改为显式 entry/order，坐标仅用于 UI。

### 8.3 Workflow RPC

```text
workflows.definitions.list
workflows.definitions.get
workflows.definitions.create
workflows.definitions.update
workflows.definitions.validate
workflows.definitions.publish
workflows.runs.create
workflows.runs.get
workflows.runs.list
workflows.runs.cancel
workflows.runs.retry
```

所有输入经 Zod；定义写入、发布、启动和重试分别校验 Space/Bot 管理或运行权限。重试只允许失败节点，不能重跑已成功且有外部副作用的节点，除非现有对账证明可安全重放。不新增订阅端点。

## 9. Workflow 执行与恢复

### 9.1 调度算法

1. 提交 WorkflowRun 和 root Run、备份 job 在同一事务中。
2. 提交后直接唤醒，不等待队列扫描。
3. orchestrator 锁 WorkflowRun，读取 snapshot 和 NodeExecution，调用 core 的 `readyWorkflowNodes`。
4. 在事务中为 ready 节点创建 execution、必要的 child Run、事件和 backup job。
5. 并行上限是**每个 WorkflowRun** 的资源限制，不是全局 worker 槽位；不同 Workflow 不互相等待。
6. agent/model 节点走现有 Run executor 和 Tool Runtime。
7. condition/output 在事务中确定性完成，结果写 NodeExecution 和 Event。
8. 节点完成后再次推进图；所有必需节点完成且无 active 节点时完成 root Run。
9. approval 等待复用 waiting_input；拒绝、失败或取消终止后续节点。

### 9.2 幂等与副作用

- 节点 key 是 `(workflowRunId, nodeId, revision, attempt)`，唯一约束防止重复创建。
- 外部副作用继续使用 `ExternalEffect`、稳定 operation key 和现有对账/人工确认。
- 恢复不得重新执行状态为 started 但结果未知的副作用节点；先查 ExternalEffect。
- backup job 的 run-at 使用 attempt timeout 加余量；成功删除，干净失败移到当前/供应商 retry-after。
- 不新增 claim 列、全局并发上限或前台轮询循环。

### 9.3 取消与恢复

- `workflows.runs.cancel` 取消 root 和所有 active node Run，复用 Run 取消与 Computer 清理。
- 已完成的成功节点及其 Artifact 保留；未开始节点标记 cancelled/skipped，不伪造 completed。
- 节点失败遵守 `maxNodeAttempts` 和 retry policy；超过上限终止 WorkflowRun。
- root Run 终结与 WorkflowRun 终结同事务，事件使用 `runId = rootRunId`。
- worker 崩溃后由现有 Run recovery 和 Graphile backup 推进；WorkflowOrchestrator 只从数据库恢复。
- 循环必须有显式退出条件和 revision 上限；达到上限返回稳定 `loop_limit_exceeded`。

### 9.4 滚动发布

- 先部署认识 `workflow` trigger、NodeExecution 和取消语义的 worker，但尚不开放创建入口。
- 排空旧 worker 后，再部署 API/UI 并允许创建 WorkflowRun。
- 回滚前停止新定义发布和新运行创建，取消/排空 queued/running WorkflowRun。
- 若必须保留运行中数据，保留能读取新表的兼容 worker 一个发布周期；按 AGENTS.md 用真实当前版本标记 `compat-shim(after vX.Y.Z)`。
- 回滚不删除 Definition/Run/NodeExecution 数据，不执行破坏性 down migration。

## 10. 前端与移动端设计

### 10.1 Web/Electron

新增路由：

```text
/app/runs                 Agent 任务看板
/app/runs/:runId          Run 详情
/app/workflows            定义列表
/app/workflows/:id       定义编辑/发布
/app/workflows/:id/runs/:runId  Workflow 运行节点态
```

任务看板：

- 单屏只呈现活跃任务、最近完成任务和筛选；详情在独立页面。
- 每行显示 Bot、任务摘要、投影状态、时间和一个主操作；不重复显示 raw ID。
- 主操作按状态出现 Cancel/Retry/Open；审批跳现有审批卡，不另造审批系统。
- loading、empty、error、forbidden 都有明确状态；错误重读是用户动作或实时信号，不是定时器。

Run 详情：

- 顶部是当前状态与主操作；子任务、时间线、工具/审批、Artifact 分区披露。
- 事件 timeline 使用服务端 cursor 分页；不一次渲染全部历史。
- transient progress 缺失不显示“恢复失败”。
- 权限拒绝不泄露其他 Space 的 Bot/Run 名称。
- 复用 `ActivityList` 的数据状态模式、`SubagentCard`、共享 `useSave/useQuery` 和 AI primitives。
- 使用语义 token，不新增产品 hex；保持单色、状态色和 Bot 身份色边界。

Workflow UI：

- 编辑与运行分离；定义读态优先，Edit 后再显示表单。
- 节点状态来自 WorkflowRun RPC/事件投影；拖拽只修改 layout，不直接修改运行态。
- 只有 published snapshot 可启动；运行中显示不可变 definition version。

### 10.2 移动端

- 增加 Run 详情 deep link，展示状态、子任务摘要、Artifact、审批和 Cancel/Retry。
- 复用原生 header、sheet、alert、picker 和现有审批卡；完整 Workflow 画布编辑明确延后。
- 前台恢复已有 cursor stream；后台继续使用现有通知机制，不新增轮询。
- 原生-only UI 用 iOS screenshot catalog 或模拟器验证；没有设备证据不宣称真机通过。

所有 UI 完成后必须按 `.agents/skills/ux-declutter/SKILL.md` 从真实截图检查重复信息、控件层级、颜色和渐进披露。

## 11. 文件变更清单

以下是设计清单，不是本次 Phase 0 已修改文件。

### P1-01 Run Event

- 修改 `packages/db/prisma/schema.prisma`：Event 可空元数据。
- 新增 `packages/db/prisma/migrations/<timestamp>_run_event_metadata/`。
- 修改 `packages/db/src/threads/events.ts`：v1 写入元数据和 payload 校验。
- 新增 `packages/db/src/runs/run-events.ts`：授权查询、安全映射、分页。
- 修改 `packages/db/src/threads/event-stream.ts`：可靠通知/订阅失败语义。
- 新增 `packages/contracts/src/runs/run-events.ts`：RunEvent/RunView schema。
- 修改 `packages/contracts/src/runs/runs-rpc.ts`、`runs.ts`、相关导出。
- 新增 `packages/core/src/runs/run-view.ts`：纯状态投影。
- 修改 `packages/core/src/runs/run-state.ts`：仅复用状态谓词，不替换持久表。
- 新增 `apps/api/src/runs/run-detail.ts`：get/events/children 服务。
- 修改 `apps/api/src/router.ts`、`apps/api/src/threads/runs.ts`：挂载和列表扩展。
- 新增对应 `.test.ts`、`.postgres.test.ts`、权限和恢复测试。

### P1-02 Run 控制

- 新增 `apps/api/src/threads/run-controls.ts`：Space 授权、幂等控制、取消、手动重试、暂停和恢复。
- 新增 `packages/db/src/runs/run-pause.ts`：fenced checkpoint/pause 原子提交和过期未确认请求清理。
- 修改 `apps/api/src/threads/thread-stop.ts`：继续保留 Thread Stop 产品策略，复用同一取消事务。
- 修改 `packages/adapters/src/runs/lifecycle/run-lifecycle.ts`、`run-attempt.ts`、`run-fail.ts`：pause marker、恢复排除、结构化失败接线。
- 修改 `packages/adapters/src/runs/turn/run-turn.ts`：quiet watchdog 与 cooperative hand-back。
- 修改 `packages/adapters/src/runs/wakeups/run-wakeup.ts`：publisher/scan 排除暂停请求并清理过期未确认请求。
- 修改 `packages/contracts/src/runs/runs-rpc.ts`、`run-events.ts`：控制 RPC 与严格 pause/resume payload。
- 修改 schema：Run pausedAt/pauseGeneration、RunControlRequest，各自独立 migration。

### P1-03 Subagent

- 修改 schema：Task input/output、Run capabilityScope，独立 migration。
- 新增 `packages/contracts/src/subagents/subagent-runtime.ts`。
- 修改 `packages/adapters/src/tasks/background-helpers.ts`、`background-helper-budget.ts`。
- 修改 `packages/adapters/src/runs/tools/run-tool-selection.ts`、`run-tools.ts`：能力求交。
- 修改 `packages/adapters/src/runs/turn/*`、executor：迭代前预算检查和 deadline。
- 新增 `packages/adapters/src/tasks/subagent-runtime.ts`：结果校验和预算拒绝。
- 修改 `apps/web/src/components/messages/SubagentCard.tsx` 和移动端子任务组件。

### P1-04/05 Workflow

- 新增 `packages/contracts/src/workflows/workflow-rpc.ts`、`workflow-definition.ts`。
- 修改 `packages/core/src/workflows/workflow-graph.ts`，新增 `workflow-validation.ts`。
- 新增 `packages/db/src/workflows/workflow-definitions.ts`、`workflow-runs.ts`、`workflow-nodes.ts`。
- 新增 Workflow 三模型 migration。
- 新增 `packages/adapters/src/workflows/workflow-orchestrator.ts`、`workflow-nodes.ts`、`workflow-recovery.ts`。
- 修改 Run trigger 合同、wakeup、取消、恢复和 Tool Runtime 能力集成。
- 新增 `apps/api/src/workflows/` 服务和测试。

### P1-06/07 UI

- 新增 `apps/web/src/pages/runs/`、`apps/web/src/pages/workflows/`。
- 修改 `apps/web/src/App.tsx` 和共享 query/realtime hooks。
- 新增 `apps/mobile/lib/runs/`、适用路由和原生详情组件。
- 更新 Web E2E；移动原生截图 catalog 仅在现有 fixture 能表达时添加。
- 更新架构、API、配置、运维和回滚文档。

## 12. 测试计划

### 12.1 每个 PR 都必须有的测试

| 类别 | 最低覆盖                                                                          |
| ---- | --------------------------------------------------------------------------------- |
| 单元 | 纯状态投影、事件 schema、validator、图就绪/循环、权限求交、预算边界               |
| 集成 | PostgreSQL 事务、Event seq、幂等、租约/fence、Attempt/Task/NodeExecution 一致性   |
| 权限 | 跨 Space、非成员 Bot、父子关系伪造、隐藏 helper、越权工具/Artifact、无权发布      |
| 恢复 | 提交前后崩溃、publish 丢失、订阅中断、worker 租约过期、backup job、未知副作用对账 |
| 异常 | 超时、取消竞态、重试竞态、损坏 JSON、预算拒绝、审批拒绝、循环上限                 |
| API  | 参数校验、稳定 error code、游标分页、重复请求幂等                                 |
| UI   | loading/empty/error/forbidden、实时更新、重连、主操作、键盘与可访问名称           |

### 12.2 关键场景

1. 两个并发节点提交后，Thread seq 严格递增，Run 投影不错乱。
2. 取消与 checkpoint 写入竞争：取消获胜则 fence 拒绝迟到写入。
3. publish 失败但事件已提交：重连后必须补齐，不丢最终状态。
4. 订阅失败：流结束并重连，不进入定时数据轮询。
5. 父停止同时取消 child，并拆除 Computer；重复停止不重复副作用。
6. child 请求父范围外工具/Artifact：Tool Runtime 拒绝并审计。
7. 并行 child 共享成本达到阈值：后续调用被禁止，一次在途超支边界有测试和文档。
8. 无效 Workflow 图在 publish 前拒绝；坐标变化不改变执行顺序。
9. 条件分支只执行选中分支；AND join 等待所有适用输入。
10. 节点在未知外部副作用后崩溃：恢复先对账，不盲目重放。
11. Workflow 取消保留成功节点结果，未开始节点不被伪报完成。
12. 旧事件、旧 worker 和旧客户端在新字段存在时继续可读。

### 12.3 门禁

每个功能 PR 必须实际运行并记录：

- Biome/Lint；
- Type Check；
- Build；
- 相关单元、PostgreSQL 集成、权限和恢复测试；
- Web E2E 留给 CI，桌面 Electron E2E 不在维护机例行运行；
- UI 截图与异常/权限人工验证；
- `pnpm checks`，不得修改 baseline 来掩盖新增违规。

当前 B0 的全量 Type Check、仓库规则和 Build 已通过，但全仓 Lint 仍有既存诊断。首轮全量 Test 的 13 个失败已按测试夹具、环境隔离和并发超时分类并修复；第二轮 11 个失败进一步定位到 Compose 预算键漏配、Node 启动代理捕获和 smoke 单体超时，三项均已修复并定向通过。第三轮 10 个失败已分类并定向通过；第四轮剩 2 个失败，两个文件的隔离复验均已通过。P1-01 已实现严格 v1 写入校验、初始 planning writer、纯投影、Space 授权详情/事件/子 Run API 与可靠通知，修复后 8 个相关测试文件共 251 个测试通过。最新全量 Type Check 24/24、Build 7/7 和 PostgreSQL/HTTP 集成 3/3 均通过；第五轮全量 Test 仅发现 activity 测试未纳入新增可空元数据这一确定性断言失败（1 file / 1 test failed，1,856 files / 32,390 tests passed）；该测试已修正并定向 8/8 通过；第六轮全量 Test 已通过，本切片完成。

P1-02 已补齐 Run 级幂等控制、取消与 child 清理、严格 v1 事件、手动重试安全、结构化失败、pause/resume fencing、产品 lifetime deadline、durable timeout cleanup 和崩溃恢复。最终证据为 24 个文件、569 个聚焦单元测试与 15 个文件、180 个串行 PostgreSQL 测试通过，44 个范围文件 Biome 无诊断；2026-11-28 全量 Type Check 24/24、仓库规则 171/171、Build 7/7 均通过。终审发现 retained Computer 在 timeout teardown 完成前仍会唤醒 chat waiter，已用失败回归复现并修正 `finishRunAttempt` 的释放判定；专项独立复审确认无新增问题。全范围独立复审确认 `run-deadlines.ts` 的 `jobs` 修复有效，除 retained-Computer 唤醒外无其他可执行回归；该唯一问题已修复，随后唤醒守卫专项复审也无新增问题。全量门禁收尾另修复了范围外 fixture/类型/共享原语阻断，并以先失败后通过的回归覆盖 Codex startup deadline、interrupt acknowledgement、终态不可变性、存活子进程检测、初始化期间取消优先级、fatal startup handler 清理、readiness 取消、CLI leader 崩溃后遗留子进程清理和 Windows 无 PID spawn 错误保留；最新 Codex 36/36、shared process-tree 9/9，合并复验 45/45，Codex 单独二次复验 36/36；local-model 3/3、desktop command 14/14 通过，两个负载敏感文件分别 2/2 与 12/12 通过。最终独立复审确认原 Windows 无 PID 清理问题已修复，并发现、修复了 readiness 测试在孙进程创建前取消的竞态；专项复审确认无剩余可执行问题，P1-02 已关闭。全仓 Lint 既存诊断、原生 Windows Job 执行、真实 provider、设备和 E2E 未验证边界保持不变。

## 13. 安全与隐私

- RPC 从服务端加载 Run/Space/Bot 关系；不信任客户端声明的 threadId、botId、parentRunId 或 actor。
- Event payload 使用 allowlist，禁止 Authorization header、cookie、secret、完整工具输入和供应商原始错误。
- 用户可见失败继续使用 `userRunError` 脱敏；日志保留 trace，不记录凭据。
- Workflow 定义不可执行任意代码；条件表达式使用受限 DSL。
- Subagent capability scope 只能收紧；策略变化后重新求交。
- Computer 高风险动作仍走现有审批；Workflow approval 不绕过 Tool Runtime。
- 所有新增 JSON 列使用 `readJsonColumn`；值不可读时按行报告并跳过，不猜测。
- 新 `cipher` 字段若未来用于远程 secret，必须先登记 `secret-holder-columns.json`；本设计不新增 cipher 字段。
- 外部副作用至少一次投递，必须使用稳定幂等键并对账。

## 14. 迁移、兼容与回滚

| 变更                    | 前向兼容                           | 回滚                                                 |
| ----------------------- | ---------------------------------- | ---------------------------------------------------- |
| Event nullable 元数据   | 旧 worker 写 null；API 按 v0 读    | 回滚代码忽略列，不删数据                             |
| Task input/output       | 旧 Task 无值仍走 prompt/文本       | 忽略新列，保留历史                                   |
| Run capabilityScope     | 新 worker 对 null 保持旧行为       | 非空范围出现前必须排空旧 worker                      |
| Run pausedAt/generation | 旧客户端看到 waiting_input         | 开放暂停前排空旧 worker；回滚前恢复或取消 paused Run |
| Workflow 表与 trigger   | 旧代码忽略表，但可能不认识 trigger | 停写、排空/取消运行；保留兼容 worker 或保留数据      |
| 新 RPC/UI               | additive，旧客户端不使用           | 关闭新入口，旧线程 UI 和 Stop 继续工作               |
| Workflow 定义发布       | 运行使用 snapshot，不受新版本影响  | 保留已发布定义和历史运行                             |

禁止：

- 用破坏性 down migration 删除新业务数据；
- 在旧 worker 仍能领取时启用其不支持的能力范围、暂停或 Workflow trigger；
- 通过 feature flag 长期保留双写或两套状态源；
- 回滚时把已提交外部副作用当作从未发生。

## 15. 风险与验收追踪

| 风险                     | 影响                | 缓解/验收                                           |
| ------------------------ | ------------------- | --------------------------------------------------- |
| 事件投影误判状态         | UI 与 worker 不一致 | 终态优先、显式事件、纯函数穷举测试                  |
| 实时 publish 丢失        | 客户端停在旧状态    | reconnect + cursor 补读测试                         |
| 旧 worker 忽略新安全字段 | 子任务越权          | 先部署新 worker、排空旧 worker、再写非空范围        |
| token/成本在途超限       | 有限超支            | 下一次调用前禁止 + 用量回写 + 明确边界              |
| Workflow 未知副作用重放  | 重复外部操作        | ExternalEffect 对账，禁止盲目 retry                 |
| 循环/并行失控            | 资源耗尽            | 每 Workflow 上限、revision 上限、deadline、恢复测试 |
| 画布坐标影响执行         | 相同图不同结果      | order/entry 分离，坐标变更等价测试                  |
| 迁移阻塞发布             | 旧代码不可运行      | 只加 nullable/新表，先 expand，后切代码             |
| UI 状态噪声              | 用户难以判断        | ux-declutter 截图审查，渐进披露                     |

需求追踪：

- §12 Phase 1 的 Run 状态/事件 → §5、§6、P1-01/02。
- 检查点、取消、重试、恢复 → §5.6、§6、§9、§12。
- Subagent 独立线程 → §7。
- Workflow 节点运行态 → §8、§9。
- 并行、条件、审批、安全恢复 → §8.2、§9、§12、§13。
- 前端任务看板和运行详情 → §10、P1-06/07。
- §13 的兼容、迁移、回滚、风险 → §14、§15。
- §13.2 DoD → §12.3、§10.2、§16。

## 16. 文档与运维更新

实施时同步更新：

- `docs/architecture/03-Agent-Runtime架构分析.md`：当前 Run/Event/checkpoint 事实。
- `docs/architecture/04-多Agent协作架构设计.md`：Subagent 结构化契约和能力范围。
- 新增 Workflow 架构与 API 文档，替换历史“图算法已有完整 Workflow”的暗示。
- `docs/run-execution.md`：Workflow backup job、取消和恢复路径。
- API 文档：RPC 输入输出、授权、错误 code、游标语义。
- 配置文档：预算、并行、循环、超时上限；不新增供应商专属环境变量。
- 运维手册：worker 排空、迁移、兼容 worker、回滚和未决副作用对账。
- 验收清单：逐项关联 P1-01 至 P1-07 的测试证据。

## 17. 当前停止点

本设计已完成文件清单、数据模型、API、状态流、兼容、迁移、回滚、风险和测试计划。B0 已恢复可编译基线并修复 5 项仓库规则阻断；全量 Type Check 24/24、仓库规则 171/171、完整 Build 7/7 均通过，contracts 与 core 全套测试通过。全仓 Biome 仍有 592 个既存错误，主要来自无关的未提交 UI/移动端改动，B0 的定向文件检查干净。第五轮全量 Test 为 1 file / 1 test failed、1,856 files / 32,390 tests passed；唯一失败是 activity 写入测试未纳入 P1-01 新增的四个可空元数据字段，生产语义无需改变，测试断言已修正并定向 8/8 通过；第六轮全量 Test 为 1,857 files / 32,391 tests passed、207 files / 1,592 tests skipped，exit 0，P1-01 验证完成。

P1-01 已完成最小实现：可空 Event 元数据迁移、严格 v1 写入校验、legacy v0 安全映射、初始 planning writer、纯 Run 投影、Space 授权的 get/events/children API、稳定子 Run 游标、可靠 realtime 通知和运维文档。独立差异审查发现首屏事件查询会漏掉序号 0；已先复现失败，再改为无游标时 `seq >= 0`，并补上 PostgreSQL/HTTP 序号 0 与三个详情接口跨 Space 拒绝用例。修复后 8 个相关测试文件共 251 个测试通过。最新全量 Type Check 24/24、完整 Build 7/7 通过。一次性本地 PostgreSQL 18.6 已完成全量迁移，真实 HTTP/PostgreSQL 集成 3/3 通过，覆盖加密 payload、Prisma 最新事件查询、同 Space 成员读取归档历史、三个接口的跨 Space 404、序号 0 游标和稳定子 Run 分页。

独立 B0 差异审查未发现具体回归，并确认 `localAgents.list` 只做普通登录鉴权且刷新会探测宿主机；该既存功能是独立上线阻断项，不得静默删除或改写，也不得夹带进 P1-01。下一步先完成最新格式检查、仓库规则、全量 Type Check/Build/Test、P1-01 独立差异审查和 PostgreSQL/HTTP 集成；这些证据齐全后才关闭 P1-01 并进入 P1-02。全仓 lint 债务由对应改动所有者另行清理，不得批量改写无关文件或降低规则。不得直接实现 Workflow UI 或跳过 Run 可靠性。

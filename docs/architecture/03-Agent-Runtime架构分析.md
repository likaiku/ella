# 03 · Agent Runtime 架构分析

> 本文先给出**当前运行时的源码事实**，再给出**目标统一运行时**的设计。所有目标设计均以「不破坏现有 Run/Attempt/Checkpoint」为前提。
> 核心证据：`packages/adapters/src/runs/**`、`packages/core/src/runs/run-state.ts`、`packages/contracts/src/ids.ts`、`packages/adapter-kit/src/interfaces.ts`、`packages/db/prisma/schema.prisma`。

---

## 1. 审计结论

| 能力 | 状态 | 结论 |
| --- | --- | --- |
| 单 Agent 执行循环 | **CURRENT** | Pi Runtime + 工具循环，稳定 |
| 生命周期与租约 | **CURRENT** | 状态机、fence、租约续期、恢复齐全 |
| 检查点 | **CURRENT** | Turn 级版本化检查点 |
| 取消 | **CURRENT** | `runs.stop` → `cancelled`，abort 通道 |
| 重试 | **PARTIAL** | 有重试与退避，但不是统一的「失败分类 → 策略」表 |
| Human-in-the-loop | **CURRENT** | ask_user / takeover / 审批暂停 |
| 统一事件协议 | **PARTIAL** | 内部事件 → 线程事件存在，但无版本化 `AgentEvent` 信封 |
| 用户级暂停/恢复 | **MISSING** | 只有 stop 与 waiting_input，无 `paused` |
| 编排感知 | **MISSING** | Runtime 不知道 DAG/多 Agent 计划 |
| 并行工具执行 | **PARTIAL** | 工具循环串行；Subagent 并行 |

---

## 2. 总体架构与组件地图

```mermaid
flowchart TB
  subgraph Entry
    START["RunStarter<br/>runs/lifecycle/run-start.ts"]
    HOST["RunWorkerHost<br/>run-execution.ts"]
    RECON["Reconciler<br/>wakeups/job-reconciler.ts"]
  end

  subgraph Lifecycle
    CLAIM["claimRun<br/>lease + fence"]
    RENEW["renewRunLease"]
    FINAL["finalizeRun"]
    STOP["stopRun / cancel"]
    RECOVER["recoverRun / backoff"]
  end

  subgraph Executor
    ASSEMBLE["assembleRunTurn<br/>assembly/*"]
    TURN["runAgentTurn<br/>turn/run-turn.ts"]
    MODEL["runModelTurn<br/>turn/run-model-turn.ts"]
    TOOL["runTurnTools<br/>turn/run-turn-tools.ts"]
    CKPT["TurnCheckpoint<br/>turn/turn-checkpoint.ts"]
    PAUSE["pause for input/takeover<br/>turn/run-turn-pause.ts"]
  end

  subgraph Runtime
    PI["PiAgentRuntime<br/>runtime/pi/*"]
    STREAM["runtime-stream.ts"]
    COMPACT["context/history-compaction.ts"]
  end

  START --> CLAIM
  HOST --> CLAIM
  RECON --> CLAIM
  CLAIM --> ASSEMBLE
  ASSEMBLE --> TURN
  TURN --> MODEL
  TURN --> TOOL
  MODEL --> PI
  PI --> STREAM
  STREAM --> TURN
  TOOL --> TURN
  TURN --> CKPT
  TURN --> PAUSE
  TURN --> FINAL
  TURN -->|"RenewLease"| RENEW
  STOP --> FINAL
```

---

## 3. 当前 Agent 实现方式

- **运行时接口**：`AgentRuntime`（`packages/adapter-kit/src/interfaces.ts:426`）暴露 `describe()` 与异步事件流 `run(request)`；实现为 `PiAgentRuntime`（`packages/adapters/src/runtime/pi/pi-runtime.ts:152`）。
- **模型层**：`AgentRunModel`（`packages/adapter-kit/src/types.ts:631`）统一 `stream()`、消息、工具 schema、usage；`runtime-stream.ts` 把 provider 流转换为 `AgentRuntimeEvent`。
- **工具层**：工具不是 Runtime 内部实现，而是由 **Run 层**在每回合构建并提供给模型（`run-tool-selection.ts`、`run-turn-tools.ts`）。Runtime 只负责「模型说了什么」，Run 层负责「工具做什么、是否需要审批」。
- **上下文**：`assembleRunTurn` 从 DB 读取历史、记忆、图片、技能提示、系统提示，构造 `AgentRunRequest`。
- **事件**：Runtime 发出 `AgentRuntimeEvent`（text delta、tool start/end、ask、takeover、usage、error、done…）；Run 层翻译为线程事件与数据库状态。

**关键设计判断**：Ella 的「Agent」不是一个自治对象，而是**持久配置（Bot）+ 一次 Run + 一组工具与策略**。这是可靠的，但也意味着编排能力必须建立在 Run 之上，而不是替换 Runtime。

---

## 4. 生命周期

### 4.1 持久状态（CURRENT）

`RunStatus`（`packages/contracts/src/ids.ts:15`）：

```ts
"queued" | "leased" | "running" | "waiting_input" | "waiting_takeover"
| "completed" | "failed" | "cancelled"
```

合法迁移（`packages/core/src/runs/run-state.ts:51`）：

| From \ To | leased | running | waiting_input | waiting_takeover | completed | failed | cancelled | queued |
| --- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| queued | ✓ |  |  |  |  |  | ✓ |  |
| leased |  | ✓ |  |  |  |  | ✓ | ✓ |
| running | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| waiting_input |  | ✓ |  |  |  |  | ✓ | ✓ |
| waiting_takeover |  | ✓ |  |  |  |  | ✓ | ✓ |
| completed |  |  |  |  |  |  |  |  |
| failed |  |  |  |  |  |  |  | ✓ |
| cancelled |  |  |  |  |  |  |  |  |

**语义**

- `queued`：已持久化，等待执行（可能由队列备份唤醒）。
- `leased`：已被某 worker 认领，尚未开始模型回合。
- `running`：执行中（模型、工具、审批等待都在此状态内，除下条）。
- `waiting_input`：等待用户回答（`ask_user`、审批卡、澄清）。
- `waiting_takeover`：等待用户接管电脑。
- `failed → queued`：可重试失败会重新排队。
- `completed` / `cancelled`：终态。

### 4.2 Attempt（CURRENT）

每次执行是 `Attempt`，记录 `fence`、`status`、`startedAt/finishedAt`、错误。`status` 取值包括 `running`、`completed`、`failed`、`cancelled`、`interrupted`、`setup_failed`（`run-lifecycle.ts:222,660`）。`interrupted` 用于「租约丢失/进程退出，但不是模型失败」。

### 4.3 目标状态机（PROPOSED，不改变持久枚举）

为满足企业平台语义，引入**运行时投影状态** `AgentRunState`，由 `RunStatus + RunPhase + BlockReason` 计算：

| 目标状态 | 现有持久表示 | 说明 |
| --- | --- | --- |
| `PENDING` | `queued` / `leased` | 尚未产生模型事件 |
| `PLANNING` | `running` + `phase=planning` | 编排器生成/修订计划 |
| `RUNNING` | `running` + `phase=model` | 模型推理或直接回复 |
| `WAITING_TOOL` | `running` + `phase=tool` | 工具执行中（长任务可发心跳） |
| `WAITING_APPROVAL` | `waiting_input` + `block=approval` | 审批卡已持久化 |
| `PAUSED` | **新增** `paused`（Phase 1 / P1-04 兼容迁移） | 用户主动暂停，不释放上下文 |
| `COMPLETED` | `completed` | |
| `FAILED` | `failed` | |
| `CANCELLED` | `cancelled` | |

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PLANNING: 编排计划
  PENDING --> RUNNING: 单 Agent 直接执行
  PLANNING --> RUNNING: 计划就绪
  RUNNING --> WAITING_TOOL: 调用工具
  WAITING_TOOL --> RUNNING: 工具返回
  RUNNING --> WAITING_APPROVAL: 需要审批
  WAITING_APPROVAL --> RUNNING: 批准
  WAITING_APPROVAL --> CANCELLED: 拒绝/过期
  RUNNING --> PAUSED: 用户暂停
  PAUSED --> RUNNING: 用户恢复
  RUNNING --> COMPLETED
  RUNNING --> FAILED
  FAILED --> PENDING: 可重试
  PENDING --> CANCELLED
  PLANNING --> FAILED
  COMPLETED --> [*]
  FAILED --> [*]
  CANCELLED --> [*]
```

> **一致性原则**：LangGraph 的 checkpoint 只作为 `PLANNING/RUNNING` 的内部快照，**不对外暴露第二套状态**；对外唯一状态是上述投影（详见 04）。

---

## 5. 执行流程（CURRENT）

### 5.1 执行时序图

下图是一次 Run 从认领到终态的完整时序：

```mermaid
sequenceDiagram
  participant API as API/Worker
  participant L as Lifecycle
  participant A as Assembly
  participant T as Turn
  participant R as Pi Runtime
  participant TL as Tool Layer
  participant DB as Postgres
  participant NF as Realtime

  API->>L: claimRun(runId, owner)
  L->>DB: UPDATE run SET leased, leaseOwner, fence+1
  L->>DB: INSERT attempt(running)
  L->>A: assembleRunTurn
  A->>DB: 读历史/记忆/图片/技能
  A-->>T: PreparedTurn(messages, tools, systemPrompt)
  loop 最多 MAX_TURN_STEPS
    T->>DB: 写 checkpoint(step, state)
    T->>R: run(request)
    R-->>T: AgentRuntimeEvent*
    alt 文本
      T->>DB: 追加消息/事件
    else 工具调用
      T->>TL: 选择 → 门禁 → 执行
      TL-->>T: ToolResult / pause
    else 需要输入/接管
      T->>DB: 状态 → waiting_input / waiting_takeover
      T-->>API: 释放租约
    end
    T->>DB: 续租
  end
  T->>L: finalizeRun(completed/failed)
  L->>DB: 清租约、写终态
  T->>NF: publish(thread)
```

### 5.2 核心业务流程

1. **认领**：worker 用 `claimRun` 取得租约并递增 fence；旧 worker 立即失去写权限。
2. **组装**：读取历史、记忆、图片、技能、工具与预算，形成一次回合请求。
3. **推进**：模型流结束后，若有工具调用则进入工具回合；工具结果回填后继续模型；直到无工具调用或达到上限。
4. **交还**：每步写检查点；租约失效、停机或等待输入时释放执行权。
5. **终态**：完成/失败/取消；失败按分类决定是否重新排队。

---

## 6. 模型调用机制

- **模型解析**：`model-choice.ts` / `model-context.ts` 依据 Space 默认、Bot 选择、角色（主模型/审批模型/电脑模型/语音模型）、可用凭证与能力（图片、上下文窗口）选择模型。
- **请求构造**：`run-model-turn.ts` 构造 `AgentRunRequest`：system prompt、messages、tools、toolChoice、温度、思考等级、输出格式。
- **流式**：`runtime-stream.ts` 把 provider 流变成 `AgentRuntimeEvent`（`text.delta`、`toolcall.delta`、`usage`、`done`、`error`）。
- **重试**：provider 错误经 `model-retry`/`retry` 原语处理；`parseRetryAfter` 支持 `Retry-After`；429/5xx 可重试，4xx 业务错误不重试。
- **用量**：`UsageRecord` 记录 tokens、模型、用户/空间、来源；积分扣减与消费上限在 API 层。
- **上下文压缩**：`runtime/context/history-compaction.ts` 在接近窗口时压缩旧历史；`run-context.ts` 计算预算。

**缺口**

- 无「模型能力 → 工具/多模态可用性」的统一声明（部分在 `model-modalities.ts`）。
- 无按模型/任务的延迟与成功率熔断。
- 无统一的「模型路由策略」（成本优先/质量优先/地域）。

---

## 7. Tool Calling 机制

### 7.1 流程

```mermaid
flowchart LR
  SEL["run-tool-selection.ts<br/>按 run/权限/场景选择"] --> DEF["工具定义 + 延迟目录"]
  DEF --> MODEL["模型产生 tool_call"]
  MODEL --> GATE["run-tool-gate.ts<br/>只读/写入/外发/支付"]
  GATE -->|"允许"| EXEC["run-tools.ts<br/>按 family 分发"]
  GATE -->|"需要审批"| ASK["审批卡 → waiting_input"]
  ASK -->|"批准"| EXEC
  ASK -->|"拒绝/过期"| DENY["返回 denied"]
  EXEC --> EFF["ExternalEffect<br/>幂等键"]
  EXEC --> RES["ToolResult → 消息/事件"]
```

### 7.2 关键事实

- 工具选择按 Run 触发、权限、后台/前台、付费与媒体开关过滤（`run-tool-selection.ts:112-220`）。
- 内置工具分「始终暴露」与「延迟暴露」，后者通过 `find_tool`/`use_tool`（`builtin-tool-bridge.ts:16-20,89-139`）。
- 审批门禁区分只读/写入、站点外发、读取信任、未授权（`run-tool-gate.ts:123-222`）。
- 工具执行有统一入口 `applyTool`（`packages/adapters/src/runs/tools/run-tools.ts:98`），并在执行前记录 effect。
- 审批卡是持久化消息块（`ask` + `approvalEffectId`），无人值守时有过期任务（`approval-expiry.ts:12-62`）。

### 7.3 缺口

- 无统一工具注册表、版本、健康、熔断、超时策略（见 05）。
- 工具结果没有统一的「结构化产物」约定（部分走 artifact）。
- 并行工具调用未开放（工具循环串行）。

---

## 8. 上下文管理

`assembleRunTurn`（`runs/assembly/*`）按顺序构建：

1. **系统提示**：Bot 身份、指令、可用技能摘要、记忆、当前时间/地点。
2. **历史**：线程消息 + 事件投影；按预算裁剪；压缩摘要。
3. **记忆**：`memory-context.ts` 读取 `bot` 与 `user` 作用域，`buildAgentMemoryPrompt` 排序、截断（`AGENTS_MEMORY_MAX_BYTES`）。
4. **图片**：`run-turn-images.ts` 选择可被模型接受的图片，超过能力则省略并说明。
5. **工具**：工具 schema 与延迟目录。
6. **运行约束**：审批模式、可用电脑、预算、停止条件。

**问题**

- 上下文预算规则分散在多个文件，缺少统一 `ContextBudget` 对象。
- 记忆与检索结果没有统一的来源标记/置信度。
- 无「上下文快照」用于重放/审计（checkpoint 只存必要字段，不存完整 prompt）。

---

## 9. 状态管理与事件机制

### 9.1 三层事件

| 层 | 类型 | 存放 | 用途 |
| --- | --- | --- | --- |
| Runtime | `AgentRuntimeEvent` | 内存流 | 模型/工具细粒度增量 |
| Run | 线程事件 + DB 行 | `Event` 表 | 持久、可订阅 |
| 产品 | `ProductEvent` | 客户端 | 渲染与通知 |

`ThreadEvents`（`packages/db/src/threads/events.ts`）负责追加事件、状态迁移、暂停/恢复、最终化；`eventsAfter` 按 `seq` 读，`subscribe` 通过 fanout 唤醒（`event-stream.ts:50-83`）。

### 9.2 当前事件类型（节选）

`text.delta`、`message`、`tool.activity`、`ask`、`takeover`、`subagent`、`run.status`、`run.error`、`artifact`、`usage`、`approval`、`computer`。

### 9.3 缺口

- 无统一事件信封（`id`、`version`、`runId`、`attemptId`、`seq`、`at`、`type`、`payload`）。
- 事件类型命名不统一（点分/短横/驼峰混用）。
- 无事件 schema 版本与兼容策略。

---

## 10. 任务持久化

| 模型 | 作用 | 关键字段 |
| --- | --- | --- |
| `Task` | 用户/系统的任务 | `spaceId`、`status`、`source` |
| `Run` | 一次执行单元 | `status`、`trigger`、`wakeAt`、`lease*`、`checkpoint` |
| `Attempt` | 一次尝试 | `fence`、`status`、`error` |
| `ExternalEffect` | 审批后的外部副作用 | `effectKey`、`status`、`result` |
| `Event` | 线程事件 | `seq`、`type`、`data` |
| `Message` | 用户可见消息 | `role`、`blocks`、`runId` |

**恢复依据**：`Run.checkpoint`（TurnCheckpoint）+ `Attempt` + `ExternalEffect`。

---

## 11. 异常处理（CURRENT）

- 领域错误：`ClientError` 子类，路由统一翻译（`rpc-errors.ts`）。
- 运行错误分类：`core/src/runs/run-error.ts`（可重试/不可重试/需要用户输入/需要接管）。
- 失败处理：`failRun` 写 Attempt 错误、决定是否重试、发出错误事件；可重试则 `failed → queued`。
- 工具错误：返回结构化错误给模型，不直接杀死 Run；审批/权限错误按策略终止。
- 模型错误：按 provider 错误码分类；超时/限流可重试。
- 未捕获异常：executor 捕获并 `finalizeRun(failed)`，避免租约悬挂。

---

## 12. 重试机制

- **Run 级**：`failed → queued`（状态机允许），由 reconciler 或 wake 重新调度。
- **Turn 级**：`run-execution.ts` 在可重试错误上重新组装并续跑（有上限）。
- **工具级**：部分工具内部重试；`retry`/`pollUntil` 原语统一退避。
- **队列级**：Graphile 的 retries/backoff 作为兜底；`run.continue` 备份 job。
- **缺口**：无统一 `RetryPolicy` 表（按工具/模型/错误类型配置）。

---

## 13. 任务取消

- API `runs.stop`：校验权限 → 置 `cancelled` → 发 abort → 唤醒执行器 → 清理电脑/租约。
- 执行器在模型流/工具边界检查取消信号；`abortableDelay` 用于可中断等待。
- 取消是终态，不能恢复；用户想继续需新建 Run。
- **缺口**：无「暂停」；取消中的外部副作用依赖 effect 记录与幂等。

---

## 14. 检查点（CURRENT）

`TurnCheckpoint`（`packages/adapters/src/runs/turn/turn-checkpoint.ts:24-44`，实际字段以源码为准）：

```ts
interface TurnCheckpoint {
  version: 1;
  computerMode?: ComputerModeCheckpoint; // main/computer 两套凭证无关的模型选择
  provider: string;
  model: string;
  systemPrompt: string;
  pendingToolCallId: string;
  messages: Message[];
  historyMessageIds?: string[];
  ownInstructionsBaseline?: string;     // 保存 systemPrompt 所依据的指令
  effectOccurrences?: Array<{ executionId: string; fingerprint: string; occurrence: number }>;
  toolCallCount?: number;               // 恢复后继续计数，防止工具循环无限
  reply?: unknown;                      // 仅在步骤之间交还时保存
  executionMode?: "parallel" | "sequential";
}
```

- 在步骤边界/交还时写入；`toolCallCount` 与执行器上限共同防止无限工具循环。
- `pendingToolCallId` 表示「模型已请求工具但尚未执行完」，恢复时据此决定是否重放工具。
- `effectOccurrences` 以 `executionId + fingerprint + occurrence` 保证同一副作用不重复执行。
- 检查点写入走 `Run.checkpoint` JSON 字段；读取用 `readJsonColumn`（禁止强转）。

**缺口**

- 不含工具选择快照（工具集变化后恢复可能语义不同）。
- 不含完整系统提示上下文（不可完全重放）。
- 版本只有 1，缺少迁移函数登记。

---

## 15. 任务恢复

- **进程崩溃**：reconciler 每 5 秒扫描 `leased/running` 且租约过期的 Run，重置为 `queued`，新 worker 认领，fence 递增（`job-reconciler.ts:231-256`；`claimRun` 重置 attempt 为 `interrupted`）。
- **正常停机**：`RunDrain` 最多 45 分钟；完成后 `requeue`。
- **步骤间恢复**：`run-turn.ts:329-344` 在下一步前检查租约/停止信号，交还给下一个 worker。
- **审批恢复**：用户回答 → `answerRunInput` → `wakeRun`。
- **电脑恢复**：`computer-recovery.ts` 重建/重连沙箱，checkpoint 工作区。
- **缺口**：无「用户主动暂停后跨天恢复」；无「检查点导出/导入」；无编排级恢复（见 04）。

---

## 16. 并发执行

- 同一 Run 同一时刻只有一个有效 fence；旧 worker 的写入被 fence 拒绝。
- 不同 Run 可并行；`RunExecutionHost` 按内存水位准入，不设全局上限。
- Subagent 是独立 Run，天然并行。
- 工具串行；模型串行；电脑有 `ComputerExecutionLease` 串行化对同一电脑的操作。
- **缺口**：无「同一 Bot 的并发策略」（例如禁止同时改同一文件）；无编排级并行上限。

---

## 17. Human-in-the-loop

| 场景 | 机制 | 状态 |
| --- | --- | --- |
| 提问 | `ask_user` 工具 → `ask` 消息块 → `waiting_input` | CURRENT |
| 通知 | `message_user` | CURRENT |
| 接管电脑 | `request_takeover` → `waiting_takeover` | CURRENT |
| 工具审批 | 门禁 → 审批卡 → `waiting_input`（`approvalEffectId`） | CURRENT |
| 计划审批 | 无 | MISSING（Phase 3） |
| 多 Agent 人工介入 | 无 | MISSING（Phase 3） |

审批模式：Ask / Auto / Never ask；自动审批模型可代审；支付、保存卡、保存登录、首次使用电脑强制询问（`docs/approvals.md`）。

---

## 18. 目标设计：统一 Agent Runtime 契约

### 18.1 设计目标

1. **唯一状态源**：Run 的持久状态与检查点是唯一事实；编排器不得另建状态。
2. **统一事件**：所有运行时/编排/工具事件映射为版本化 `AgentEvent`。
3. **可暂停/恢复**：新增 `PAUSED`，支持跨进程、跨天恢复。
4. **可编排**：Runtime 接受「计划/步骤」上下文，但不内嵌 DAG。
5. **向后兼容**：旧客户端只读 `ProductEvent`，新增字段可选。

### 18.2 接口（PROPOSED）

```ts
// packages/contracts/src/agent/events.ts
export type AgentEventType =
  | "run.status" | "run.phase" | "run.heartbeat"
  | "plan.updated"
  | "step.started" | "step.finished"
  | "model.started" | "model.delta" | "model.finished"
  | "tool.requested" | "tool.started" | "tool.finished" | "tool.denied"
  | "approval.requested" | "approval.resolved"
  | "agent.spawned" | "agent.finished"
  | "artifact.created"
  | "memory.retrieved"
  | "computer.frame" | "computer.takeover"
  | "run.error" | "run.completed" | "run.cancelled";

export interface AgentEvent<T = unknown> {
  id: string;                 // ULID
  version: 1;                 // 事件协议版本
  runId: string;
  attemptId?: string;
  spaceId: string;
  seq: number;                // 与 Thread Event 对齐
  at: string;                 // ISO
  type: AgentEventType;
  actor: { kind: "agent" | "user" | "system" | "tool"; id: string };
  payload: T;
}
```

```ts
// packages/core/src/agent/contract.ts
import type { AgentEvent } from "@ella/contracts/agent/events";

export interface AgentRuntime {
  describe(): RuntimeDescriptor;
  /** 单次模型循环；由 Run 层驱动，不拥有 Run 生命周期 */
  run(request: AgentRunRequest, signal: AbortSignal): AsyncIterable<AgentRuntimeEvent>;
  abort(reason: string): Promise<void>;
}

export interface AgentRunRequest {
  runId: string;
  attemptId: string;
  step: number;
  systemPrompt: string;
  messages: AgentMessage[];
  tools: ToolSchema[];
  model: ModelSelection;
  budget: ContextBudget;
  plan?: PlanSnapshot;        // 编排层注入，可为空
  metadata: Record<string, string>;
}
```

```ts
// packages/core/src/agent/state.ts
export type AgentRunState =
  | "PENDING" | "PLANNING" | "RUNNING" | "WAITING_TOOL"
  | "WAITING_APPROVAL" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface AgentRunSnapshot {
  runId: string;
  state: AgentRunState;
  phase?: "planning" | "model" | "tool" | "finalize";
  block?: { kind: "input" | "approval" | "takeover" | "paused"; ref?: string };
  plan?: PlanSnapshot;
  agents: AgentSummary[];
  lastEventSeq: number;
  updatedAt: string;
}
```

### 18.3 事件映射

| Runtime 事件 | AgentEvent | 说明 |
| --- | --- | --- |
| `text.delta` | `model.delta` | 合并到消息块 |
| `toolcall.start` | `tool.requested` | 含工具名/参数摘要 |
| `tool.result` | `tool.finished` | 含结果摘要/产物引用 |
| `ask` | `approval.requested` 或 `run.status(waiting_input)` | 按块类型 |
| `usage` | `model.finished` | 含 tokens/成本 |
| `error` | `run.error` | 分类 |
| `done` | `run.completed` | 终态 |

### 18.4 数据模型（PROPOSED，纯新增）

```prisma
model AgentRunPlan {
  id        String   @id @default(cuid())
  spaceId   String
  runId     String   @unique
  version   Int      @default(1)
  graph     Json     // PlanGraph：nodes/edges/assignments
  status    String   @default("active") // active/superseded
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@index([spaceId, runId])
  @@map("agent_run_plans")
}

model AgentEventLog {
  id        String   @id @default(cuid())
  spaceId   String
  runId     String
  attemptId String?
  seq       BigInt
  type      String
  payload   Json
  createdAt DateTime @default(now())
  @@unique([runId, seq])
  @@index([spaceId, createdAt])
  @@map("agent_event_logs")
}
```

> 事件日志可选：初期可直接复用 `Event` 表，增加 `agentType` 字段；当需要跨 Run 编排审计时再落独立表。

### 18.5 暂停/恢复

- 新增 `paused` 状态：`running → paused → running`（Phase 1 / P1-04 迁移）。
- 暂停保存：当前消息、checkpoint、计划版本、待执行工具、电脑状态。
- 恢复：校验 fence 与计划版本；若计划已过期，编排器重新规划。
- 与 `waiting_input` 的区别：暂停不需要外部答案，只是用户主动停止消耗。

### 18.6 错误处理与重试策略（PROPOSED）

```ts
export type FailureClass =
  | "transient" | "rate_limit" | "auth" | "invalid_request"
  | "tool_contract" | "permission" | "sandbox" | "cancelled";

export interface RetryPolicy {
  class: FailureClass;
  maxAttempts: number;
  backoff: "none" | "exponential" | "retry_after";
  baseMs?: number;
  maxMs?: number;
}
```

按 `FailureClass` 统一决定：重试、换模型、降级、要求审批、终止。

### 18.7 权限设计

- Runtime 不直接判断权限；工具门禁与 `PolicyDecision` 在 Run 层（见 05、11）。
- 编排器只能调用 `ToolRuntime`，不能绕过门禁。
- `PAUSED/WAITING_APPROVAL` 的恢复必须校验「当前用户仍有权限」。

### 18.8 测试方案

- 状态机：覆盖全部合法/非法迁移（表驱动）。
- 检查点：崩溃注入（`kill -9`、断开 DB、租约过期）后断言只执行一次副作用。
- 事件：协议快照测试 + 旧客户端兼容测试。
- 暂停/恢复：跨进程、跨天、计划过期。
- 并发：同 Run 双 worker、fence 冲突、电脑独占。

### 18.9 部署与迁移

- 不改现有列；新增表/可空列。
- `paused` 状态在 Phase 1（P1-04）作为普通迁移添加（字符串列无需 DDL 枚举）。
- 事件 `version` 从 1 开始；客户端忽略未知类型。
- 回滚：旧版本代码不认识 `paused` 时，API 将 `paused` 投影为 `waiting_input`。

### 18.10 模块职责（目标）

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| `RunLifecycle` | 认领、租约、fence、终态、重试调度 | 模型与工具细节 |
| `RunExecutor` | 组装、回合推进、检查点、暂停/恢复 | 图编排 |
| `AgentRuntime` | 单次模型流与工具调用意图 | 工具执行、权限 |
| `ToolRuntime` | 解析、策略、审批、执行、副作用、审计 | 计划与路由 |
| `Approval` | 人工决策与过期 | 执行工具 |
| `Orchestrator` | 计划、路由、并行、聚合 | 拥有 Run 状态 |
| `EventStream` | 事件持久化、订阅、补齐 | 业务判断 |

### 18.11 API 设计（PROPOSED）

```ts
runs: {
  snapshot: oc.input(z.object({ runId: z.string() })).output(AgentRunSnapshotSchema),
  subscribe: oc.input(z.object({ runId: z.string(), cursor: z.number().default(0) }))
    .output(eventIterator(AgentEventSchema)),
  pause: oc.input(z.object({ runId: z.string() })).output(z.object({ ok: z.boolean() })),
  resume: oc.input(z.object({ runId: z.string() })).output(z.object({ ok: z.boolean() })),
  cancel: oc.input(z.object({ runId: z.string(), reason: z.string() })).output(z.object({ ok: z.boolean() })),
}
```

- 权限：仅 Run 所有者、Space 管理员可暂停/恢复/取消；订阅需可读该线程。
- 错误：`RunNotFound`、`RunNotPausable`、`RunNotResumable`、`RunAlreadyTerminal`。
- 幂等：重复 pause/resume 返回 `ok: true`，不改变终态。

---

## 19. 与 LangGraph 的边界（提前声明）

| 职责 | 归属 |
| --- | --- |
| Run 生命周期、租约、状态、检查点 | Ella Run Runtime（唯一状态源） |
| 单 Agent 模型/工具循环 | Ella `AgentRuntime`（Pi） |
| 多 Agent 图、路由、并行、fan-in | LangGraph（Orchestrator） |
| 工具执行、审批、副作用 | Ella ToolRuntime + Approval |
| 编排 checkpoint | LangGraph checkpointer，`thread_id = orchestration:<runId>`，存储于 Postgres；对客户端不可见 |
| 人工中断 | LangGraph `interrupt()` ↔ Ella `waiting_input` 映射 |

详见 [04 多 Agent 协作架构设计](./04-多Agent协作架构设计.md)。

---

## 20. 结论

**DEPRECATED（建议逐步淘汰）**：不推荐继续扩展「`AgentRuntimeEvent` 直连 UI」、在 `RunStatus` 上叠加多重语义、在 `catch` 内构造 RPC 错误；统一走 `AgentEvent` 与 `ClientError`。

Ella 的 Runtime 已经是**生产级单 Agent 执行器**。本次升级不应重写它，而应：

1. 增加 `AgentEvent` 信封与 `AgentRunState` 投影（Phase 1）。
2. 增加 `paused` 与统一重试策略（Phase 1/3）。
3. 把编排能力放在 Runtime 之上（Phase 3）。
4. 所有新能力都必须写回 Run 的检查点与事件，禁止旁路状态。

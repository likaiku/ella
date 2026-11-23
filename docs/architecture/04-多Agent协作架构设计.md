# 04 · 多 Agent 协作架构设计

> 目标：在不替换现有 Run Runtime 的前提下，引入**图式编排层**，支持 Supervisor / Planner / Worker / Reviewer 协作、并行 fan-out/fan-in、人工审批与失败恢复。
> 关键结论：**LangGraph 只负责编排；Ella Run 负责执行；两者只有一个对外状态源。**
> 技术基线：`@langchain/langgraph` 1.7.5（npm，2026-11 检索）、Node 24、PostgreSQL。LangGraph v1 使用 `StateGraph`、`interrupt()`、`Command({ resume })` 与 checkpointer；本文不使用已废弃的旧写法。

---

## 1. 现状与差距

### 1.1 CURRENT

| 能力 | 实现 | 证据 |
| --- | --- | --- |
| 子 Agent | `run_subagent` 工具创建独立 Run，父 Run 收到 `thread.subagent` 事件 | `packages/adapters/src/runs/turn/run-turn.ts:346-402` |
| 后台助手 | `background_helper` / `helper_result` 触发器 | `packages/core/src/runs/run-state.ts:109-110` |
| Agent 间消息 | `bot_message`（Bot 到 Bot） | `packages/core/src/peers/*`、`packages/adapters/src/runs/tools/*` |
| 并行 | 多个 Subagent Run 可并行 | Run 独立租约 |
| 工作流原型 | agent/model/condition/approval/output 节点与就绪计算 | `packages/core/src/workflows/workflow-graph.ts` |

### 1.2 PARTIAL / MISSING

- **PARTIAL**：Subagent 是一等 Run，但没有结构化任务契约、DAG、结果聚合、失败传播。
- **PARTIAL**：`workflow-graph.ts` 只是纯算法，无 DB、无执行器、无 UI、无版本。
- **MISSING**：Supervisor/Planner/Reviewer 角色；共享黑板；计划审批；节点级重试/补偿；并行上限；编排恢复。

### 1.3 为什么不能直接「把现有 Agent 逻辑重写成 LangGraph」

1. 现有 Runtime 已经解决租约、fence、检查点、取消、审批、电脑、工具、事件——重写会丢掉可靠性。
2. LangGraph 的 checkpoint 与 Ella 的 Run checkpoint 会形成**两套状态**，一旦不一致就无法解释「任务现在到底在哪」。
3. 企业的审计要求以 Run 为唯一凭证；LangGraph 内部状态不应直接暴露给用户或计费。

**因此采用「编排外壳 + 执行内核」**：

```mermaid
flowchart TB
  subgraph Orchestration["编排层（新增）"]
    LG["LangGraph StateGraph<br/>plan / route / fan-out / fan-in / interrupt"]
    CKP["Orchestration Checkpoint<br/>(Postgres, 仅内部)"]
  end

  subgraph Execution["执行层（现有）"]
    RUN["Run / Attempt / Lease / Fence"]
    RT["Pi AgentRuntime"]
    TOOL["ToolRuntime + Approval"]
    COMP["Computer Runtime"]
  end

  API["API: runs.create(orchestrated)"] --> RUN
  RUN --> LG
  LG -->|"node.agent"| RUN2["Sub-Run per Agent Node"]
  RUN2 --> RT
  RUN2 --> TOOL
  RUN2 --> COMP
  LG --> CKP
  LG -->|"AgentEvent"| RUN
```

---

## 2. 设计原则

1. **单一状态源**：对外只有 Run 状态；LangGraph checkpoint 的 `thread_id = orchestration:<runId>`，只服务编排恢复。
2. **节点即 Run**：每个 Agent 节点启动一个**子 Run**（`parentRunId` 指向编排 Run），复用现有执行、审批、电脑、计费。
3. **工具不绕过门禁**：编排节点只能通过 `ToolRuntime.invoke()`，不能直接调 provider。
4. **事件统一**：编排事件映射为 `AgentEvent`（见 03），再落到线程事件。
5. **可降级**：没有 LangGraph 时，`LocalOrchestrator` 用确定性执行器跑同一份 `PlanGraph`。
6. **渐进启用**：按 Space/Bot 开关；默认关闭，单 Agent 路径完全不变。

---

## 3. 模块职责与角色设计

| 角色 | 职责 | 模型建议 | 工具/权限 | 产物 |
| --- | --- | --- | --- | --- |
| **Supervisor** | 理解目标、拆分任务、选择 Worker、汇总结果、决定是否继续 | 强推理、低成本 | 只读工具 + 编排控制（不直接改文件） | `PlanGraph`、最终答复 |
| **Planner** | 把目标转成可执行 DAG（节点、依赖、验收、预算） | 强推理 | 只读检索、计划校验 | `PlanGraph` v1 |
| **Research** | 检索网页/文档/记忆，产出带引用的结论 | 长上下文 | 浏览器只读、搜索、记忆检索 | `ResearchBrief`（含来源） |
| **Coding** | 读写代码、运行测试、产出 diff | 代码强模型 | 文件、终端、Git（受审批） | `Patch` + 测试报告 |
| **Browser** | 登录后操作网页、填表、抓取 | 视觉/工具模型 | 浏览器、截图、受控点击 | 页面快照、结构化数据 |
| **Data** | SQL/表格/统计分析 | 结构化强模型 | 数据库只读、Python/分析工具 | `Dataset`/`Chart` |
| **Review** | 校验事实、代码质量、合规、引用 | 强推理 | 只读 + 测试运行 | `ReviewReport`（pass/fail + 证据） |

**角色不是新实体**：每个角色是一个 `AgentProfile`（PROPOSED），包含 system prompt、模型路由、工具白名单、电脑权限、预算、审批策略。它复用 `Bot` 的配置结构，但作用域是「本次编排」。

```ts
// packages/core/src/orchestration/agent-profile.ts
export interface AgentProfile {
  id: string;
  role: "supervisor" | "planner" | "research" | "coding" | "browser" | "data" | "review";
  title: string;
  instructions: string;          // 进入子 Run 的 system prompt 片段
  model: ModelRoute;
  tools: { allow: string[]; deny?: string[] };
  computer?: { enabled: boolean; browser?: boolean; desktop?: boolean };
  budget: { maxSteps: number; maxTokens: number; maxWallMs: number };
  approval: "inherit" | "strict" | "auto";
}
```

---

## 4. 总体架构

```mermaid
flowchart TB
  subgraph Client
    UI["Web / Mobile / Desktop"]
  end

  subgraph API
    RPC["runs.create / orchestration.*"]
    PLANAPI["plan.approve / plan.revise"]
  end

  subgraph Orchestrator
    SUP["Supervisor Node"]
    PLN["Planner Node"]
    ROUTE["Router (conditional edges)"]
    FAN["Send fan-out"]
    JOIN["Reducer / fan-in"]
    REV["Review Node"]
    HITL["interrupt() 人工审批"]
  end

  subgraph Workers["Agent Nodes → 子 Run"]
    R1["Research A"]
    R2["Research B"]
    CD["Coding"]
    BR["Browser"]
    DA["Data"]
  end

  subgraph Core
    RUN["Run Runtime"]
    TR["ToolRuntime"]
    MEM["MemoryRetriever"]
    ART["Artifact Store"]
  end

  UI --> RPC --> RUN
  RUN --> SUP
  SUP --> PLN --> ROUTE
  ROUTE --> FAN
  FAN --> R1 & R2 & CD & BR & DA
  R1 & R2 & CD & BR & DA --> JOIN
  JOIN --> REV
  REV -->|"不通过"| ROUTE
  REV -->|"通过"| SUP
  SUP --> HITL
  R1 & R2 & CD & BR & DA --> RUN
  RUN --> TR
  RUN --> MEM
  RUN --> ART
```

---

## 5. LangGraph 集成设计

### 5.1 图定义（PROPOSED）

```ts
// packages/adapters/src/orchestration/langgraph/graph.ts
import { StateGraph, Annotation, Send, Command, interrupt } from "@langchain/langgraph";

const PlanState = Annotation.Root({
  goal: Annotation<string>(),
  constraints: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  plan: Annotation<PlanGraph | null>({ reducer: (_, b) => b, default: () => null }),
  findings: Annotation<Finding[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  artifacts: Annotation<ArtifactRef[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  reviews: Annotation<ReviewReport[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  status: Annotation<"planning" | "running" | "reviewing" | "done" | "failed">(),
});

const graph = new StateGraph(PlanState)
  .addNode("planner", plannerNode)
  .addNode("supervisor", supervisorNode)
  .addNode("research", researchNode)
  .addNode("coding", codingNode)
  .addNode("browser", browserNode)
  .addNode("data", dataNode)
  .addNode("review", reviewNode)
  .addEdge("__start__", "planner")
  .addEdge("planner", "supervisor")
  .addConditionalEdges("supervisor", route, ["research", "coding", "browser", "data", "review", "__end__"])
  .addEdge("review", "supervisor");
```

> **API 版本说明**：LangGraph v1 使用 `Annotation`/`StateSchema` 定义状态，`interrupt()` 暂停，`new Command({ resume })` 恢复；checkpointer 通过 `compile({ checkpointer })` 注入。具体导入名以安装版本为准（`@langchain/langgraph@1.7.x`）。禁止使用 v0 的已废弃写法。

### 5.2 Checkpointer：只做编排内部持久化

```ts
// packages/adapters/src/orchestration/langgraph/checkpointer.ts
export interface OrchestrationCheckpointer {
  /** thread_id 固定为 orchestration:<runId>，一个 Run 只有一个编排线程 */
  load(threadId: string, checkpointId?: string): Promise<SerializedCheckpoint | null>;
  save(threadId: string, checkpoint: SerializedCheckpoint): Promise<void>;
}
```

- **存储**：新增 `OrchestrationCheckpoint` 表（见 5.5），与 Run 同库同事务边界之外（LangGraph 自己写）。
- **命名**：`thread_id = "orchestration:" + runId`；checkpoint 元数据带 `runId/planVersion`。
- **对客户端不可见**：API 不返回 LangGraph checkpoint；用户只看到 Run 状态与 `AgentEvent`。
- **清理**：Run 终态后保留 N 天（默认 7 天），供审计/重放；由维护任务清理。
- **一致性**：每个节点开始/结束都写 `AgentEvent`；若 LangGraph checkpoint 与 Run 状态不一致，**以 Run 为准**，编排器从最近一致事件重建。

### 5.3 Interrupt / Resume 映射

| LangGraph | Ella |
| --- | --- |
| `interrupt({ kind: "plan_approval", plan })` | Run → `waiting_input`，写 `approval.requested` 事件（`block=plan`） |
| `interrupt({ kind: "tool_approval", effectId })` | 复用现有工具审批卡；Run → `waiting_input` |
| `interrupt({ kind: "takeover" })` | Run → `waiting_takeover` |
| `new Command({ resume: answer })` | `runs.resume(runId, { checkpointId, answer })` → 唤醒 Run |
| 恢复后节点重跑 | 节点必须幂等：用 `effectOccurrences` + `ExternalEffect` 去重 |

**关键约束**：`interrupt()` 之前的所有副作用必须已经落 `ExternalEffect`，否则恢复会重复执行。

### 5.4 节点执行：通过子 Run

```ts
// packages/core/src/orchestration/orchestrator.ts
export interface AgentNodeInput {
  parentRunId: string;
  nodeId: string;
  profile: AgentProfile;
  task: AgentTask;
  blackboard: BlackboardSnapshot;
}

export interface AgentNodeResult {
  nodeId: string;
  status: "ok" | "failed" | "needs_input";
  summary: string;
  findings?: Finding[];
  artifacts?: ArtifactRef[];
  usage?: UsageSummary;
  error?: { class: FailureClass; message: string; retryable: boolean };
}

export interface Orchestrator {
  start(input: OrchestrationInput): Promise<{ runId: string; planVersion: number }>;
  resume(runId: string, answer: ApprovalAnswer): Promise<void>;
  cancel(runId: string, reason: string): Promise<void>;
  snapshot(runId: string): Promise<AgentRunSnapshot>;
}
```

节点实现（LangGraph node）不直接调模型，而是：

1. 创建子 Run：`runs.create({ parentRunId, trigger: "orchestration.node", profile, task })`。
2. 等待子 Run 终态（通过事件流，不轮询）。
3. 把 `AgentNodeResult` 写回 LangGraph state 与黑板。
4. 发出 `agent.spawned` / `agent.finished` 事件。

### 5.5 数据模型（PROPOSED，纯新增）

```prisma
model OrchestrationCheckpoint {
  id         String   @id @default(cuid())
  runId      String
  threadId   String   // orchestration:<runId>
  checkpointId String
  parentId   String?
  step       Int
  state      Json
  metadata   Json?
  createdAt  DateTime @default(now())
  @@unique([threadId, checkpointId])
  @@index([runId, createdAt])
  @@map("orchestration_checkpoints")
}

model AgentTask {
  id          String   @id @default(cuid())
  spaceId     String
  parentRunId String
  nodeId      String
  role        String
  title       String
  instructions String
  status      String   @default("pending") // pending/running/done/failed/skipped
  result      Json?
  assignedRunId String?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([parentRunId, nodeId])
  @@index([spaceId, status])
  @@map("agent_tasks")
}

model AgentBlackboardEntry {
  id        String   @id @default(cuid())
  spaceId   String
  runId     String
  key       String
  value     Json
  version   Int      @default(1)
  writtenBy String   // nodeId / agent role
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@unique([runId, key])
  @@index([spaceId, runId])
  @@map("agent_blackboard_entries")
}
```

> `Run` 增加可空 `parentRunId`、`orchestrationRole`、`planVersion`（加列安全，兼容旧版本）。

---

## 6. 任务分配与并行

### 6.1 分配策略

1. **Planner** 输出 `PlanGraph`：节点带 `role`、`dependsOn`、`acceptance`、`budget`。
2. **Supervisor** 依据能力、负载、预算选择 Worker（`AgentProfile` 白名单）。
3. **路由**：LangGraph 条件边 + `Send` 并行 fan-out。
4. **上限**：每 Run 并行节点数、每 Space 并发子 Run 数由策略控制（默认 4/16）。

### 6.2 结果聚合

- **Reducer**：LangGraph state reducer 合并 findings/artifacts/reviews。
- **Blackboard**：大结果写 `AgentBlackboardEntry` 或 `Artifact`，消息只传引用。
- **冲突**：同一 key 多写时按 `version` + `writtenBy` 记录；Supervisor 决策保留哪个。
- **验收**：Review 节点按 `acceptance` 判定；不通过则路由回 Worker（最多 N 轮）。

---

## 7. 失败恢复

```mermaid
flowchart LR
  N["节点失败"] --> C{"错误分类"}
  C -->|"transient/rate_limit"| R["退避重试（节点级）"]
  C -->|"tool_contract"| F["换工具/降级"]
  C -->|"permission"| A["转人工审批"]
  C -->|"sandbox"| S["重建电脑后重试"]
  C -->|"fatal"| D["标记节点失败"]
  R --> OK{"成功?"}
  OK -->|"是"| J["继续 DAG"]
  OK -->|"否"| D
  D --> P{"可补偿?"}
  P -->|"是"| COMP["补偿/回滚副作用"]
  P -->|"否"| FAIL["Run 失败，保留证据"]
  F --> J
  A --> J
  S --> R
```

- **进程崩溃**：Run 恢复 → 编排器从最近 checkpoint 恢复；未完成节点重新创建子 Run（fence 保证旧子 Run 不写）。
- **部分成功**：已完成的节点结果保留在 state；只重跑失败/未开始节点。
- **不可恢复**：Run `failed`，`AgentEvent.run.error` 带节点、错误类、证据链接。
- **超时**：节点级 `maxWallMs`，超时按 `transient` 处理一次，再失败则标记。

---

## 8. Agent 间通信与状态共享

### 8.1 通信方式

| 方式 | 用途 | 约束 |
| --- | --- | --- |
| LangGraph state | 编排决策所需的小数据（计划、摘要、引用） | 不放大文本/二进制 |
| Blackboard | 跨节点共享结构化结果（研究结论、数据集、评审意见） | 带版本、作者、TTL |
| Artifact | 文件、diff、截图、报告 | 对象存储 + 引用 |
| 子 Run 结果 | `AgentNodeResult`（summary/findings/artifacts） | 结构化、可校验 |
| `bot_message` | 现有 Bot 到 Bot 消息（兼容路径） | 不作为编排契约；仅用于通知/追问 |
| `AgentEvent` | 对外可见的进度 | 只读投影，不承载状态 |

### 8.2 通信规则

1. **结果优先结构化**：节点之间不传「整段对话」，传 `AgentNodeResult` 或 `ArtifactRef`。
2. **写入需署名**：黑板条目带 `writtenBy`、`version`；冲突不覆盖，交 Supervisor 决策。
3. **大对象外置**：超过阈值（默认 8KB）写 Artifact，state 只留引用。
4. **只读共享**：Review 节点只读其他节点产物，不直接修改；修改通过新版本。
5. **不跨租户**：所有通信都在同一 `spaceId` 与 `runId` 下；子 Run 不得读取父 Run 未授权资源。

---

## 9. 人工审批

| 审批点 | 触发 | UI |
| --- | --- | --- |
| 计划审批 | Planner 完成且 `requirePlanApproval=true` | 计划图 + 节点预算 + 批准/修改 |
| 工具审批 | 现有门禁判定需要 | 审批卡（复用） |
| 节点产物审批 | Coding 产生 patch / Browser 提交表单 | Diff/表单预览 |
| 最终发布 | Supervisor 准备交付 | 汇总卡 |

- 审批通过 `interrupt()` 暂停，Run 进入 `waiting_input`；回答用 `Command({ resume })`。
- 审批记录写 `ActionApprovalRule`/`ExternalEffect`，保证「批准即执行一次」。
- 无人值守时使用 `approval-expiry` 语义（超时拒绝）。

---

## 10. 实际任务示例（业务流程时序图）

**目标**：「调研 3 家竞品，输出对比报告，并生成一份可运行的示例代码。」

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as 编排 Run
  participant P as Planner
  participant S as Supervisor
  participant RA as Research A/B/C
  participant D as Data
  participant C as Coding
  participant V as Review

  U->>R: 创建任务
  R->>P: 生成计划
  P-->>R: PlanGraph（3 研究 + 数据 + 编码 + 评审）
  R->>S: 计划就绪
  S->>U: interrupt(plan_approval)
  U-->>S: 批准
  par 并行研究
    S->>RA: 子 Run：竞品 A
    S->>RA: 子 Run：竞品 B
    S->>RA: 子 Run：竞品 C
  end
  RA-->>S: ResearchBrief + 来源
  S->>D: 汇总对比表
  D-->>S: Dataset + Chart
  S->>C: 生成示例代码并测试
  C-->>S: Patch + 测试报告
  S->>V: 评审引用/代码/结论
  V-->>S: pass（含证据）
  S->>R: 最终答复 + 产物
  R-->>U: 完成
```

**事件序列（节选）**

```text
run.status(PENDING)
plan.updated(v1)
approval.requested(plan)
run.status(WAITING_APPROVAL)
approval.resolved(approve)
agent.spawned(research-a) ×3
tool.finished(web.search) ...
agent.finished(research-a) ...
step.started(data)
artifact.created(comparison.csv)
step.started(coding)
artifact.created(example.patch)
step.started(review)
run.completed
```

---

## 11. API 设计（PROPOSED）

```ts
// contracts/src/rpc.ts（新增命名空间）
orchestration: {
  start: oc.input(z.object({
    spaceId: z.string(),
    botId: z.string().optional(),
    goal: z.string(),
    constraints: z.array(z.string()).default([]),
    requirePlanApproval: z.boolean().default(true),
    maxParallel: z.number().int().min(1).max(8).default(4),
  })).output(z.object({ runId: z.string(), planVersion: z.number() })),

  snapshot: oc.input(z.object({ runId: z.string() }))
    .output(AgentRunSnapshotSchema),

  approve: oc.input(z.object({
    runId: z.string(),
    checkpointId: z.string(),
    decision: z.enum(["approve", "revise", "reject"]),
    note: z.string().optional(),
  })).output(z.object({ ok: z.boolean() })),

  pause: oc.input(z.object({ runId: z.string() })).output(z.object({ ok: z.boolean() })),
  resume: oc.input(z.object({ runId: z.string() })).output(z.object({ ok: z.boolean() })),
  cancel: oc.input(z.object({ runId: z.string(), reason: z.string() })).output(z.object({ ok: z.boolean() })),
}
```

**错误处理**

- `OrchestrationPlanInvalid`（计划不符合 schema）→ 400，要求重新规划。
- `OrchestrationBudgetExceeded` → 409，保留部分结果。
- `OrchestrationCheckpointMissing` → 409，Run 回到 `queued` 重新规划。
- 节点失败统一映射为 `AgentNodeResult.error`，不直接抛到 API。

**权限**

- 启动：需要 Space 成员且 Bot 可用；`maxParallel` 受 Space 配额限制。
- 审批：只有 Run 所属用户或 Space 管理员可批准。
- 取消：Run 所有者/管理员。
- 子 Run 继承父 Run 的授权快照；权限变化时恢复前重新校验。

---

## 12. 测试方案

| 层级 | 用例 |
| --- | --- |
| 图单元 | 路由条件、fan-out/fan-in、reducer、循环上限 |
| 编排集成 | 计划审批 → 3 并行 → 汇总 → 评审（模型模拟器） |
| 恢复 | 节点执行中杀进程；checkpoint 恢复；子 Run fence 冲突 |
| 幂等 | 同一 `effectId` 在恢复后只执行一次 |
| 失败 | 节点超时、工具 4xx/5xx、沙箱不可用、审批过期 |
| 性能 | 8 并行的延迟/成本；100 节点 DAG 的调度开销 |
| 兼容 | 关闭编排开关时行为与当前完全一致 |

**验收指标（建议）**

- 编排恢复成功率 ≥ 99%（注入故障）。
- 并行节点加速比 ≥ 2.5（4 并行、独立任务）。
- 计划审批到首个节点启动 P95 < 2s。
- 编排额外 token 开销 < 8%（相对单 Agent 直接执行）。

---

## 13. 部署与迁移

- 新增依赖：`@langchain/langgraph`、`@langchain/core`，以及官方 Postgres checkpointer 包（安装时锁定版本）。
- 新增表：`orchestration_checkpoints`、`agent_tasks`、`agent_blackboard_entries`；`Run` 加 `parentRunId/orchestrationRole/planVersion`（可空）。
- 开关：`ORCHESTRATION_ENABLED` + Space/Bot 级开关；默认关闭。
- 回滚：关闭开关；旧代码忽略新表与新列；已启动的编排 Run 由维护任务标记失败并保留证据。
- 部署复杂度：+1 依赖、+3 表、无新增基础设施（复用 Postgres）；不需要额外服务。
- 替代方案：Temporal（重）、自研 DAG（成本高、生态弱）；LangGraph 在「图 + checkpoint + interrupt」上最贴合现有模型。

---

## 14. 与现有能力的映射

| 现有能力 | 编排中的复用方式 |
| --- | --- |
| Subagent | 保留为轻量路径；编排节点使用显式 `AgentTask` 与结果契约 |
| Bot 配置 | 作为 `AgentProfile` 模板来源 |
| 工具门禁/审批 | 子 Run 原样复用 |
| 电脑/浏览器 | 按 `AgentProfile.computer` 授权；同一 Run 独占 |
| Realtime | 编排事件经 Run 事件流输出 |
| 计费 | 子 Run 的 UsageRecord 汇总到父 Run 的成本视图 |
| Evals | 新增编排 eval（见 12） |

---

## 15. 结论

**DEPRECATED（建议逐步淘汰）**：以「无契约 Subagent + 消息传状态」作为主要编排方式应淘汰，逐步由 `AgentTask` + Blackboard + `AgentNodeResult` 取代；`bot_message` 仅保留为通知/兼容路径。

- **LangGraph 是编排层，不是执行层**：它决定「谁在什么时候做什么」，不拥有 Run、工具、电脑、审批。
- **Run 是唯一状态源**：LangGraph checkpoint 是内部快照，不对外暴露。
- **先契约后实现**：先落 `AgentEvent`、`AgentTask`、`Orchestrator` 接口，再接入 LangGraph；没有 LangGraph 时用 `LocalOrchestrator` 保证可用性。
- **可回滚**：开关关闭即回到当前单 Agent 架构。

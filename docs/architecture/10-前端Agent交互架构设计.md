# 10 · 前端 Agent 交互架构设计

> 目标：在三端现有实现之上，建立统一的 **Agent UI Runtime**：一个事件归约器、一个视图模型、一套组件契约，支撑多 Agent、执行时间线、审批、电脑画面、Diff、产物、暂停/恢复与多端同步。
> 原则：复用 React 19、TanStack Query、oRPC、`@ella/chat-ui`、`@ella/ui-web`；不引入第二套状态库。

---

## 1. 现状审计

### 1.1 CURRENT

| 能力 | Web | Desktop | Mobile |
| --- | --- | --- | --- |
| 实时事件 | `threads.subscribe`（oRPC event iterator，HTTP） | 同 Web | `lib/thread/thread-live.ts` |
| 断线补齐 | `cursor/seq` | 同 Web | `thread-sync.ts` / `thread-snapshot.ts` |
| 流式文本 | 消息块增量渲染 | 同 Web | 同左 |
| 工具活动 | `message-tool-activity-disclosure.tsx` | 同 Web | 原生折叠 |
| 审批卡 | `message-approval-card.tsx`、`ask-card.tsx` | 同 Web | 原生 sheet/alert |
| 子 Agent | `message-subagent-card.tsx` | 同 Web | 原生卡 |
| 产物 | `message-artifact-card.tsx` | 同 Web | 原生预览 |
| 电脑画面 | `components/computers/*` + WebSocket | 原生窗口/内嵌 | 原生查看器 |
| 终端 | WebSocket（Supervisor） | 原生 | — |
| 通知 | `use-browser-notifications.ts` | 系统通知 | APNs/Expo |
| 跳动/保存 | `useSave`（`stale` 失效） | 同 Web | `useSave`（`target` 作用域） |

### 1.2 PARTIAL / MISSING

- **PARTIAL**：组件各自消费事件，缺少统一 `AgentViewModel`；多 Agent 时间线难以一致扩展。
- **MISSING**：统一 Execution Timeline（跨 Agent/工具/审批）。
- **MISSING**：计划审批、编排进度、节点级状态。
- **MISSING**：代码 Diff 视图（仅有文本/文件预览）。
- **MISSING**：任务暂停/恢复 UI（当前只有停止）。
- **PARTIAL**：多端状态同步依赖各自实现，缺少共享归约器（`@ella/chat-ui` 仅渲染层）。

---

## 2. 总体架构与模块职责

```mermaid
flowchart TB
  subgraph Transport
    HTTP["HTTP Event Stream<br/>threads.subscribe / runs.subscribe"]
    WS["WebSocket<br/>computer screen / terminal / voice"]
    REST["RPC 读取<br/>runs.snapshot / messages.list"]
  end

  subgraph Runtime["Agent UI Runtime (新增)"]
    NORM["Event Normalizer"]
    RED["AgentViewModel Reducer"]
    SEL["Selectors"]
    SYNC["Sync / Cursor / Gap"]
  end

  subgraph State
    Q["TanStack Query Cache<br/>server state"]
    VM["AgentViewModel<br/>run/agents/timeline"]
    LOCAL["Local UI State<br/>expand/scroll/draft"]
  end

  subgraph UI
    THREAD["ThreadView"]
    TL["ExecutionTimeline"]
    APPROVAL["ApprovalPanel"]
    TOOL["ToolActivity"]
    AGENTS["AgentTree"]
    ART["Artifacts / Diff"]
    COMP["ComputerView"]
  end

  HTTP --> NORM --> RED --> VM
  WS --> NORM
  REST --> Q
  RED --> SEL --> THREAD & TL & APPROVAL & TOOL & AGENTS & ART & COMP
  Q --> THREAD
```

### 2.1 事件渲染时序图

```mermaid
sequenceDiagram
  participant U as 用户
  participant UI as AgentRunView
  participant T as AgentTransport
  participant API as apps/api
  participant DB as Postgres

  U->>UI: 打开 Run
  UI->>T: snapshot(runId)
  T->>API: runs.snapshot
  API->>DB: 读取 Run/最新事件
  API-->>T: AgentRunSnapshot
  UI->>T: subscribe(runId, lastSeq)
  T->>API: runs.subscribe (HTTP 流)
  loop 事件到达
    API-->>T: AgentEvent(seq)
    T-->>UI: dispatch(event)
    UI->>UI: reducer 合并 -> 渲染 Timeline
  end
  U->>UI: 批准/暂停
  UI->>API: runs.approve / runs.pause
  API-->>T: 新事件（状态变化）
```

### 2.2 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| AgentTransport | 订阅事件、快照、重连补齐 | 业务判断 |
| Event Normalizer | 校验/排序/去重 | 渲染 |
| Reducer | 归约为 `AgentViewModel` | 网络请求 |
| Selectors | 派生时间线/树/统计 | 修改状态 |
| Timeline/Approval/Artifact | 渲染与交互 | 决定权限 |
| ComputerView | 屏幕/终端媒体通道 | 数据事件 |

---

## 3. 传输层

### 3.1 数据：SSE / HTTP 事件流（保持）

> 现状说明：Ella 使用 oRPC `eventIterator` 在 HTTP 上传输事件流（语义等同 SSE：单向、文本、可断线重连），而不是浏览器原生 `EventSource`。本设计沿用该通道承载数据事件；不额外引入 SSE 客户端库。

- `threads.subscribe({ threadId, cursor })`：返回 `ProductEvent` 流。
- `runs.subscribe({ runId, cursor })`（PROPOSED）：按 Run 聚合事件，供多 Agent 页面。
- 事件带 `seq`；客户端保存最后 `seq`，重连时带上；服务端补发。
- **不用轮询**；断线重连 + 窗口聚焦重读（符合 `AGENTS.md`）。

### 3.2 实时媒体：WebSocket（保持）

- 电脑画面、终端、实时语音使用 WebSocket/WebRTC；不混入数据事件流。
- 连接票据短期有效，绑定控制租约。
- 断线：显示重连状态；超过阈值提示接管。

---

## 4. 统一视图模型（数据模型）

```ts
// packages/chat-ui/src/agent/types.ts
export type AgentRunState =
  | "PENDING" | "PLANNING" | "RUNNING" | "WAITING_TOOL"
  | "WAITING_APPROVAL" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface AgentViewModel {
  runId: string;
  state: AgentRunState;
  phase?: "planning" | "model" | "tool" | "finalize";
  plan?: PlanView;
  agents: Record<string, AgentNodeView>;   // nodeId -> 子 Agent
  timeline: TimelineItem[];                // 有序
  artifacts: Record<string, ArtifactView>;
  approvals: Record<string, ApprovalView>;
  computer?: ComputerViewState;
  usage?: { tokens: number; costMicros: number };
  lastSeq: number;
  error?: { class: string; message: string };
}

export interface AgentNodeView {
  nodeId: string;
  role: string;
  title: string;
  state: "pending" | "running" | "waiting" | "done" | "failed";
  summary?: string;
  startedAt?: string;
  finishedAt?: string;
  childRunId?: string;
  toolCalls: number;
}

export type TimelineItem =
  | { kind: "status"; id: string; at: string; state: AgentRunState }
  | { kind: "message"; id: string; at: string; role: "bot" | "user"; text: string }
  | { kind: "tool"; id: string; at: string; name: string; status: "started" | "ok" | "error" | "denied"; summary?: string }
  | { kind: "approval"; id: string; at: string; title: string; status: "pending" | "approved" | "denied" | "expired" }
  | { kind: "agent"; id: string; at: string; nodeId: string; status: string; title: string }
  | { kind: "artifact"; id: string; at: string; artifactId: string; name: string; mime: string }
  | { kind: "error"; id: string; at: string; message: string };
```

### 4.1 归约器

```ts
// packages/chat-ui/src/agent/reducer.ts
export type AgentAction =
  | { type: "snapshot"; snapshot: AgentRunSnapshot }
  | { type: "event"; event: AgentEvent }
  | { type: "reset" };

export function agentReducer(state: AgentViewModel, action: AgentAction): AgentViewModel;
```

- **幂等**：按 `event.id` 去重；`seq <= lastSeq` 忽略（补发场景除外）。
- **乱序**：以 `seq` 排序；缺失则触发补拉。
- **未知事件**：保留为 `timeline: unknown`（不崩溃），记录诊断。
- **快照优先**：收到 `runs.snapshot` 后替换状态，再用 `seq > snapshot.lastSeq` 的事件追赶。

### 4.2 接口：Hooks 与 Transport

```ts
// packages/chat-ui/src/agent/use-agent-run.ts
export function useAgentRun(options: {
  runId: string;
  transport: AgentTransport;
  initialCursor?: number;
}): {
  model: AgentViewModel;
  status: "connecting" | "live" | "reconnecting" | "closed";
  pause(): Promise<void>;
  resume(): Promise<void>;
  cancel(reason: string): Promise<void>;
  approve(approvalId: string, decision: "approve" | "deny", note?: string): Promise<void>;
};

export interface AgentTransport {
  subscribe(runId: string, cursor: number): AsyncIterable<AgentEvent>;
  snapshot(runId: string): Promise<AgentRunSnapshot>;
}
```

---

## 5. 组件架构

```mermaid
flowchart TB
  SPACE["Space/Thread Page"] --> RUNVIEW["AgentRunView"]
  RUNVIEW --> HEADER["RunHeader (state/pause/cancel)"]
  RUNVIEW --> PLAN["PlanPanel (审批/进度)"]
  RUNVIEW --> TL["ExecutionTimeline (virtualized)"]
  TL --> MSG["MessageItem"]
  TL --> TOOL["ToolActivityItem"]
  TL --> APPR["ApprovalItem"]
  TL --> AGENT["AgentNodeItem"]
  TL --> ART["ArtifactItem"]
  RUNVIEW --> SIDE["Inspector (可选)"]
  SIDE --> DIFF["CodeDiffViewer"]
  SIDE --> COMP["ComputerView"]
```

**复用**

- `@ella/chat-ui`：Markdown、Mermaid、表格、代码、hooks（`useTimeout`/`useNow`）。
- `@ella/ui-web`：`SectionHeading`、`OptionSelect`、`FieldGroup`、按钮尺寸。
- 现有 `message-*` 组件：作为 `TimelineItem` 的渲染器逐步接入，不一次性重写。
- Mobile：Expo UI 原生列表/Sheet/Menu；共享 reducer，渲染层独立。

---

## 6. 关键交互

### 6.1 核心业务流程：流式渲染

- 文本块按 delta 合并（每帧批量），避免每个 token 触发 React 更新。
- 大消息虚拟化；仅渲染可视区。
- Markdown 增量解析；代码高亮延迟到块结束。

### 6.2 Tool Calling 可视化

- 默认折叠：工具名 + 状态 + 一行摘要。
- 展开：参数（脱敏）、结果、耗时、错误、产物链接。
- 审批工具：内嵌审批卡，批准/拒绝后更新状态。
- 失败：显示错误类与重试入口（若可重试）。

### 6.3 Execution Timeline

- 单一有序列表，跨消息/工具/审批/子 Agent/产物。
- 分组：按 Agent 节点可折叠；Supervisor 视图显示全局。
- 过滤：只看工具/只看失败/只看产物。
- 时间与耗时来自事件 `at`，不在前端计时。

### 6.4 多 Agent 执行

- `AgentTree`：Supervisor → 节点 → 子 Run；显示状态、预算、耗时。
- 点击节点：切换到该子 Run 的时间线/产物。
- 并行：同一层并列；不伪造顺序。
- 失败：高亮节点，显示错误与补偿结果。

### 6.5 人工审批

- 审批项出现在 Timeline 与顶部「待处理」。
- 展示：动作、目标、影响（effect）、请求者、过期时间。
- 批量审批仅限低风险且同类；高危逐项。
- 结果实时反映到所有端（事件驱动）。

### 6.6 Computer 实时画面（电脑画面）

- 独立 `ComputerView`，WebSocket/WebRTC；不阻塞时间线。
- 控制状态：只读/可操作/已接管；显示持有者。
- 失败：重连、切换只读、提示接管。

### 6.7 代码 Diff

- 统一 Diff 组件（unified/split），支持语法高亮、折叠、评论（Phase 6+）。
- 数据来自 `Artifact`（patch 文件）或工具结果；大 diff 虚拟化。
- 审批：逐文件/整体批准。

### 6.8 产物管理

- 产物卡：名称、类型、大小、来源节点、下载/预览。
- 支持 Markdown、图片、PDF、CSV、HTML（沙箱 iframe）、代码。
- 版本：同一产物多次生成时列出历史。

### 6.9 暂停与恢复

- 顶部按钮：暂停（`runs.pause`）、恢复（`runs.resume`）、停止（`runs.cancel`）。
- 暂停后显示「已暂停」与已消耗预算；恢复从检查点继续。
- 多端：任一端操作，其他端通过事件同步。

### 6.10 多端同步

| 数据 | 机制 |
| --- | --- |
| 线程/运行状态 | 事件流 + cursor |
| 审批 | 事件 + 服务端权威 |
| 电脑画面 | WebSocket（每端独立） |
| 草稿 | 本地 + 可选同步 |
| 已读 | `ThreadRead` |

---

## 7. Agent 状态管理与状态模型

| 状态 | 归属 | 生命周期 |
| --- | --- | --- |
| 服务器数据（消息、Run、产物） | TanStack Query | 请求/失效 |
| Agent 视图模型 | `AgentViewModel`（reducer） | 进入页面 → 离开 |
| 本地 UI（展开、滚动、草稿） | 组件 state / 小型 store | 会话 |
| 实时连接 | Transport | 页面 |

**规则**

- 不在组件里 `setInterval` 轮询；用 `useTimeout`/`useNow`（`@ella/chat-ui/hooks`）。
- 保存用 `useSave`，声明 `stale`；不手写 pending/error state。
- 不复制服务器状态到本地可变对象；通过 reducer 派生。

---

## 8. API 设计（PROPOSED）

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

**错误**

- `RunNotFound`、`RunNotPausable`、`ApprovalExpired`、`StreamCursorInvalid`。
- 流错误：客户端指数退避重连；超过阈值显示「连接中断」并提供手动刷新。

---

## 9. 权限设计

- 只渲染当前用户有权查看的 Run/产物；服务端再次校验。
- 审批按钮仅对有权限者显示；服务端权威。
- 电脑控制按租约；UI 只反映状态。
- 企业可禁用下载/复制敏感产物。

---

## 10. 测试方案

| 类型 | 用例 |
| --- | --- |
| Reducer | 快照、乱序、重复、缺失、未知事件 |
| 传输 | 断线重连、cursor 补齐、gap 检测 |
| 组件 | 工具折叠、审批、时间线过滤、虚拟化 |
| 多 Agent | 并行节点、失败节点、切换子 Run |
| 电脑 | 只读/控制/接管状态 |
| E2E | Web：创建编排任务→审批→完成；Mobile：原生审批/查看 |
| 兼容 | 旧事件类型不崩溃；旧客户端忽略新事件 |

---

## 11. 性能

- 事件批处理（每帧合并 delta）。
- 虚拟列表 + memo；仅订阅所需 selector。
- 大产物懒加载；图片缩略图。
- 启动预算：新增 UI Runtime 动态 `import()`，避免首屏膨胀（`bundle-size` 检查）。
- 目标：10k 事件时间线滚动 60fps；首屏交互 < 2s。

---

## 12. 部署与迁移

- 新增 `packages/chat-ui/src/agent/*`（reducer/hooks/types），Web/Mobile 共享。
- 旧组件保留；按 `TimelineItem` 逐步替换渲染器。
- 新增 `runs.subscribe/snapshot/pause/resume`；旧 `threads.subscribe` 不变。
- 回滚：特性开关切回旧渲染路径。

---

## 13. 结论

**DEPRECATED（建议逐步淘汰）**：组件直接消费原始事件、轮询刷新、各端各自维护 Run 状态的做法；统一由 `AgentViewModel` 归约与事件驱动取代。

1. **一个归约器**：所有端共享 `AgentViewModel`，避免三套状态逻辑。
2. **两条通道**：数据走 HTTP 事件流，媒体走 WebSocket；不混用。
3. **渐进替换**：现有消息/工具/审批组件作为 Timeline 渲染器接入。
4. **可解释**：每个状态都来自 `AgentEvent`，前端不做业务推断。

# Phase 0 代码审计与边界确认

## 1. 审计范围与证据规则

- 审计日期：2026-11-27。
- 仓库原点：`main`，`d3a180a7cd1898e25161d05e5b1162b20bc93a3a`。
- 需求来源：`Ella-下一阶段功能升级与技术实施建议.md`，特别是 §7、§8、§9、§12、§13、§14。
- 本报告覆盖 `packages/adapters/src/runs`、`packages/core/src/workflows`、Memory、模型供应商适配、MCP/Plugin/Skill、API 服务组装、Web、桌面和移动端运行交互。
- Phase 0 审计本身没有修改生产代码；审计完成后的 B0 仅修复可验证基线，未开始 Phase 1 功能。

证据分为四层，结论中不混用：

1. **当前工作树源码**：直接读取的文件和符号。工作树有大量既存未提交改动，因此“读到”不等于“HEAD 已包含”。
2. **本次实际验证**：本会话运行的测试、类型检查和仓库规则检查。
3. **历史设计文档**：`docs/architecture/03`、`04`、`05`、`06`、`08`、`13`、`14`、`15`、`16` 只作为设计背景，不作为当前实现证据。
4. **未验证项**：真实 PostgreSQL、真实模型供应商、真实 Computer/Sandbox、iOS/Android 设备和桌面 E2E；没有这些证据就不宣称对应行为通过。

路径校正：需求文档写的 `packages/adapters/src/memory` 在当前仓库实际是 `packages/memory/src`；MCP 实际在 `packages/adapters/src/mcp`；Plugin 导入实际在 `packages/adapters/src/integrations/plugin-connectors.ts`。实施计划必须按真实路径落地。

## 2. 执行摘要

Ella 已经拥有可复用的 Agent Run 底座，不需要新建第二套 Run Runtime：

- Run 有持久状态机、租约与 fence、心跳、取消、重试调度、恢复、幂等、加密 Turn 检查点和事务化终结。
- Subagent 已经创建独立 `Thread / Task / Run`，有父 Run 关联、附件复制、并发限制、取消传播和一次性结果回传。
- Tool Runtime 已是统一入口，新能力必须经它执行、鉴权、审批和审计。
- Workflow 目前只有纯图算法，没有产品消费方、完整校验器、定义版本、节点执行持久化、RPC、执行器或 UI。
- 现有 Thread Event 已提供持久序号、游标回放和实时信号。Run Event 应做版本化投影，不应再建第二套事件存储或双写。
- 初次审计时，全量类型检查被 contracts 根级导入失配阻断，仓库规则检查有 5 项既存失败。随后 B0 已修复这些阻断；当前全量 Type Check 与 `pnpm checks` 已通过，但全量 Lint 和 Test 门禁仍需按 §6.5 的真实结果判断。

最高优先级缺口依次是：Run 事件/状态投影与可靠通知、Run 级查询和控制契约、Subagent 结构化结果与运行中预算、Workflow 定义和节点执行持久化、任务看板与 Run 详情。

## 3. 已实现 / 部分实现 / 未实现矩阵

| 领域      | 能力                                                 | 状态     | 当前证据                                                                                                                                                                          | 处置                                                                                                          |
| --------- | ---------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Run       | 持久状态与合法迁移                                   | 已实现   | `packages/core/src/runs/run-state.ts:51`                                                                                                                                          | 复用                                                                                                          |
| Run       | 租约、fence、心跳、领取                              | 已实现   | `packages/adapters/src/runs/lifecycle/run-lifecycle.ts`                                                                                                                           | 复用                                                                                                          |
| Run       | 取消与 Computer 工作拆除                             | 已实现   | `apps/api/src/threads/thread-stop.ts`                                                                                                                                             | 增强为 Run 级幂等控制                                                                                         |
| Run       | 事务化终结、Attempt/Task 更新、检查点清理            | 已实现   | `packages/db/src/threads/events.ts`                                                                                                                                               | 复用                                                                                                          |
| Run       | Turn 检查点与加密                                    | 已实现   | `packages/db/src/runs/run-turn-checkpoint.ts`                                                                                                                                     | 复用，不放入 Workflow 图状态                                                                                  |
| Run       | 失败分类与用户可恢复建议                             | 已实现   | `packages/core/src/runs/run-error.ts`                                                                                                                                             | 增强为版本化失败事件                                                                                          |
| Run       | 重试调度与崩溃恢复                                   | 已实现   | `run-lifecycle.ts`、`runs/wakeups/run-wakeup.ts`、`docs/run-execution.md`                                                                                                         | 增强可观察性，不另建队列                                                                                      |
| Run       | 独立 Run Event 协议                                  | 部分实现 | P1-01 已加入可空版本/actor/trace、严格 v1 写入校验、安全 v0 映射；初始 planning 事件已接入                                                                                        | PostgreSQL/HTTP 3/3 与第六轮全量 Test 已通过；剩余控制事件由 P1-02 补齐                                       |
| Run       | 用户暂停/恢复                                        | 已实现   | P1-02 已实现 cooperative marker、generation、加密 checkpoint、租约续期、过期请求恢复、提交后 exactly-once callback 和 RPC；产品 lifetime deadline 已接线                          | PostgreSQL/HTTP 与真实 worker drain/takeover 测试通过；全量 Type Check、仓库规则和 Build 已通过               |
| Run       | 超时终态                                             | 已实现   | 严格 timeout failure、`timed_out` 投影、active attempt timer 和 durable createdAt-based expiry 已实现；continuation 延迟到 provider teardown 成功后与 cleanup completion 原子创建 | PostgreSQL 已验证拆除失败无 continuation、恢复成功后仅一个 queued continuation；真实 provider teardown 未验证 |
| Run       | Run 详情/事件/子 Run API                             | 已实现   | P1-01 已实现 `runs.get/events/children`；P1-02 已实现 Space 授权的 cancel/retry/pause/resume 和持久幂等                                                                           | PostgreSQL/HTTP 6/6、完整授权 33/33、控制事务 7/7 通过                                                        |
| Subagent  | 独立 Thread/Task/Run 与父关联                        | 已实现   | `packages/adapters/src/tasks/background-helpers.ts`                                                                                                                               | 复用                                                                                                          |
| Subagent  | 附件复制、卡片、结果回传、取消传播                   | 已实现   | `background-helpers.ts`、`thread-stop.ts`                                                                                                                                         | 复用                                                                                                          |
| Subagent  | 深度、子数、token、成本、生命周期准入                | 已实现   | `tasks/background-helper-budget.ts`                                                                                                                                               | 增强运行中执行                                                                                                |
| Subagent  | 每 Bot 并行上限                                      | 已实现   | `runtime/pi/tools/pi-runtime-subagent.ts:3`，默认 4                                                                                                                               | 保留并与父级预算区分                                                                                          |
| Subagent  | 显式可配置能力范围                                   | 部分实现 | `runs/tools/run-tool-selection.ts` 按 helper 触发屏蔽内置工具                                                                                                                     | 新增持久能力范围并与 Tool Runtime 求交                                                                        |
| Subagent  | 版本化结构化输入/输出                                | 未实现   | `Task` 只有 prompt；结果回传为最多 12,000 字符文本                                                                                                                                | 新增契约和持久字段                                                                                            |
| Subagent  | 运行中硬预算终止                                     | 部分实现 | 当前主要在启动准入检查；无法撤销已发出的供应商调用                                                                                                                                | 增加迭代前检查、生命周期 deadline 和用量回写                                                                  |
| Subagent  | 父查子、子控制 API                                   | 部分实现 | `runs.children` 已按持久父关系和 Space 授权；子 Run 控制仍待后续切片                                                                                                              | 通过 Run 详情授权暴露                                                                                         |
| Workflow  | 就绪计算、隐式 AND、条件分支、循环检测               | 部分实现 | `packages/core/src/workflows/workflow-graph.ts`                                                                                                                                   | 复用算法，补完整校验                                                                                          |
| Workflow  | 完整定义校验                                         | 未实现   | 未覆盖重复 ID、悬空边、条件边约束、入口/出口规则                                                                                                                                  | 新增纯校验器                                                                                                  |
| Workflow  | 版本化定义与发布                                     | 未实现   | Prisma 无 Workflow 模型                                                                                                                                                           | 新增                                                                                                          |
| Workflow  | 节点执行、重试、恢复、审批                           | 未实现   | 无节点表、执行器或 RPC                                                                                                                                                            | 新增，复用 Run/审批/事件                                                                                      |
| Workflow  | 实时节点态与 UI                                      | 未实现   | Web 无 Workflow 路由                                                                                                                                                              | 新增                                                                                                          |
| Memory    | Space/scope/bot 隔离、revision 并发、来源追踪        | 已实现   | `packages/memory/src/index.ts`                                                                                                                                                    | 复用                                                                                                          |
| Memory    | 六层、置信度、敏感度、过期、冲突治理                 | 部分实现 | 当前为 Markdown 文档和 revision                                                                                                                                                   | Phase 3 增强                                                                                                  |
| Memory    | 混合检索                                             | 未实现   | `index.ts:52` 为子串匹配且固定 `score: 1`                                                                                                                                         | Phase 3 新增                                                                                                  |
| Memory    | `scope: all` 完整导出                                | 部分实现 | `index.ts:143` 将 `all` 降为 `user`                                                                                                                                               | 记录缺陷，独立修复                                                                                            |
| Provider  | 能力感知 fallback、用户选定备份、错误分类            | 已实现   | `runtime/pi/pi-runtime-fallback.ts`                                                                                                                                               | 复用                                                                                                          |
| Provider  | 持久健康、熔断、路由策略、成功 fallback 事件         | 未实现   | 未发现对应注册表或产品事件                                                                                                                                                        | Phase 4 新增                                                                                                  |
| Skill     | `SKILL.md` 解析、CRUD、授权、路径限制、工具事件      | 已实现   | `contracts/src/skills/agent-skills.ts`、`adapters/src/tools/skill-tools.ts`                                                                                                       | 复用                                                                                                          |
| Skill     | Manifest、版本、依赖、权限、checksum、安装扫描、回滚 | 未实现   | 当前 Skill 契约无这些字段                                                                                                                                                         | Phase 2 新增                                                                                                  |
| Plugin    | 声明式导入、HTTPS/commit/digest/限量抓取/原子安装    | 已实现   | `integrations/plugin-connectors.ts`                                                                                                                                               | 复用                                                                                                          |
| Extension | 生命周期、hooks、interceptor、上下文/UI 贡献、回滚   | 未实现   | Plugin 明确拒绝可执行目录                                                                                                                                                         | Phase 3 新增，不得绕过 Tool Runtime                                                                           |
| MCP       | 远程网络边界、DNS 固定、配置与授权保护               | 已实现   | `adapters/src/mcp/remote-mcp.ts`、`mcp-transport.ts`                                                                                                                              | 复用                                                                                                          |
| MCP       | stdio 的 OS/容器文件系统与网络隔离                   | 部分实现 | 有命令 allowlist 和 npm `--ignore-scripts`，不是沙箱                                                                                                                              | 明确风险，后续增强                                                                                            |
| 前端      | Activity、Subagent 卡片、审批、Memory 设置           | 部分实现 | `apps/web/src/pages/space/ActivityList.tsx`、`components/messages/SubagentCard.tsx`                                                                                               | 复用组件和状态模式                                                                                            |
| 前端      | Agent 任务看板、Run 详情、Workflow 节点态            | 未实现   | `apps/web/src/App.tsx` 无对应路由                                                                                                                                                 | Phase 1 新增                                                                                                  |
| 桌面/移动 | 前台 cursor 恢复、桌面 renderer recovery、移动通知   | 已实现   | `thread-live.ts`、`renderer-recovery.ts`、通知模块                                                                                                                                | 复用                                                                                                          |
| 客户端    | 禁止数据轮询                                         | 部分实现 | Android 后台通知仍按 8s/30s 等间隔轮询                                                                                                                                            | 基线债务，不新增轮询                                                                                          |

## 4. Run、Subagent、Workflow 与 API/DB 现状

### 4.1 Run 生命周期

当前持久状态是：

```text
queued | leased | running | waiting_input | waiting_takeover |
completed | failed | cancelled
```

合法迁移集中在 `packages/core/src/runs/run-state.ts:51`。`leased -> running`、`running -> waiting_input/waiting_takeover`、失败后回 `queued` 等已有明确规则。Phase 1 不应先把这套表替换成文档中的目标状态，否则会同时改变 worker、聊天、审批、恢复和旧客户端语义。

`claimRun` 在事务中领取工作并设置五分钟租约；`renewRunLease` 续租。恢复扫描是安全网，主路径仍是事务提交后立即 `wakeRun`，再由进程直接执行。不得把恢复扫描改成客户端轮询或新的全局工作队列。

取消当前以 Thread 为目标：`cancelThreadRuns` 锁 Thread，取消会话 Run 及其 helper，清理 steering，写 `run.cancelled`，删除瞬时进度事件；提交后通知、结算 helper 卡片、拆除 Computer 工作并释放租约。父停止向 helper 传播已经存在。

### 4.2 事件与检查点

`Event` 的唯一序号是 `(threadId, seq)`；`Thread.nextEventSeq` 在同一事务中递增。因此 Event.seq 对某个 Run 是**单调子序列**，不要求连续。它可以承载文档要求的 per-Run monotonic sequence，但必须明确子序列语义。

`insertEventAlone` 一类写入会检查 Run 取消、租约和 fence；`finalizeRunOnce` 在同一事务中完成终态、Attempt/Task、最终消息、`run.completed/run.failed` 和检查点清理。生命周期事件是事务一致的；瞬时进度事件会在终结时删除。因此不能把“所有 Event 永不可变”写成绝对规则，应区分：

-  durable lifecycle/audit event：追加后不可修改；
- transient progress event：可删除，不能成为最终状态或恢复事实来源。

Turn 检查点的真实存储是 `ExternalEffect.result`，kind/status 为 `runtime_checkpoint`，idempotency key 是 `["runtime_checkpoint", runId]`，写入前锁 Run 并校验 owner/fence，支持加密。`Run.checkpoint` 当前用于 takeover marker 等语义，不能拿来存 Workflow 图。

`packages/db/src/threads/event-stream.ts` 已有 snapshot/replay/live 基础，但存在两项基线债务：

- `notifyRealtime` 静默吞掉 publish 失败；
- 订阅失败后静默降级，并用定时补读继续。

这与当前 AGENTS.md 的“短暂重试 publish、订阅失败结束流让客户端重连、无定时数据补读”不一致。新 Run 事件流不得复制该模式。

### 4.3 Subagent

`startBackgroundHelper` 在 Thread/Bot 锁内完成幂等检查、深度/子数/共享 token/成本/父生命周期检查、每 Bot 并行上限检查，然后创建卡片、独立 helper Thread、Task 和 child Run。child Run 使用：

```text
trigger = helper
sourceMessageId = 卡片消息
delegatedFromRunId = 父 Run
clientNonce = background-helper:<effectKey>
```

结果通过 `botOutcomeReturnedAt` 一次性认领，更新卡片，并把文本结果和附件带回父聊天。停止 helper 只结算卡片，不创建结果唤醒 Run。

当前限制是准入限制，不等于运行中硬停止。token/成本也无法撤销已经发出的供应商调用；设计必须诚实定义“下一次模型/工具调用前禁止继续”和“一次在途调用可能超限”的边界。

### 4.4 Workflow

`workflow-graph.ts` 提供节点类型、最新 revision、就绪计算、条件排除、失败/拒绝停止、循环入口和开放循环检测。它没有产品调用方，也没有完整定义校验。

还有一个执行语义问题：循环入口在多个候选时使用 `x/y` 排序。画布坐标因此会影响执行结果。Workflow 切片必须把布局与执行顺序分离，使用显式稳定顺序或确定性的节点 ID 规则。

### 4.5 数据库

已确认可复用：

- `Thread.nextEventSeq`、`Event`、`Task`、`Run`、`Attempt`；
- `Run.delegatedFromRunId/retryOfRunId/clientNonce/wakeAt/lease*`；
- `ExternalEffect` 的幂等外部副作用和加密 Turn 检查点；
- 现有审批消息块、审计和 Space/Bot 权限模型。

当前没有 WorkflowDefinition、WorkflowRun、WorkflowNodeExecution。Phase 0 没有新增表或字段。Phase 1 的新增仅限设计证明必要且通过审计的部分。

### 4.6 API

当前 Run RPC 只有：

```text
runs.list({ filter: "active" | "recent", status? })
```

停止走 Thread 路由。没有 Run get、events、children、cancel、retry、pause/resume 或 Workflow RPC。文档 §9 的路由是建议，不是现存 API。

## 5. 重复实现与耦合问题

| 级别 | 问题                                                        | 证据                                                                                              | 处理原则                                       |
| ---- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 高   | 再建 AgentEvent 存储会与 Thread Event 双写、双序号、双恢复  | 历史 `13-分阶段重构实施计划.md` 的 P1-01 曾建议双写；当前已有持久 Event 游标流                    | 明确废弃双写方案，Run Event 只做投影           |
| 高   | Run 组装职责集中，模型、sandbox、memory、工具和运行编排耦合 | `packages/adapters/src/runs/assembly/run-runtime.ts`、`apps/api/src/app/create-agent-services.ts` | 按真实边界拆分，不在 Phase 1 顺带重写全部组装  |
| 高   | Subagent 预算只在准入层，执行层没有统一硬停止点             | `background-helper-budget.ts` 与 executor/turn 分离                                               | 增加执行前预算检查和 deadline，复用现有取消    |
| 中   | Workflow 图算法把布局坐标当作排序语义                       | `workflow-graph.ts:74`、`:170`                                                                    | 布局与执行定义分离                             |
| 中   | 实时通知可靠性与线程事件读取耦合，且有静默降级              | `packages/db/src/threads/event-stream.ts:29`、`:50`                                               | 在 Run 事件可靠性切片修复，不复制到新模块      |
| 中   | Memory 的检索/导出语义与 Memory 2.0 目标不一致              | `packages/memory/src/index.ts:52`、`:139`                                                         | 复用存储与 revision，后续替换检索和治理层      |
| 低   | Web/移动端各自实现 cursor 恢复                              | `thread-subscription.ts`、`apps/mobile/lib/thread/thread-live.ts`                                 | 属于平台适配，不强行合并；共享纯契约和测试向量 |
| 低   | 文档路径和模块命名已经漂移                                  | 需求中的 adapters/memory、供应商统称与实际目录不一致                                              | 新文档以真实路径和 provider descriptor 为准    |

没有发现第二个 Pi Agent Runtime 被用于普通 Run。页面 revision 的专用 Pi runtime 属于独立产品能力，不应仅因同名就判为重复并删除。

## 6. 测试与质量门禁基线

### 6.1 本次实际运行的定向测试

Run/Workflow/前端/恢复：

```text
7 个测试文件，107 个测试通过
```

Memory/Provider/Skill/Plugin/MCP/Tool：

```text
9 个测试文件，680 个测试通过
```

合计 16 个文件、787 个测试通过。它们证明相关纯逻辑和组件基线，不等于 PostgreSQL 集成、真实供应商或设备行为通过。

### 6.2 仓库规则检查

执行 `node --test scripts/checks/*.test.mjs`：

```text
168 tests，163 pass，5 fail
```

失败项：

1. `core-topic-folders`：`packages/core/src` 根目录存在 4 个游离文件。
2. `max-file-lines`：`packages/contracts/src/domain.ts` 1,726 行，`packages/contracts/src/rpc.ts` 1,815 行。
3. `no-hand-rolled-save-state`：`AdminAccessPage.tsx`、`PluginSubmissionsPanel.tsx`、`AdminOverviewPage.tsx`。
4. `no-rpc-error-in-catch`：`apps/api/src/deployment-plugins.ts`。
5. `no-vendor-names-outside-adapters`：`create-agent-services.ts`、`mount-http.ts`。

这些是当前工作树基线，不在 Phase 0 擅自修复，更不能通过改 baseline 绕过。

### 6.3 类型检查

通过临时 PATH wrapper 解决 Turbo 找不到 pnpm 后，`pnpm check` 进入编译并在 `@ella/contracts#check` 失败。大量 `TS2307` 来自 contracts 根级 `./runs.js`、`./events.js`、`./bot-avatar.js` 等导入；实际文件已移到 `runs/`、`threads/`、`bots/` 子目录。

这是当前工作树真实阻断，不是供应商或数据库问题。后续包检查没有全部执行。

### 6.5 B0 修复后的门禁状态

以下是 B0 完成后的实际结果；初次审计结果保留在上文，用来说明阻断来源，不伪装成当前状态：

| 门禁                                 | 结果       | 证据与边界                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 全量 Type Check（当前 P1-02 工作树） | **通过**   | 2026-11-28 复跑 `pnpm check`：24/24 tasks successful，exit 0；contracts/db 生成后各包类型检查通过                                                                                                                                                                                              |
| 仓库规则（当前 P1-02 工作树）        | **通过**   | 2026-11-28 复跑 `pnpm checks`：171/171 passed，0 failed，exit 0；未修改任何 baseline                                                                                                                                                                                                           |
| contracts 测试                       | 通过       | 54 files，1,226 tests                                                                                                                                                                                                                                                                          |
| core 测试                            | 通过       | 168 files，3,696 passed，34 skipped；性能用例串行复验通过                                                                                                                                                                                                                                      |
| 定向回归                             | 通过       | contracts/core/adapters/API/Web/Testkit 的修复相关测试分别通过；管理保存测试 10 个通过，存在 React `act` 警告                                                                                                                                                                                  |
| 定向 Biome                           | 通过       | B0 涉及的 45 个文件历史通过；本轮 P1-02 最终 44 个范围文件 0 errors/warnings/infos，`git diff --check` 通过                                                                                                                                                                                    |
| 全量 Lint                            | **未通过** | 本轮检查 5,706 个文件，报告 588 errors、42 warnings、24 infos；P1-02 范围检查为 0，未批量改写无关既存诊断                                                                                                                                                                                      |
| 全量 Build（当前 P1-02 工作树）      | 通过       | 2026-11-28 复跑 `pnpm build`：7/7 tasks successful，exit 0；Web 仍有单 chunk 超过 500 kB 的构建警告，未调整门禁阈值                                                                                                                                                                            |
| 门禁阻断修复回归                     | 通过       | Codex startup/interrupt、终态不可变性、存活子进程检测、初始化期间取消优先级、fatal startup handler 清理、readiness 取消、CLI leader 崩溃后子进程清理均先失败后通过；Codex 35/35、local-model 3/3、shared process-tree 8/8、desktop command 14/14；负载敏感 supervisor 2/2、Compose smoke 12/12 |
| 全量 Test（历史 B0 证据）            | **通过**   | B0 第六轮根 `pnpm test --maxWorkers=4`：1,857 files / 32,391 tests passed，207 files / 1,592 tests skipped，exit 0；不作为当前工作树证明                                                                                                                                                       |
| PostgreSQL 集成                      | 通过       | P1-01 `run-detail.postgres.test.ts` 3/3；本轮 P1-02 15 files / 180 tests 通过，含六种 cleanup 创建/lease acquisition 竞态；真实 provider 未验证                                                                                                                                                |
| Web E2E                              | 留给 CI    | 按项目规范不在维护机例行运行                                                                                                                                                                                                                                                                   |
| 桌面 Electron E2E                    | 不例行运行 | 会在 macOS 抢占焦点，按项目规范留给 CI                                                                                                                                                                                                                                                         |
| 真实模型、Sandbox/Computer、移动设备 | 未运行     | 不宣称真实外部行为通过                                                                                                                                                                                                                                                                         |

B0 的兼容性边界：contracts 原导出、RPC 路径与 input/output 均保持不变；`rpc.ts` 只委托给既有 canonical `app-contract.ts`。数据库没有新增表或字段。API 错误改为既有 `ClientError` 领域错误，状态/code/message 保持不变。UI 保存迁移使用既有 `useSave`。删除的 7 个营销文件和 1 个无引用 Run replies 文件均为目录迁移后的死代码。测试配置修复增加移动端别名、BEUI 专用执行项目和 Node 启动代理隔离，没有排除测试或改变生产代码；Turbo 声明既有测试开关与数据库 URL。Compose 只补齐源码已读取的七个 Run 预算键。回滚这些基线修复时应逐项还原对应改动，不能还原或覆盖工作树中其他未提交内容。

## 7. 当前工作树特有阻断与既存改动

以下不能误写成 HEAD 缺陷，也不能覆盖用户正在进行的改动：

- 为关闭 P1-02 全量门禁，收尾修复了四处范围外阻断，均未调整规则 baseline：`chat-background-setting.tsx` 改用共享 `Input`；`local-model-endpoint.ts` 改用 `deadlineSignal`；Cursor 测试支持改用共享 `deferred()`；Codex CLI 的清理 catch 改用 `bestEffort`。同时修复 core organization 夹具缺少 `kind`、own-bot-settings/Run 查询缺少 Bot `id`、Pi/Codex 类型错误、Testkit 保护路由 exhaustive fixture 漏项，以及 Web 测试中的未声明 `globalThis` 索引。Codex 的两处生命周期缺陷（initialize 后 startup deadline 失效、interrupt acknowledgement 无界）均以先失败后通过的回归覆盖。上述修复只涉及阻断和可验证回归，没有重写既存功能。

- `packages/core/src/index.ts:154-155` 曾有重复导出 `workflow-graph.js`；B0 已只删除重复项，保留其他既存导出。
- contracts 根级导入与目录重构失配；B0 已修正导入、按主题拆出 19 个 domain 模块，并让 `rpc.ts` 委托 canonical contract。独立审查确认原有 255 个 domain 导出和 RPC 契约无丢失或行为变化。
- 上述 5 项规则失败均来自当时工作树；B0 已分别通过移动 core 文件、拆分 contracts、迁移 `useSave`、领域错误和 provider-neutral composition-root naming 修复，没有调整 baseline。
- `packages/db/prisma/schema.prisma` 的 `botAvatarSet` 默认值改动和对应 migration 仍是他人既存改动，本次未改写。
- `SubagentCard`、Activity、Routine history、Memory 设置和大量 BEUI/移动端文件仍有既存未提交改动，本次未覆盖。
- `localAgents.list` 的 contract、adapter、API route 和 Web 面板是既存功能。独立审查曾确认 route 只要求登录且刷新会探测宿主；现已由服务端修复：桌面管理栈允许任何已登录本地账号，普通服务器默认拒绝，只有 `LOCAL_AGENT_CLI_ENABLED=true` 且邮箱已验证的 `ELLA_ADMIN_EMAILS` 管理员可选择开启。并发刷新合并为单次探测，失败不缓存；授权/环境/缓存回归 92/92 通过。配置与回滚边界见 `docs/self-host-accounts.md`；客户端标志、Space 和 UI 可见性均不能授权。
- 根 Vitest 配置原来没有移动端 Reanimated/Worklets/Uniwind 的测试别名，也没有 BEUI 专用宿主，导致同一组测试在根配置失败、在移动端配置通过。B0 已补齐别名并增加 `mobile-beui` project，没有排除这些测试；后续独立审查发现 child project 通过 `extends: true` 继承根 setup 后又重复声明 `pin-test-env.ts`，已去除重复项。Turbo 测试环境补齐 `VERIFY_DATABASE`、`VERIFY_PROVIDERS`、`VERIFY_LOGGING` 和三个数据库 URL，避免严格环境模式过滤行为开关或复用不同验证模式的缓存。
- 首轮全量 Test 的 13 个失败已分别定位：Compose smoke 在四 worker 负载下超过 30 秒，串行 23 秒通过；Compose allowlist 测试未覆盖间接读取的 `MAX_TOOL_CALLS_PER_TURN`，并把仅桌面 CLI 使用的宿主路径变量误当作服务器环境；marketplace 测试夹具缺少既有 `deploymentPlugin.findMany`；MCP/Pi 传输测试继承了宿主大小写代理变量和 Node 代理模式，导致请求绕过夹具代理、EnvAgent 内部关闭次数污染断言。B0 只修正测试夹具、allowlist 分类和测试环境隔离，没有改变传输生产代码；原六个失败文件复验共 98 个测试通过。
- 第二轮全量 Test 的 11 个失败进一步暴露两处基线问题：`readLimit` 扫描此前只识别直接环境读取，补齐扫描后确认三个 Compose 栈共漏配六个真实预算键（`MAX_MODEL_CALLS_PER_TURN`、`MAX_INPUT_TOKENS_PER_TURN`、`MAX_OUTPUT_TOKENS_PER_TURN`、`MAX_TURN_DURATION_MS`、`MAX_SANDBOX_COMMANDS_PER_RUN`、`MAX_SANDBOX_MS_PER_RUN`），现已补齐；Node 在启动时捕获宿主代理，仅在 setup 中删除环境变量不足以隔离内置 fetch，现通过 Vitest worker `execArgv: ["--no-use-env-proxy"]` 在启动前关闭，显式代理测试仍自行验证。Compose smoke 改为逐脚本用例，12 个脚本覆盖不变，最慢单例约 8.5 秒，不再让一个 30 秒单体用例承担全部脚本。相关定向复验：Compose/HTTP/代理 63 passed、1 skipped；Compose allowlist 与 smoke 31 passed；配置检查 3 passed。

第三轮全量 Test 的 10 个失败已按根因分类，相关定向复验通过。第四轮仅剩两个与负载有关的失败：`focus-or-launch.test.ts` 不应假设独立子进程日志写入顺序，已改为比较排序后的实际事件；Compose smoke 的单脚本在四 worker 下超过 30 秒，但生产逻辑未改，隔离复验 12/12 通过。两处均未通过提高超时或删除覆盖来掩盖问题。

独立 B0 差异审查已完成，在 contracts/RPC、`useSave` 迁移、领域错误、connector 命名、shell 类型收窄、core 文件整理、Vitest 环境隔离、Compose 预算键和 smoke 脚本拆分范围内未发现具体回归；审查同时确认 PostgreSQL、真实 provider、原生设备和 E2E 仍未验证。B0 尚未把全仓 Lint 证明为绿色；第五轮全量 Test 发现的 activity 精确字段断言已修正并定向通过，第六轮全量 Test 已通过。因此不能把“基线可编译”写成“所有门禁完成”。Phase 1 功能 PR 仍不得夹带无关修复。

P1-02 独立复审曾指出四项具体问题：provider teardown 失败仍提前释放 Computer lease、timeout cleanup 未完成时手动重试可启动、终态通知被清理失败抑制、控制路径使用 Bot → Thread 反向锁顺序。现已分别改为全部必要 teardown 成功后才释放租约、在 Thread/Bot 锁内拒绝 pending timeout retry、先发终态通知再清理、统一 Thread → Bot → Run/ControlRequest。第二轮复审又指出 Thread Stop 清理快照仅存内存、worker 可在 pending cleanup 时提前释放租约、claim 与 finalization 锁序相反；现已为每个取消 Run 持久化独立控制请求，在统一锁序内检查 pending cleanup 后释放租约，并阻止 worker 唤醒后续 Computer/chat Run。必要 screen release 失败同样保持清理 pending。第三轮复审进一步确认 cleanup 创建与 lease acquisition 之间存在检查到写入竞态：获取方先锁 Bot 并检查 pending cleanup，而取消、Thread Stop 和 timeout expiry 此前未在终态更新、lease 快照和 cleanup row 创建前锁 Bot。现由共享 `lockRunBots` 去重、排序并锁定全部受影响 Bot；三条创建路径统一先锁 Thread，再锁 Bot，最后锁 Run/ControlRequest。修复前真实 PostgreSQL 用例证明清理创建不阻塞于获取方 Bot 锁；修复后 Team worker、dedicated worker、Team API 与 cancel/timeout 的六种组合均证明创建等待获取方释放锁，获取方回滚后清理仍保存旧 lease/fence，旧租约未被回收。第四轮复审进一步指出 active model-turn deadline 绕过 durable timeout cleanup、setup/assembly 阶段超时未结算清理、清理成功后未唤醒等待 Computer/chat 的 Run，以及 pending cleanup 索引遗漏 timeout。现由 `finalizeRun` 统一创建 timeout cleanup，active failure 与 pre-turn executor 均保留 Computer 并调用 settlement，缺少 callback 时 fail closed；canonical cleanup 完成后唤醒下一 Computer Run 与 chat-waiting Run，timeout continuation 排除通用 Computer 唤醒并由 settling caller 只唤醒一次；新增索引迁移把 cancel 与 timeout 都纳入恢复扫描。最新复验证据为 24 个文件、569 个聚焦单元测试和 15 个文件、180 个串行 PostgreSQL 测试通过；44 个 P1-02 范围文件 Biome 无诊断，`git diff --check` 通过，全量 Build 7/7 tasks 通过。第五轮复审发现 `finishRunAttempt` 在 `retainComputer` 为真时仍把 Computer 当作已释放，从而可能在 timeout teardown 完成前唤醒同一聊天的后续 Run；新增回归先复现失败，再将初始值改为 `!lease.retainComputer` 后通过。最终唤醒守卫专项复审确认无新增问题，并核实 pre-turn/mid-turn timeout、durable cleanup、recovery 与 takeover 的唤醒归属；早先启动的全范围独立复审也已返回，确认此前 `run-deadlines.ts` 遗漏 `jobs` 的问题已修复，除 retained-Computer 唤醒外无其他可执行回归，该唯一问题现已修复并复验。此前两项疑虑也已按源码排除：Thread Stop 与 helper finalization 均使用兼容的 Thread → Bot → Run 锁序，不存在所述反向死锁；`claimRun` 在返回前已执行 fenced `leased → running`，deadline expiry 不会把 Run 留在 `leased`。2026-11-28 的全量门禁复跑已通过：Type Check 24/24、仓库规则 171/171、Build 7/7。Codex startup deadline、interrupt acknowledgement、终态不可变性（清理 EOF 不得改写已发布错误）、存活子进程检测、初始化期间取消优先级、CLI leader 崩溃后遗留子进程清理、fatal startup handler 清理、readiness 取消和 Windows 无 PID spawn 错误保留回归均先失败后通过；最新 Codex 36/36、shared process-tree 9/9，合并复验 45/45，Codex 单独二次复验 36/36；local-model 3/3、desktop command 14/14，两个负载敏感文件分别 2/2 与 12/12 通过。范围文件 Biome 无诊断，最新六个相关文件 Biome 与 `git diff --check` 通过。最终独立复核确认原 Windows 无 PID 清理问题已解决、生产修复未引入可执行回归，同时发现 readiness 测试在孙进程标记写入前取消的竞态；测试已改为先等待 `.survived` 标记再取消，专项复审确认竞态消除且断言未弱化，无剩余可执行问题。P1-02 至此关闭。原生 Windows Job 执行、全仓 Lint 的既存诊断、真实模型/Sandbox/Computer、移动设备和 E2E 边界仍按 §6.5 记录，不用全量门禁通过替代这些未验证项。

## 8. 需求建议到实际代码路径映射

| 文档建议                 | 当前路径                                                                                            | 结论                       | Phase 1 动作                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------- |
| Run 状态机               | `packages/core/src/runs/run-state.ts`                                                               | 复用持久表，做状态投影     | 增加纯投影与版本化事件                        |
| RunEvent 协议            | `packages/db/prisma/schema.prisma` 的 Event；`packages/db/src/threads/events.ts`；`event-stream.ts` | 增强现有 Event             | 可选元数据 + API 投影，不双写                 |
| 检查点/取消/重试/恢复    | `runs/lifecycle`、`db/src/runs`、`apps/api/src/threads/thread-stop.ts`                              | 复用                       | 补 Run 级控制与一致性测试                     |
| Subagent 独立线程        | `packages/adapters/src/tasks/background-helpers.ts`                                                 | 复用                       | 结构化契约、能力范围、运行中预算              |
| Workflow 图校验          | `packages/core/src/workflows/workflow-graph.ts`                                                     | 增强纯算法                 | 完整 validator，布局与执行分离                |
| Workflow 节点运行态      | 当前无                                                                                              | 新增                       | WorkflowDefinition/Run/NodeExecution + 执行器 |
| 任务看板/Run 详情        | `apps/web/src/App.tsx`、`pages/space/ActivityList.tsx`                                              | 部分复用                   | 新路由和共享运行视图                          |
| Tool 权限与审计          | `packages/adapters/src/runs/tools/run-tools.ts`                                                     | 复用唯一入口               | Subagent/Workflow 能力范围与之求交            |
| Memory 2.0               | `packages/memory/src/index.ts`                                                                      | 后续增强                   | Phase 3，不在 Phase 1 重写                    |
| Provider Health/Fallback | `runtime/pi/pi-runtime-fallback.ts`、`models/model-selection.ts`                                    | fallback 复用，health 新增 | Phase 4                                       |
| Skill Engine             | `contracts/src/skills/agent-skills.ts`、`adapters/src/tools/skill-tools.ts`                         | 基础复用                   | Phase 2                                       |
| Extension Runtime        | `integrations/plugin-connectors.ts`、`adapters/src/mcp/*`                                           | 不可执行导入保留           | Phase 3，新增独立扩展边界                     |
| 多渠道与媒体             | 移动通知、call、meeting 等现有模块                                                                  | 后续阶段                   | 不在 Phase 1 扩展                             |

## 9. Phase 0 结论与实施前置条件

Phase 0 的现状清单、矩阵、重复/耦合、DB/API/测试状态和路径映射已完成。P1-01 已关闭；P1-02 的取消、手动重试、结构化失败、暂停/恢复、取消清理崩溃恢复和产品 lifetime deadline 已有定向及 PostgreSQL 证据，多轮独立复审发现的问题均已修复并复验。2026-11-28 全量 Type Check 24/24、仓库规则 171/171、Build 7/7 已通过；Codex 生命周期、进程所有权、取消优先级、终态处理及 readiness 测试竞态的最终独立复核均无剩余可执行问题，P1-02 已正式关闭。可以开始 P0-01，但不允许跳过以下前置条件：

1. 明确废弃 AgentEvent 第二存储和双写，采用现有 Event 的版本化 Run 投影。
2. 保留 Pi 单 Agent Runtime 和 Ella Tool Runtime 的既有边界。
3. 已整理 contracts 导入、重复导出和 5 项规则阻断；全量 Type Check 与仓库规则已通过，其他门禁按 §6.5 单独判定。
4. 每个实施 PR 单独聚焦一个能力，并具备单元、集成、权限和恢复测试。
5. Lint、Type Check、Build、Test 未全绿前，不宣称功能完成。
6. 数据库迁移保持旧代码可运行；回滚不删除新写入数据。
7. UI 不得成为任务状态事实来源，不增加客户端轮询。

下一份设计：`18-Phase1-Run-Subagent-Workflow实施设计.md`。

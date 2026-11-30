# Agent V7 E4：Run Revision Binding & Execution Trace 现有实现审计

- 状态：**CURRENT（源码审计基线）**
- 日期：2026-12-01
- 审计基线：`04b41dfbf`（`feat/v7-e3-config-compiler`）
- 前置阶段：[E3 实现报告](./agent-v7-e3-implementation-report.md)（已落地并提交）
- 关联方案：[E4–E8 实施总文档](./agent-v7-e4-e8-remaining-implementation.md)
- 关联 ADR：[Run Revision Binding](./adr-agent-run-revision-binding.md)

> 审计在隔离工作树 `feat/v7-e3-config-compiler` 中进行，只读检查，不修改业务代码。

## 1. 结论

| 能力 | 状态 | 结论 |
|---|---|---|
| Bot 发布指针 | CURRENT | `Bot.publishedRevisionId` 与同 Space 组合外键已存在（E3） |
| 不可变 Revision | CURRENT | `BotRevision` 保存 config、configDigest、dependencySnapshot、validationReport |
| Run 绑定 Revision | **MISSING** | `Run` 没有 revision、digest、schemaVersion 或 binding status 字段 |
| Attempt 绑定 Revision | **MISSING** | `Attempt` 只有 runId、fence、status、error 和时间 |
| Run 创建时绑定 | **MISSING** | 25 处生产代码直接 `run.create`，全部不读取发布指针 |
| Retry 保版本 | **MISSING** | 手动 Retry 与 Routine 自动 Retry 都新建 Run，不复制任何配置版本信息 |
| Worker 固定版本执行 | **PARTIAL** | 每次执行按 Bot 当前 `publishedRevisionId` 读取，发布后旧 Run 漂移 |
| 执行准备重新授权 | CURRENT | E3 `prepareExecution` 每次执行重新编译、解析依赖并校验 `bot:run` |
| 版本一致性检查 | **PARTIAL** | `checkRunBinding` 要求 Revision 等于 Bot 当前发布指针，与"创建时固定"语义相反 |
| 依赖快照 | **PARTIAL** | 编译结果有 `dependencySummary`，Run / Attempt 不保存任何执行依赖记录 |
| Run 详情 API | CURRENT | `runs.get` / `runs.events` / `runs.children` 已存在，但不含版本信息 |
| Run 详情 UI | **MISSING** | Web / Mobile 都没有 Run Detail；活动列表点击后进入会话 |
| Legacy Run 标记 | **MISSING** | 历史 Run 无法区分"未绑定"与"绑定丢失" |
| Secret 边界 | CURRENT | Revision 不含 Secret；依赖解析只返回资源元数据 |

**门禁结论：**

1. E4 必须先让"创建即绑定"覆盖全部 Run 创建路径，不能只改一条主链路。
2. Retry 是新建 Run，必须显式复制原 Run 的绑定，不能重新读取发布指针。
3. Worker 必须优先读取 Run 绑定；Bot 当前发布指针只用于未绑定的 Legacy Run。
4. `checkRunBinding` 必须改为"校验 Run 绑定与 Revision 一致"，而不是"Revision 必须等于当前发布"。
5. 历史 Run 不回填、不伪造 Revision，统一标记 `LEGACY_UNPINNED`。
6. 追踪只保存非敏感摘要，不保存 Token、Secret、Credential 或完整授权结果。

## 2. 数据模型现状

支撑字段（E3 已提交）：

- `Bot.publishedRevisionId`：`packages/db/prisma/schema.prisma:1212`，组合外键 `(publishedRevisionId, id, spaceId)` → `BotRevision(id, botId, spaceId)`，`onDelete: Restrict`（`schema.prisma:1213`）。
- `BotRevision`：`schema.prisma:1275-1299`，含 `revisionNumber`、`schemaVersion`、`config`、`configDigest`、`dependencySnapshot`、`validationReport`；唯一键 `(id, botId, spaceId)`。
- 没有持久化 `compiledDigest`：编译结果 Digest 由 `compiledConfigDigest` 在编译时确定性计算（`packages/adapters/src/agents/agent-config-compiler.ts:218,315-318`）。

Run 现状（`schema.prisma:1535-1660`）：

- 只有 `modelProvider/modelId/thinkingLevel/modelPinned`、`policySnapshot`、`authorizationSnapshot`、`sandboxPolicySnapshot` 等执行快照。
- 没有 `agentRevisionId`、`agentConfigDigest`、`agentCompiledDigest`、`agentConfigSchemaVersion`、`agentRevisionNumber`、`agentBindingStatus`、`agentBoundAt`。

Attempt 现状（`schema.prisma:1662-1675`）：

- 只有 `runId`、`fence`、`status`、`error`、`startedAt`、`finishedAt`；没有 revision、compiled digest 或 dependency digest。

来源证据：

- `packages/db/prisma/schema.prisma:1212-1213,1275-1299,1535-1675`

## 3. Run 创建路径审计

生产代码共 25 处 `run.create`，没有任何一处读取 `publishedRevisionId`：

| # | 位置 | 触发 |
|---|---|---|
| 1 | `apps/api/src/routes/bots.ts:321` | 新 Bot 介绍运行 |
| 2 | `apps/api/src/routes/threads.ts:481` | Follow-up 消息 |
| 3 | `apps/api/src/routes/threads.ts:624` | 通话结束 |
| 4 | `apps/api/src/threads/thread-target.ts:870` | 单 Bot 发送 |
| 5 | `apps/api/src/threads/thread-target.ts:1123` | 群内多 Bot 发送 |
| 6 | `apps/api/src/threads/thread-reactions.ts:249` | Reaction 触发 |
| 7 | `apps/api/src/threads/run-controls.ts:450` | 用户 Retry |
| 8 | `apps/api/src/routines/routines.ts:292` | 手动触发 Routine |
| 9 | `apps/api/src/integrations/mcp-approval.ts:273` | MCP 审批后恢复 |
| 10 | `apps/api/src/bots/taught-skills.ts:532` | 教学技能 |
| 11 | `packages/db/src/threads/events.ts:585` | 发送消息建 Run |
| 12 | `packages/db/src/threads/thread-steering.ts:327` | Steering 恢复 |
| 13 | `packages/adapters/src/bots/group-handoff.ts:191` | 群内交接 |
| 14 | `packages/adapters/src/bots/child-bots.ts:242` | 子 Agent 派生 |
| 15 | `packages/adapters/src/bots/agent-connections.ts:417` | Bot 间消息 |
| 16 | `packages/adapters/src/messaging/bot-messages.ts:293` | 外部会话入站 |
| 17 | `packages/adapters/src/tasks/background-helpers.ts:219` | Background Helper 启动 |
| 18 | `packages/adapters/src/tasks/background-helpers.ts:431` | Helper 结果唤醒 |
| 19 | `packages/adapters/src/tasks/ticket-wake.ts:43` | Ticket 唤醒 |
| 20 | `packages/adapters/src/payments/purchase-poll.ts:151` | 购买结果唤醒 |
| 21 | `packages/adapters/src/cloud-agents/cloud-agent-poll.ts:372` | Cloud Agent 唤醒 |
| 22 | `packages/adapters/src/routines/strategic-initiative.ts:245` | 战略倡议 Routine |
| 23 | `packages/adapters/src/runs/assembly/run-routines.ts:315` | Routine 定时触发 |
| 24 | `packages/adapters/src/runs/assembly/run-routines.ts:497` | Routine 自动重试 |
| 25 | `packages/adapters/src/media/media-video-poll.ts:317` | 媒体轮询唤醒 |

关键观察：

- 大多数创建点已在 `$transaction` 或线程锁事务内，具备"读取发布指针与写入 Run 同事务"的条件。
- 少数直接使用 `deps.prisma.run.create`（如 `taught-skills.ts:532`），绑定读取与创建之间没有事务，但仍须保证"写入的 Revision 就是读取到的那个"。
- 创建输入里已有 `botId` 与 `spaceId`，绑定辅助函数无需新上下文。
- Retry（`run-controls.ts:450`）复制了 `sandboxPolicySnapshot` 与模型 pin，却没有复制任何配置版本；Routine 自动重试（`run-routines.ts:497`）同样只复制模型 pin。

## 4. Attempt 与执行链路审计

Attempt 创建：

- `packages/adapters/src/runs/lifecycle/run-attempt.ts:163`：运行超时后的失败 Attempt。
- `run-attempt.ts:200`：启动失败兜底 Attempt。
- `run-attempt.ts:362`：正常启动 Attempt。
- 三处数据均为 `{ runId, fence, status: "running" }`，没有版本字段。

Worker 执行：

- `findContinuableRun` 读取 Run 全行（`run-attempt.ts:89`），新增绑定字段可直接读取。
- 统一装配入口：`packages/adapters/src/runs/assembly/run-assembly.ts:28-33`。
- 当前版本选择：`preparePublishedAgent(services, hold, records.bot.publishedRevisionId)`（`run-assembly.ts:31`）——使用 Bot **当前**发布指针，不是 Run 创建时版本。
- 执行准备调用：`run-assembly.ts:133-139`，传入 `botId`、`revisionId`、`spaceId`、`actorUserId`、`runId`。
- 失败关闭：准备不可用或 BLOCKED 时 `failRunBeforeTurn`（`run-assembly.ts:123-151`）。

一致性检查：

- `packages/adapters/src/agents/agent-config-service.ts:276-295`：`checkRunBinding` 在 `run.bot.publishedRevisionId !== revision.id` 时返回 `RUN_REVISION_MISMATCH`。
- 这与 E4"创建时固定"冲突：发布新版本后，已排队/重试的旧 Run 会被判为不一致而失败；反之它并没有检查 Run 自身绑定。
- `prepareExecution`（`agent-config-service.ts:245-272`）每次都重新编译、解析依赖并校验 `bot:run`，这部分可直接复用为 E4 的执行前重新授权。

## 5. Retry 语义审计

- 手动 Retry：`apps/api/src/threads/run-controls.ts:450`，新 Run 复制 `trigger`、`sourceMessageId`、`sandboxPolicySnapshot`、模型 pin 与 `retryOfRunId`，不复制 Revision。
- Routine 自动 Retry：`packages/adapters/src/runs/assembly/run-routines.ts:497`，复制模型 pin 与 `retryOfRunId`，不复制 Revision。
- 结论：E4 必须让 Retry 显式复制原 Run 绑定；未绑定原 Run 的重试继续保持 `LEGACY_UNPINNED`。

## 6. 追踪与 API 审计

现有 Run API（`packages/contracts/src/runs/runs-rpc.ts:47-63`）：

- `runs.list`、`runs.get`、`runs.events`、`runs.children`、`cancel/retry/pause/resume`。
- `runs.get` 返回 `RunView`（`packages/contracts/src/runs/run-events.ts:189-199`）：状态、阶段、失败、子 Run，没有 Revision。
- `runs.events` 只投影 `run.*` 事件（`apps/api/src/threads/run-detail.ts:19-26`）。
- Run 访问控制：`readSpaceRun` 校验 Run、Bot、Thread 均属于当前 Space（`run-detail.ts:28-47`）。
- 路由挂载：`apps/api/src/routes/content.ts:566-575`。

事件设施：

- 已有 `agent.tool.called` / `agent.tool.completed` 等 `agent.*` 事件写入 Event 表（`packages/adapters/src/runs/turn/run-turn-tools.ts:95`、`tool-completion-audit.ts:170`），不要求扩展 `RunEventType` 联合类型。
- `appendEvent`（`packages/db/src/threads/events.ts:679`）可在事务外写入；`appendEventInTransaction`（`events.ts:1024`）用于事务内。
- 因此 E4 追踪事件可复用 Event 表与现有写入函数，不需要新事件框架。

## 7. UI 审计

- Web 没有 Run Detail 路由：`apps/web/src/App.tsx:330-345` 只有会话、Artifacts、Board 等。
- 活动列表（`apps/web/src/pages/space/ActivityList.tsx:423-481`）展示 Run 行，点击进入对应会话（`apps/web/src/pages/shell/sidebar/shell-sidebar.tsx:292-296`）。
- Bot 侧已有 Agent 配置面板（E3，`apps/web/src/pages/shell/bots/agent-config-panel.tsx`），包含健康、依赖与 Revision 历史。
- Mobile 没有 Run 详情页；`routine-runs.tsx` 只是 Routine 历史列表。
- 结论：E4 需要新增 Run Detail 表面，并选择一个不破坏现有"点行进会话"习惯的入口。

## 8. 安全与迁移边界

- Revision 不含 Secret；`AgentDependencySnapshot` 只含类型、资源 ID、声明/解析版本与状态（`packages/contracts/src/agents/agent-config.ts:189-190`）。
- 执行准备每次校验当前 `bot:run` 与依赖可见性；历史 Revision 不能绕过当前授权。
- Run / Bot / Revision 都在 RLS 模型集合内；`Attempt` 不在集合内（`packages/db/src/database/row-security.ts:156`）。
- 现有生产部署要求旧版本在迁移后继续运行：新增列必须可空或带默认值；历史 Run 无需数据回填。
- 组合外键需要 `NO ACTION`（Postgres 在语句结束时校验），以免 Bot 级联删除时与 Run 级联删除顺序冲突。

## 9. 建议的 E4 模块归属

| 模块 | 位置 |
|---|---|
| Schema / 迁移 | `packages/db/prisma` |
| 创建时绑定辅助 | `packages/db/src/runs/agent-binding.ts` |
| Run 绑定校验与执行准备 | `packages/adapters/src/agents/agent-config-service.ts` |
| Worker 版本选择与追踪写入 | `packages/adapters/src/runs/assembly/run-assembly.ts` |
| Attempt 绑定字段 | `packages/adapters/src/runs/lifecycle/run-attempt.ts` |
| Retry 复制绑定 | `apps/api/src/threads/run-controls.ts`、`packages/adapters/src/runs/assembly/run-routines.ts` |
| 追踪 API | `packages/contracts/src/runs`、`apps/api/src/threads/run-detail.ts`、`apps/api/src/routes/content.ts` |
| Run Detail UI | `apps/web/src/pages`（新路由） |

## 10. 验证记录

- 本审计为只读：未运行数据库迁移、未启动服务、未修改代码。
- 基线：`04b41dfbf`；E3 已提交 `2e17d94ab`。
- 审计证据均为当前 HEAD 源码行号；行号可能随实现提交移动，以符号名为准。

# ADR：Agent V7 E4 Run Revision Binding 与 Execution Trace

- 状态：**Proposed**
- 日期：2026-12-01
- 关联审计：[Agent V7 E4 现有实现审计](./agent-v7-e4-existing-implementation-audit.md)
- 关联 E3 ADR：[Config Compiler 与 Dependency Resolver](./adr-agent-config-compiler-resolver.md)
- 关联方案：[E4–E8 实施总文档](./agent-v7-e4-e8-remaining-implementation.md)

## Context

E3 已把不可变 `BotRevision`、发布指针、Compiler、依赖解析和执行准备接入现有 Pi Runtime，但 Run 本身没有绑定 Revision：

- 25 处 Run 创建点全部按 `botId` 创建，Worker 执行时读取 Bot **当前**发布指针。
- 发布新版本后，已创建的 Run 会漂移到新配置。
- Retry 新建 Run，不复制任何版本信息。
- `checkRunBinding` 以"Revision 必须等于当前发布"为条件，反而使旧 Run 在发布后失败。
- Run 详情没有版本、配置 Digest、依赖解析或执行时间线。

E4 需要让每次 Run 在创建时固定一个 Revision，并在 Task → Run → Attempt → Pi Runtime 全生命周期保持一致；同时不重写 Runtime、不复制一套 Agent 执行器。

## Decision

### 1. 创建即绑定，读取与写入使用同一个值

新增共享辅助 `readRunAgentBinding(client, { botId, spaceId })`：

- 一次查询 Bot 与其 `publishedRevision`（`id`、`revisionNumber`、`schemaVersion`、`configDigest`）。
- 有发布指针 → `PINNED`，并返回上述字段与 `agentBoundAt`。
- 无发布指针 → `LEGACY_UNPINNED`，所有版本字段为 `null`。
- 所有 25 处 `run.create` 在创建数据中展开该结果；已在事务中的创建点传事务客户端。
- 写入 Run 的 Revision 就是本次读取到的 Revision；发布与创建并发时，Run 绑定旧版本或新版本之一，不会混用。
- 不缓存、不预编译、不读取 Draft。

Run 新增列：

| 字段 | 类型 | 说明 |
|---|---|---|
| `agentRevisionId` | `String?` | 创建时绑定的 Revision |
| `agentConfigDigest` | `String?` | Revision 的 `configDigest` |
| `agentConfigSchemaVersion` | `Int?` | Revision schema 版本 |
| `agentRevisionNumber` | `Int?` | 展示用版本号 |
| `agentBindingStatus` | `String @default("LEGACY_UNPINNED")` | `PINNED` / `LEGACY_UNPINNED` / `INVALID` |
| `agentBoundAt` | `DateTime?` | 绑定时间（Legacy 为 `null`） |
| `agentCompiledDigest` | `String?` | 首次成功执行准备写入的编译 Digest |
| `agentDependencySnapshot` | `Json?` | 非敏感依赖解析快照 |

组合外键 `(agentRevisionId, botId, spaceId)` → `BotRevision(id, botId, spaceId)`，`onDelete: NoAction`：Postgres 在语句结束时校验，Bot 级联删除 Run 与 Revision 时不会因顺序失败；同时保证 Run 不可能绑定到其它 Bot 或 Space 的 Revision。

`agentBindingStatus` 默认值使旧版本代码在迁移后创建的 Run（写入 `NULL`）自动成为 `LEGACY_UNPINNED`，无需回填。

### 2. Run 级绑定不可变，执行事实落在 Attempt

- `agentRevisionId`、`agentConfigDigest`、`agentConfigSchemaVersion`、`agentRevisionNumber`、`agentBoundAt` 创建后不可修改。
- `agentCompiledDigest` 与 `agentDependencySnapshot` 是执行事实：首次成功准备后写入；值来自该次编译结果，重试时以最新成功执行覆盖（同一 Revision 的编译 Digest 确定，正常不会变化）。
- Attempt 新增 `agentRevisionId`、`agentCompiledDigest`、`dependencyResolutionDigest`：
  - 创建 Attempt 时复制 Run 的 `agentRevisionId`（三处创建点）。
  - 执行准备成功后写入本次编译 Digest 与依赖解析 Digest；Legacy Run 的 Attempt 因此记录实际使用的 Revision。
- 依赖解析 Digest 由 `skills`、`mcpServers`、`computer` 的解析结果确定性计算，不包含 Secret 或授权结果。

### 3. Legacy Run 不伪造版本

- 历史 Run 一律保持 `LEGACY_UNPINNED`，不回填、不改写。
- Legacy Run 执行时仍按 Bot 当前发布指针选择 Revision，把实际使用的 Revision 记录在 Attempt 上。
- Legacy Run 重试继续是 `LEGACY_UNPINNED`；它从未承诺固定版本，Attempt 时间线是唯一事实来源。
- UI 对 Legacy Run 显示"历史运行未绑定版本"，不显示伪造的 Revision 或 Digest。

### 4. Retry 复制原绑定，不重新解析发布指针

- 手动 Retry（`run-controls.ts`）与 Routine 自动 Retry（`run-routines.ts`）把原 Run 的 `agentRevisionId`、`agentConfigDigest`、`agentConfigSchemaVersion`、`agentRevisionNumber`、`agentBindingStatus`、`agentBoundAt` 复制到新 Run。
- 原 Run 为 `LEGACY_UNPINNED` 时，重试保持未绑定。
- 用户要使用最新版本重新执行时，创建新的 Run（现有行为），而不是修改旧 Run。

### 5. Worker 优先读取 Run 绑定，执行准备校验绑定而非"最新发布"

- `assembleRunTurn` 选择 `hold.run.agentRevisionId ?? records.bot.publishedRevisionId`。
- `checkRunBinding` 改为：
  - Run 有 `agentRevisionId`：要求 `run.agentRevisionId === revisionId`，否则 `RUN_REVISION_MISMATCH`。
  - Run 未绑定：只允许使用 Bot 当前发布指针指向的 Revision；不一致仍报 `RUN_REVISION_MISMATCH`。
  - Run 不存在、Bot/Space 不匹配：`NOT_FOUND`（沿用隔离语义）。
  - `agentBindingStatus === "INVALID"`：拒绝执行并给出明确报告。
- `prepareExecution` 继续每次重新校验 `bot:run`、重新编译、重新解析依赖；Run 绑定只固定配置版本，不固定授权。
- 执行准备成功/阻塞时写入追踪事件：`agent.execution.prepared` / `agent.dependency.blocked`；事件载荷只含 runId、attemptId、botId、revisionId、digest、依赖摘要与时间。
- 准备成功的执行事实通过一次 `attempt.update` 与一次 `run.update` 落库；写入失败不阻断本轮对话，但保留日志（追踪不能反过来成为新的单点故障）。

### 6. 追踪 API 复用现有 Run 详情，不新增重复入口

新增 `runs.agentBinding`（`GET /runs/:runId/agent-binding` 语义）：

- 返回 Run 的 `agentRevisionId`、`agentConfigDigest`、`agentCompiledDigest`、`agentBindingStatus`、`agentBoundAt`、`agentRevisionNumber`、`agentConfigSchemaVersion`。
- 返回非敏感依赖快照（类型、资源 ID、状态、解析版本）。
- 返回 Attempt 时间线（attemptId、fence、status、revisionId、compiledDigest、dependencyDigest、开始/结束时间）。
- 访问控制沿用 `readSpaceRun`（Run、Bot、Thread 同 Space）。
- 不暴露 Secret、Token、Credential、完整授权结果。

不新增 `POST /bots/:botId/runs`：现有消息发送与 Routine 创建入口已覆盖创建语义。

### 7. Run Detail 作为独立页面，使用渐进披露

- 新增 Web 路由 `/app/runs/:runId`，复用 Shell 布局。
- 页面结构：状态摘要 → Agent Revision 卡片（Revision、Digest、绑定状态、Compile 结果、依赖状态）→ 执行时间线（Attempt 列表）→ 对应 Revision 配置查看入口（跳转 Bot 的 Agent 配置面板）。
- Legacy Run 用一句话说明"历史运行未绑定版本"，不展示空字段面板。
- 入口：Agent 配置面板的"最近运行"列表（每个 Bot 最近若干 Run），保持活动列表"点击进入会话"的现有习惯不变。
- Mobile 本期不新增 Run Detail 页面；移动端仍可通过 Web 或后续阶段补齐。

### 8. 迁移与旧版本兼容

- 新增列全部可空或带默认值；组合外键允许 `NULL`。
- 历史 Run 不回填：`agentBindingStatus` 使用默认值 `LEGACY_UNPINNED`。
- 旧版本实例在迁移后继续创建 Run 时不写绑定列，默认值保证语义正确。
- 索引：`Run(botId, agentRevisionId, createdAt)` 服务"某 Revision 的运行列表"与追踪查询。
- `Attempt` 新列可空，无需回填。

## Considered Options

### Option A：只在 Worker 执行时绑定（拒绝）

实现小，但 Run 创建与执行之间发布可能变化，"创建时固定"和"Retry 不漂移"都无法保证，也无法解释排队中的 Run 用的是哪个版本。

### Option B：在 Worker 首次执行时把当前发布写回 Run（拒绝）

会让 Run 的绑定取决于执行时刻而非创建时刻，等同伪造；历史 Run 也会被错误标注。

### Option C：创建时绑定 + 执行事实落 Attempt + 追踪 API 复用 Run 详情（采纳）

改动集中在创建辅助、Retry、Worker 版本选择与一个只读 API；不重写 Pi Runtime，不新增执行器，不改变现有授权链路。

## Consequences

### Positive

- 新 Run 从创建起可解释：绑定哪个 Revision、什么 Digest、依赖是否就绪。
- 发布会话中已创建的 Run 不再漂移；Retry 语义明确。
- Legacy Run 有明确标记，历史可审计且不伪造。
- 授权仍然每次重新校验，历史 Revision 不能恢复已撤销权限。
- 追踪数据不含 Secret，复用现有 Event / RLS / 隔离设施。

### Negative / Risks

- 25 处创建点需要同步修改，遗漏一处就会产生未绑定新 Run；需要机械检查辅助（编译期要求展开绑定字段不可行，靠测试与检索覆盖）。
- 每个 Run 创建多一次索引查询；可接受。
- `agentCompiledDigest` 是执行后写入；第一次执行前的 Run 详情只有 Revision 信息，没有编译 Digest。
- 组合外键增加迁移时的表扫描成本。
- Run Detail 是新增页面，需要 Web 测试覆盖。

## Migration Plan

1. 新增 Prisma 列、索引与组合外键，生成迁移 `20270103000000_run_agent_binding`。
2. 迁移不包含数据回填；`agentBindingStatus` 默认值覆盖历史行与旧版本写入。
3. 先在本地 Postgres 运行迁移与跨 Space 负向测试，再进入部署。
4. 部署顺序不受限：旧版本在迁移后继续运行，新版本创建 Run 时开始写绑定。

## Rollback

- 代码回滚到 E3 提交即可停止写入绑定列；新增列可空，不影响旧代码。
- 数据库迁移回滚为删除新增列与外键；历史 Run 不依赖这些列。
- 追踪 API 与 Run Detail 页面回滚不影响 Run 执行。

## Open Review Items

- 是否需要在 E6 发布流程中为"归档 Revision"提供显式状态；E4 只要求 Revision 存在即可读取。
- Legacy Run 的 Attempt 是否需要在 UI 时间线中默认折叠，避免让用户误以为存在固定版本。
- 执行事实写入失败时的事件重试策略：本期只记录日志并保留 Attempt 的 Revision，Compile Digest 可在下次执行补齐。

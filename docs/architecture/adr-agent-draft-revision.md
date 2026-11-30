# ADR：Agent Draft 与 Revision 版本管理

- 状态：**Proposed（待架构与安全评审）**
- 日期：2026-11-30
- 基线：`17139852cf23a06da06e03fac442bcfde54f922f`
- 关联审计：[Agent V7 E2 现有实现审计](./agent-v7-e2-existing-implementation-audit.md)
- 关联 E0 ADR：[Agent Revision 与生命周期](./adr-agent-revision-and-lifecycle.md)
- 生效条件：E1 Config Contract 已实现，且架构与安全评审通过。通过前只允许文档变更，不新增 Prisma Model、Migration、API 或前端代码。

## Context

Ella 当前用 `Bot` 同时保存 Agent 身份、展示信息和可变执行配置。Run 创建后，执行装配仍可能读取最新 Bot 配置；现有 `instructionHistory` 和 `Run.promptVersion` 不能提供完整、不可变的 Agent 行为版本。

E2 要求建立：

- Draft：并发安全的可变编辑工作区。
- Revision：不可变的发布配置。
- Publish：事务化创建 Revision 并切换当前发布指针。
- Rollback：受控恢复发布指针。
- Audit：追踪 Draft / Revision / 发布 / 回滚生命周期。

审计同时确认三个前置事实：

1. E0 ADR 仍为 Proposed。
2. E1 `AgentBehaviorConfigV1`、Legacy Mapper、Compatibility Report 和 Digest 尚未实现。
3. 当前 Bot 没有 `[id, spaceId]` 唯一约束，发布权限、发布幂等和 Run Revision 引用也尚不存在。

因此，本 ADR 只决定目标架构，不代表 E2.1–E2.5 已经实施。

## Decision Drivers

1. Bot 继续是唯一 Agent Identity。
2. E2 必须复用 E1 Config Contract，不能发明第二套配置 Schema。
3. Draft / Revision / Bot 必须同 Space，不能只靠 Router 校验。
4. Revision 配置必须不可变，历史版本不能成为授权凭证。
5. 发布、指针切换和审计必须原子提交。
6. 并发编辑、并发发布和重试请求必须得到确定结果。
7. 复用现有 Policy Engine、RLS、Audit、事务、Secret Broker、Tool Gate 和 Pi Runtime。
8. Web、Desktop、Mobile 共用同一 API 与 contracts。
9. 每个阶段可独立验证和回滚，不修改 Pi Runtime 核心语义。

## Considered Options

### 方案 A：继续使用可变 Bot 字段

- 优点：改动最少。
- 缺点：没有不可变 Revision、Digest、Diff、可靠回滚和完整审计。
- 结论：拒绝。

### 方案 B：把 Draft JSON 放入 Bot

- 优点：不新增 Draft 表。
- 缺点：继续混合身份、展示和行为配置；并发、审计和不可变边界不清。
- 结论：拒绝。

### 方案 C：独立 BotDraft + 不可变 BotRevision

- 优点：编辑与发布分离，乐观锁、RLS、复合外键和审计边界清晰。
- 缺点：需要 E1、发布事务和 Legacy Mapper。
- 结论：**采用**。

### 方案 D：新建平行 Agent 身份或 Runtime

- 优点：表面隔离。
- 缺点：形成双重身份、授权、工具和执行路径，违反仓库与 V7 约束。
- 结论：拒绝。

## Decision

### 1. 命名与身份

- 使用 `BotDraft` / `BotRevision` 作为具体模型名。
- `Bot` 仍是唯一 Agent Identity。
- E0 ADR 中的 `AgentDraft` / `AgentRevision` 视为概念名；本 ADR 通过后，以 `BotDraft` / `BotRevision` 为准。
- Draft / Revision 不得创建独立登录身份、工具执行器、队列或 Authorization Engine。

### 2. E1 是硬前置

E2 只能保存、读取和发布 E1 定义的 `AgentBehaviorConfigV1`。

E1 必须提供：

- Zod Schema 与版本协商。
- Legacy Bot Mapper。
- Compatibility Report，至少区分 `ok`、`requires_review`、`blocked`。
- canonicalization 与稳定 SHA-256 Digest。
- Secret / 敏感字段拒绝规则。
- 资源引用格式与 Space 校验接口。
- 离线确定性测试。

E1 缺失时，E2.1 不得先写一个临时 JSON Schema，也不得把 Legacy 字段直接 cast 为 Config。

### 3. Bot 发布指针与同域约束

在 Bot 上增加：

```text
publishedRevisionId String?
publishedAt         DateTime?
drafts              BotDraft[]
revisions           BotRevision[] @relation("BotRevisions")
@@unique([id, spaceId])
@@index([publishedRevisionId])
```

发布指针通过复合外键约束到同 Bot、同 Space 的 Revision。客户端不能直接修改指针，Bot 不保存第二份完整 Config。

### 4. BotDraft

采用 E2 建议字段：

```text
id / spaceId / botId
configSchemaVersion / config / configDigest
baseRevisionId? / revisionCounter / status
createdByUserId / updatedByUserId / createdAt / updatedAt
```

约束：

- E2.1 使用 `@@unique([botId])`，即每个 Bot 最多一个 Draft 行。
- `status` 默认 `ACTIVE`；`CONFLICTED` / `ARCHIVED` 保留给后续服务端状态机，E2.1 不新增客户端归档接口。
- 如未来需要多个历史 Draft，必须单独迁移唯一约束，不在 E2 提前引入会话状态机。
- `baseRevisionId` 非空时必须通过 `[baseRevisionId, botId, spaceId]` 同域约束引用 Revision。E2.1 先保存可空字段，E2.2 创建 `BotRevision` 后再补复合外键；在该约束建立前，Service 不得写入非空值。
- 保存使用 `revisionCounter` 条件更新；冲突返回 `DRAFT_VERSION_CONFLICT`。
- 初始化幂等：并发初始化只允许创建一个 Draft；已存在时返回同一行。
- 有 Published Revision 时优先基于该 Revision 初始化；否则使用 E1 Legacy Mapper。
- Mapper 返回 `blocked` 时不得创建可发布 Draft；`requires_review` 必须保留审核状态。

### 5. BotRevision

采用 E2 建议字段：

```text
id / spaceId / botId / revisionNumber
configSchemaVersion / config / configDigest
dependencyDigest? / displaySnapshot? / changeSummary? / sourceDraftId?
createdByUserId / createdAt / publishedAt? / status
```

约束：

- `@@unique([botId, revisionNumber])`。
- `revisionNumber` 从 1 开始，在 Bot 行锁保护下递增。
- `config`、`configDigest`、`configSchemaVersion`、`revisionNumber`、`botId`、`spaceId`、`sourceDraftId`、`createdByUserId`、`createdAt` 不可更新。
- E2.2 Migration 增加数据库触发器，拒绝更新上述不可变列；仅允许专用 Service 更新允许的生命周期元数据。
- 不提供普通 PATCH Revision 接口。
- `displaySnapshot` 只存非敏感展示投影，不得复制 Secret 或凭证。
- `dependencyDigest` 在 E2.4 有真实 Resolver 输出前不得伪造。

### 6. 不创建空 Dependency 模型

E2.0 不新增 `BotRevisionDependency`。

只有 E2.4 出现真实 Dependency Resolver，并且 Resolver 会写入、读取或校验该关系时，才新增规范化依赖表。否则只保留 Config 中的资源引用与 `dependencyDigest`，避免两份依赖真相。

### 7. 配置 Digest

Digest 流程：

```text
E1 Zod 校验
  → 剔除允许忽略的展示元数据
  → 递归规范化对象 key
  → 按 Schema 规则处理数组
  → 稳定 JSON 序列化
  → SHA-256
```

规则：

- `schemaVersion` 必须进入 Digest。
- Secret Value、时间戳、请求 ID 和不稳定数据不得进入 Digest。
- 有语义顺序的数组保持顺序；只有 Schema 明确为无序集合时才排序。
- 发布时重新计算并比较 Draft Digest，不能信任客户端 Digest。

### 8. API 映射到现有 Router

E2 文档使用 REST 风格描述接口；仓库实际使用 oRPC 嵌套 Router。实现时映射为现有 `authed.bots.*` contracts，不新增平行 REST 路由层：

| E2 概念接口                              | 现有 Router 目标        |
| ---------------------------------------- | ----------------------- |
| `POST /bots/:botId/draft/initialize`     | `bots.draft.initialize` |
| `GET /bots/:botId/draft`                 | `bots.draft.get`        |
| `PATCH /bots/:botId/draft`               | `bots.draft.update`     |
| `POST /bots/:botId/draft/reset`          | `bots.draft.reset`      |
| `POST /bots/:botId/publish`              | `bots.publish`          |
| `GET /bots/:botId/revisions`             | `bots.revisions.list`   |
| `GET /bots/:botId/revisions/:revisionId` | `bots.revisions.get`    |
| `POST /bots/:botId/rollback`             | `bots.rollback`         |
| `GET /bots/:botId/revisions/diff`        | `bots.revisions.diff`   |

所有 handler 只解析输入并调用 Service；Space、权限、事务、Digest、审计和幂等由 Service / Repository 负责。

### 9. 权限映射

在现有权限目录与 Policy Engine 内增加：

```text
bot:draft:read
bot:draft:write
bot:revision:read
bot:publish
bot:rollback
```

暂不为 E2 增加未被当前流程使用的 `bot:read` / `bot:archive`，避免扩大权限面。

系统角色默认：

- owner / admin：`space`。
- member：`own`。
- guest：无 Draft / Revision / Publish / Rollback 权限。

自定义角色沿用现有 Schema、seed 和迁移机制。Service 必须调用 `resolveAuthorizationContext` + `evaluateAuthorization`，不得在前端或 Router 中单独实现权限。

### 10. 发布事务

发布流程：

```text
认证 / Policy Engine
  → 读取并锁定 Bot（同 Space）
  → 锁定 Draft
  → 校验 revisionCounter
  → E1 Schema / Digest / Compatibility
  → 事务外依赖预检
  → 事务内重新确认关键数据库状态
  → 创建下一 Revision
  → 条件更新 Bot.publishedRevisionId / publishedAt
  → 写 REVISION_PUBLISHED 审计
  → 提交
```

要求：

- 使用 `withTransactionRetry` 处理序列化 / 死锁冲突。
- 锁顺序固定，避免与现有 Bot / Thread / Run 锁顺序相反。
- 外部网络调用不得放在长数据库事务内。
- 任一步失败全部回滚。
- 发布不改变资源授权范围，也不执行 Secret 解密。

### 11. 发布与回滚幂等

新增窄作用域幂等记录（建议名 `BotRevisionOperation`），字段至少包含：

```text
spaceId / botId / actorUserId / action
idempotencyKey / requestHash / result
createdAt
@@unique([spaceId, botId, actorUserId, action, idempotencyKey])
```

行为：

- 相同 key、相同请求：返回已提交结果。
- 相同 key、不同请求：返回 `IDEMPOTENCY_KEY_REUSED`。
- 唯一冲突后读取已提交结果，参考 `RunControlRequest`。
- 不新建全局幂等平台。

### 12. 回滚语义

E2 文档要求回滚直接切换发布指针：

```text
Revision 1 → Revision 2 → Revision 3（当前）
rollback to Revision 2
Bot.publishedRevisionId = Revision 2
```

本 ADR 采用该行为，并明确：**本 ADR 通过后， supersede E0 ADR 中“回滚必须复制为新 Draft 再发布新 Revision”的段落。**

回滚不是修改旧 Revision，而是受控指针切换，必须：

- 校验 `expectedPublishedRevisionId`。
- 校验目标 Revision 属于同 Bot、同 Space。
- 重新校验 Schema、依赖、资源撤销状态和当前发布策略。
- 使用事务、行锁、条件更新和幂等。
- 写 `REVISION_ROLLED_BACK`，记录 from / to / actor。
- 不恢复已撤销权限，不绕过当前 Tool Policy。

### 13. RLS 与复合外键

新增模型必须：

- 注册到 `ROW_SECURITY_MODELS`。
- Migration 启用 RLS。
- 建立 `*_tenant` 与 `*_system` policy。
- 使用 `[botId, spaceId]` 复合外键。
- 发布指针使用 `[publishedRevisionId, spaceId]` 复合外键，并通过 Bot 关系保证同 Bot。

真实 PostgreSQL 测试必须覆盖：

- 无 context 访问。
- 跨 Space 读 / 写。
- 同 Space 跨 Bot Revision ID。
- 伪造 Space ID。
- Personal 与 Enterprise 互访。
- 跨 Space MCP / Skill / Connection 引用。
- 资源撤销后回滚失败。
- Subagent 无法通过 Revision 提权。

### 14. 审计

复用 `AuditEvent`，不新增专用生命周期事件表。

事件：

```text
DRAFT_CREATED
DRAFT_UPDATED
DRAFT_RESET
DRAFT_ARCHIVED（仅当后续实现）
REVISION_CREATED
REVISION_PUBLISHED
REVISION_ROLLED_BACK
REVISION_RETIRED（仅当后续实现）
BOT_ARCHIVED（现有流程扩展时）
BOT_RESTORED（现有流程扩展时）
```

发布 / 回滚使用 `recordAuditEventInTransaction`。Audit metadata 只保存 ID、Digest、revision number、request ID、幂等键哈希和非敏感变更摘要，不保存 Config 原文、Secret、Token 或完整 Tool 参数。

### 15. Run 绑定边界

E2 只建立 Draft / Revision 与发布指针，不擅自切换生产 Run 创建链路。

后续阶段必须在现有 Run 创建路径中加入：

```text
agentRevisionId
agentConfigDigest
dependencySnapshotDigest
```

并继续冻结现有 Tool Policy、Authorization 和 Sandbox Policy。历史 Run 不伪造 Revision；Legacy Run 保持可读、可执行，但必须明确标记为迁移前配置。

### 16. 前端原则

- Web、Desktop、Mobile 共用同一 contracts 和权限判断结果。
- Draft 页默认只读展示，编辑通过明确动作进入。
- 保存状态只显示已保存、保存中、保存失败、版本冲突。
- 发布与回滚必须确认。
- 版本历史使用独立页面 / 渐进披露，不在编辑页展开完整日志。
- 不显示原始 Space ID、Secret 或内部 Digest 作为主要文案。

## Consequences

### Positive

- 编辑与发布分离，历史配置可追溯、可 Diff、可回滚。
- 并发编辑和并发发布有数据库级兜底。
- 复用现有安全边界，不引入平行 Runtime。
- 发布与审计原子一致，重试请求结果确定。

### Negative

- E2 被 E1 阻塞，无法在 E1 缺失时直接落地。
- 新增表、复合外键、触发器、RLS 和窄幂等表，迁移与测试成本较高。
- 权限目录扩展需要同步 seed 和自定义角色校验。
- 旧 Bot 字段会与 Revision 并存一段时间，需要明确迁移结束条件。

### Risks

- **E1 缺失**：最高风险；不得绕过。
- **回滚语义与 E0 冲突**：本 ADR 明确 supersede，需评审确认。
- **RLS 与复合外键遗漏**：会导致跨 Space / 跨 Bot 数据泄露。
- **依赖快照伪造**：会破坏可复现性；E2.4 前不得填写虚假 Digest。
- **Revision 被当作授权**：会恢复已撤销权限；执行期必须实时重新授权。

## Implementation Gates

1. E1 Schema / Mapper / Digest / Compatibility 测试通过。
2. E0 与本 E2 ADR 架构、安全评审通过。
3. E2.1 Migration 只新增 Bot 同域唯一约束和 BotDraft 表、索引、RLS 与归属约束，不创建发布指针、Revision 外键或不可变触发器。
4. 每阶段先写失败测试，再实现，再运行真实 PostgreSQL 负向测试。
5. 每阶段提交说明包含文件、模型、Migration、API / Service、权限 / RLS、测试命令与结果、已知问题和下一阶段依赖。
6. 未执行的测试不得标记为通过；既有基线失败必须单独记录。

## Review Checklist

- [ ] E1 已实现并与本 ADR 的 Config Contract 一致。
- [ ] 同意 `BotDraft` / `BotRevision` 命名。
- [ ] 同意每 Bot 一个 Draft 行的 E2.1 约束。
- [ ] 同意数据库触发器保护 Revision 不可变列。
- [ ] 同意新增窄作用域发布幂等表。
- [ ] 同意回滚直接切换指针，并 supersede E0 对应段落。
- [ ] 同意权限目录扩展与系统角色默认值。
- [ ] 确认 E2 不修改 Pi Runtime，也不提前切换生产 Run 创建链路。

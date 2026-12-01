# ADR：Channel Gateway V8 — Web Widget 渠道与人工接管

- 状态：**Accepted**
- 日期：2026-12-01
- 基线：`2c1efed8fc59049690922911f718fb27a325da64`
- 关联：[Channel Gateway V8 PRD](../../.trae/specs/channel-gateway-v8/spec.md)（审计与复用映射见其「Background & Context」）
- 范围：只记录 D-001（Web Widget）与 D-002（人工接管）两项已决策。路由策略（G4）、连接健康检查（G5）、附件扫描（G6）不在本 ADR 内。

## Context

V8.0 审计结论：渠道闭环约 60% 已存在。Webhook 入口、原始请求体验签、`chatDedupeKey` 幂等、`MessagingSurface` 契约、`ExternalConversation` / `ExternalMessage` / `MessagingOutbound` / `MessagingInstallation` / `MessagingIdentity` 与对应 RLS 注册都可直接复用。

真正缺失的是三处：G1 无可嵌入的 Web Widget 渠道；G2 外部身份没有「未认证访客」模型（`MessagingIdentity.userId` 必填，等于把所有外部发送者当成内部成员）；G3 没有会话级人工接管状态机、互斥保证与审计。

若为 Widget 另建消息表、出站通道或访客鉴权体系，会与 `ExternalMessage` 唯一键、outbox 幂等和现有 RBAC 形成第二状态源；若为接管另建客服组身份模型，则会与 Space Member / Role / Permission 分叉。两项决策都要求复用现有边界。

## Decision

### D-001 Web Widget（已决策）

独立 JS snippet + iframe。要求：

- 可嵌入客户自有网站。
- widget iframe 与宿主站点 UI 隔离。
- 走 Channel Gateway，不直连 Agent。
- 服务端签发匿名 Visitor Session。
- 有域名 allowlist。
- 严格校验 postMessage Origin。
- CORS 不是鉴权机制。
- 访客只能访问自己的会话。
- 企业身份、访客身份、Agent 执行身份三者分离。
- 现有 Web App 可复用同一消息后端，但不得创建第二套会话执行系统。

### D-002 人工接管（已决策）

- 复用现有 Space Member / Role / Permission。
- 新增客服台权限：`conversation.read`、`conversation.takeover`、`conversation.transfer`、`conversation.release`、`conversation.manage`。
- 任一会话任一时刻只有一个生效接管人。
- 接管与转移必须原子或并发安全。
- 接管期间暂停自动回复。
- 释放后 Agent 恢复。
- 权限变更立即生效。
- 每次操作写审计。
- Phase 1 不新增独立客服组身份模型。

### 1. 数据模型增量

| 现有/新增 | 对象 | 增量 |
| --- | --- | --- |
| 扩展 | `MessagingInstallation` | `widgetOrigins String[] @default([])`：该连接的 widget 域名 allowlist（scheme + host + port 精确匹配项） |
| 新增 | `ChannelVisitorSession` | `id`、`spaceId`、`connectionId`（→ `MessagingInstallation`）、`tokenHash`（访客 token 的 SHA-256）、`visitorHandleHash`（哈希后的访客句柄）、`externalConversationId String?`（首次入站时绑定）、`origin`（命中的 allowlist 项，供审计）、`expiresAt`、`lastSeenAt`、`createdAt` |
| 扩展 | `ExternalConversation` | `takeoverStatus String @default("bot_active")`、`takeoverUserId String?`、`takeoverStartedAt DateTime?`、`takeoverExpiresAt DateTime?` |
| 复用 | `AuditEvent` | 追加式接管审计：`action` 取 `messaging.conversation.takeover / transfer / release / expire`，`targetType = "external_conversation"`，`targetId` 为会话 ID，`metadata` 只含 `fromStatus / toStatus / fromUserId / toUserId` |

- `takeoverStatus` 取值 `bot_active / waiting_human / human_active / bot_resuming`。会话关闭不是接管状态，本 ADR 不新增会话生命周期列。
- `ChannelVisitorSession` 索引：`@@unique([connectionId, tokenHash])`、`@@index([spaceId, expiresAt])`、`@@index([externalConversationId])`。
- 新表显式携带 `spaceId` 并注册进 `ROW_SECURITY_MODELS`；`ExternalConversation` 已在清单内，沿用其 Space tenant policy。
- 迁移全部 additive，旧发布忽略新表新列；删除表或列必须带 `-- deferred`。不新增 lease / claim / attempt 列（`no-hand-rolled-leases`）。
- 访客身份由 `ChannelVisitorSession` 承载，Phase 1 不改动 `MessagingIdentity.userId` 的必填语义。

### 2. API 表面

认证 RPC 挂在既有 `messaging.*` 路由（`apps/api/src/routes/messaging.ts`）：

| RPC | 输入 → 输出意图 |
| --- | --- |
| `messaging.conversations.list` | `{ spaceId, takeoverStatus?, cursor? }` → 会话摘要（含 `takeoverStatus`、`takeoverUserId`、最后消息时间） |
| `messaging.conversations.get` | `{ conversationId }` → 会话详情、接管状态、当前接管人显示名 |
| `messaging.conversations.takeover` | `{ conversationId }` → 新的接管状态与 `takeoverExpiresAt`；被他人持有时抛 `ConflictError` |
| `messaging.conversations.transfer` | `{ conversationId, toUserId }` → 转移后的接管状态；目标无 `conversation.takeover` 时拒绝 |
| `messaging.conversations.release` | `{ conversationId, summary? }` → `takeoverStatus = bot_active`，Agent 可恢复 |
| `messaging.conversations.close` | `{ conversationId }` → 关闭标志与最终状态，供 `conversation.manage` 使用 |
| `messaging.installations.updateWidget` | `{ installationId, origins: string[] }` → 保存后的 allowlist，`connection:manage` 授权 |

Widget 公开 HTTP（在认证 RPC 之外，与 `/api/v1/messaging/webhook/:provider` 同级）：

| 端点 | 意图 |
| --- | --- |
| `POST /api/v1/messaging/widget/session` | 校验 `Origin` 是否在该连接的 allowlist 内，签发匿名 Visitor Session，返回 token、`expiresAt` 与 widget 展示配置 |
| `POST /api/v1/messaging/widget/messages` | Bearer 访客 token，`{ clientNonce, content }`，写入 `ExternalMessage` 并触发既有 Task → Run 链路 |
| `GET /api/v1/messaging/widget/messages` | 只读该访客自己的会话，按 `cursor` 分页 |

入站复用现有 webhook 防护：原始 body 读取、`MESSAGING_WEBHOOK_MAX_BODY_BYTES` 大小上限、限流、失败可重投。浏览器端无法持有共享密钥，因此 widget 不使用平台签名，信任锚是 allowlisted `Origin` + 不可猜测的会话 token；`providerEventId` 取 `clientNonce`，由 `@@unique([externalConversationId, providerEventId])` 保证幂等。拒绝时返回与「不存在」一致的状态，避免枚举。

### 3. 权限模型

五个新键追加进 `AuthorizationPermissionKeySchema`（`packages/contracts/src/authorization/authorization.ts`），字面量按本 ADR 记录，实现时与既有键对齐分隔符，语义不变。它们就是普通 RBAC 键：请求进入 `asTenant()` 后由 `resolveAuthorizationContext` 取角色与部门，`buildAuthorizationSubject` 合并系统角色与自定义角色权限，再由 `evaluateAuthorization` 判定。

- 不新增第二套权限引擎、不引入客服组 ACL、不在前端或 Router 内散落判断。
- 权限变更随下一次请求生效（不缓存授权结果），满足「立即生效」。
- 接管期间自动回复的暂停由服务端读 `takeoverStatus` 决定，不由权限决定。

### 4. 并发

单接管所有权由 `external_conversations` 单行承载，因此「唯一 owner」是行级约束，靠条件更新而非新列保证：

```sql
UPDATE external_conversations
SET takeover_status = 'human_active',
    takeover_user_id = $userId,
    takeover_started_at = now(),
    takeover_expires_at = now() + $ttl
WHERE id = $conversationId
  AND space_id = $spaceId
  AND (takeover_user_id IS NULL OR takeover_status IN ('bot_active', 'waiting_human'))
RETURNING takeover_status, takeover_user_id;
```

- 影响行数为 0 即竞争失败：抛 `ConflictError`（稳定 `code`），只回传当前 `takeoverStatus` 与接管人显示名，不回传消息内容。
- `messaging.conversations.transfer` 是同一语句加 `takeover_user_id = $fromUserId` 守卫，因此转移原子且不可覆盖他人接管。
- `release` 同样带 `takeover_user_id = $userId` 守卫；`takeoverExpiresAt` 过期在读取时即时判定为 `bot_active`，并由既有 housekeeping 周期性清理残余行（兜底，非主路径）。
- 需要跨进程长工作（如批量会话整理）时用 `withLease`；接管本身不占用租约，也不新增 `leaseOwner / claim / attempt` 列。

### 5. 安全

- **postMessage**：只接受 `event.origin` 与该连接 allowlist 项完全相等（scheme + host + port 全串比较，不匹配后缀/子串，拒绝 `*`）且 `event.source === iframe.contentWindow` 的消息。不信任 `document.referrer`、`window.name` 或父页面自报身份。
- **Visitor Session token**：服务端生成的不可猜测随机串，库里只存 `tokenHash`（SHA-256），作用域固定为 `(spaceId, connectionId, sessionId)`；`expiresAt` 为绝对上限，`lastSeenAt` 只做滑动续期，不延长绝对上限。过期、被删、跨连接使用一律拒绝。
- **CORS 不是鉴权**：CORS 仅约束浏览器能否读取响应，非浏览器客户端可直接绕过。所有授权在服务端完成：allowlist 命中 + 有效 token + 会话归属校验；响应头只回显精确匹配的 origin，不用 `*`，也不依赖 Cookie（token 走 `Authorization`）。
- **身份分离**：企业身份是 `User` + RBAC；访客身份只是 `ChannelVisitorSession`，永不映射为 `User`，不能调用任何 Space 级 RPC；Agent 执行身份沿用既有 Run 的 actor。访客内容不得提升任何一方权限。
- **不跨连接泄漏**：所有查询都带 `spaceId` 与 `connectionId`；访客只能读自己绑定的 `externalConversationId`；一条连接签发的 token 不能用于另一条连接；日志与审计不记录 token、访客原始句柄或消息正文。

### 6. 测试计划

权限边界测试（判定谁可以做，不跑 Agent）：

- `apps/api/src/messaging/messaging-takeover-permissions.test.ts`：五个权限的允许/拒绝矩阵、自定义角色、跨 Space 拒绝。
- `apps/api/src/messaging/widget-session-origin.test.ts`：allowlist 精确匹配、未登记 origin 拒绝、伪造与过期 token、跨连接 token 拒绝。
- `packages/db/src/database/visitor-session.postgres.test.ts`：`ChannelVisitorSession` 的 RLS 负向查询与 `ROW_SECURITY_MODELS` 注册断言。

执行链路集成测试（从入站到状态落库）：

- `packages/adapters/src/messaging/takeover-state-machine.postgres.test.ts`：并发接管只有一个成功、transfer 原子性、release 后自动回复恢复、过期回收。
- `packages/adapters/src/messaging/widget-visitor-session.postgres.test.ts`：签发 → 入站 → `ExternalMessage` 幂等 → `MessagingOutbound` 出站。
- `apps/api/src/messaging/widget-inbound.postgres.test.ts`：首条消息创建会话、重复 `clientNonce` 不重复执行、访客只能读到自己的会话。

### 7. 非目标

- 不新增第二套 Agent Runtime、队列、执行槽或会话执行系统；现有 Web App 复用同一消息后端。
- 不新增第二个 Auth / 权限引擎、秘密托管或工具网关；凭证仍只经既有 Secret Broker 与 sealed `ciphertext`。
- 不新建访客消息表或第二套出站通道，`ExternalMessage` / `MessagingOutbound` 是唯一路径。
- Phase 1 不引入独立客服组身份模型，接管人始终是 Space Member。
- 不改 `ChatSdkMessagingSurface` 语义，不新增 provider 分支判断。

## Consequences

### Positive

- Widget 与既有渠道共享入站幂等、出站 outbox、RLS 与审计，不产生第二个状态源。
- 接管复用现有角色体系，管理员不需要维护两套人员模型。
- 单行承载接管归属，竞争只有一个赢家，无需新增锁表或 lease 列。
- 访客 token 与 RBAC 完全分离，匿名入口不会扩大任何成员权限。

### Negative

- 新增两张表的读写路径、一个公开端点族与五项权限，`ROW_SECURITY_MODELS` 与权限清单都需要同步更新。
- 匿名访客会话仍需落到 `ExternalConversation.userId` / `botId`，该映射未定前相关路径必须 fail closed。
- 接管状态会让 `ExternalConversation` 增加「谁在回」的语义，UI 与路由都必须读同一字段，避免双写。
- Widget 公开端点扩大攻击面，必须依赖限流、body 上限与 origin 精确匹配共同兜底。

### Risks and Mitigations

| 风险 | 缓解 |
| --- | --- |
| 并发接管双写 | 条件 UPDATE + 守卫 `takeover_user_id`；失败方 409 |
| CORS 被误当授权 | 服务端二次校验 allowlist 与会话归属；CORS 只回显精确 origin |
| postMessage 被恶意父页面伪造 | 全串 origin 比较 + `event.source` 校验 |
| 访客 token 跨连接复用 | token 作用域绑定 `connectionId`，哈希比对，过期即拒 |
| 接管期间 Bot 仍回复 | 执行前读 `takeoverStatus`，非 `bot_active` 直接短路 |

## Open items

- 匿名访客会话的 `ExternalConversation.userId` / `botId` 取值：映射评审通过前 fail closed，不得借用 Space 管理员或 Bot owner 身份。
- 默认角色到五个权限的初始映射（是否给普通成员 `conversation.read`）。
- `takeoverExpiresAt` 的默认时长与超时是否自动回到 `bot_active` 还是转 `waiting_human`。
- widget 访客附属能力（附件、多语言、访客主动结束会话）是否进入 Phase 2。
- 现有 Web App 复用该后端时是否需要独立的「以成员身份参与的访客会话」入口。

## References

- `packages/db/prisma/schema.prisma:2993-3017`（`ExternalConversation`）
- `packages/db/prisma/schema.prisma:3391-3411`（`MessagingInstallation`）
- `packages/db/prisma/schema.prisma:1003-1030`（`AuditEvent`）
- `packages/db/src/database/row-security.ts:177-180`
- `packages/contracts/src/authorization/authorization.ts:12-55`
- `packages/db/src/authorization/context.ts`、`packages/db/src/authorization/subject.ts`
- `apps/api/src/routes/messaging.ts:20-314`
- `apps/api/src/messaging/messaging-webhook.ts:4-22`
- `packages/adapters/src/messaging/chat-sdk-surface.ts:71,83-184,494-592`
- `packages/adapters/src/messaging/messaging-delivery.ts:196`

# ADR：Web Widget 访客身份与消息归属

- **状态**：Proposed（等待确认后实施）
- **日期**：2026-12-01
- **范围**：V8 Task 2（Web Widget）与 V8 Task 4（ExternalIdentity 信任分级）的共享部分
- **关联**：[adr-channel-gateway-web-widget-and-takeover.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-channel-gateway-web-widget-and-takeover.md)、`.trae/specs/channel-gateway-v8/tasks.md`

## Context

Task 2 要求匿名访客能完成双向消息闭环，且**绝不映射为企业成员**。现有入站链路有两个硬性约束：

1. `messaging_identities.user_id` 非空（`packages/db/prisma/schema.prisma:2779`）。`settle-inbound.ts:215-220` 用 `identity.userId` 判断账号是否停用，`279-288` 又以它作为消息作者与附件归属（`238-247` 的 `artifactId` 查询按 `userId` 过滤）。
2. `external_conversations.user_id` 非空（`schema.prisma:3008`），表示该外部会话归属的内部用户。

因此「访客没有内部用户」这一事实无法被现有模型表达。若用安装者的 `userId` 代替，就等于把访客消息伪造成企业成员的消息，直接违反文档 §14「不默认将外部用户映射为企业成员」与 D-001 的身份分离要求。

## Decision

### 1. 身份三态

`messaging_identities` 增加 `trustLevel`，取值 `VERIFIED_MEMBER | EXTERNAL_GUEST | PLATFORM_ANONYMOUS`，默认 `VERIFIED_MEMBER`，迁移时全量回填。现有行都是经 link code 验证的，因此回填不改变行为。

### 2. 归属可为空

- `messaging_identities.user_id` 改为可空。
- `external_conversations.user_id` 改为可空。

两者都是「放宽」而非新增必填，旧版本代码只写非空值，读取路径看到 `null` 只可能来自新版写入，previous-release-safe。

### 3. 访客会话独立建模

新增 `ChannelVisitorSession`：`spaceId`、`connectionId`、`tokenHash`、`visitorHandleHash`、`externalConversationId`、`origin`、`expiresAt`、`lastSeenAt`。只存哈希，不存令牌明文。注册进 `ROW_SECURITY_MODELS`。

### 4. 访客路径与成员路径的分叉点

| 位置 | 成员路径 | 访客路径 |
|---|---|---|
| 身份解析 | `identity.userId` | `identity.trustLevel = EXTERNAL_GUEST`，`userId = null` |
| 停用检查 | `accountDeactivated(userId)` | 跳过；改为检查 `ChannelVisitorSession.expiresAt` |
| 消息作者 | `userId` | 访客身份标识（不落 `Member`） |
| 附件归属 | 按 `userId` 过滤 | 按 `identity.id` 过滤 |
| 工具集 | 现有权限判定 | 受限只读工具集，不解析任何组织权限 |

### 5. 权限

访客**永不**进入 `resolveAuthorizationContext` 的成员分支：没有 `Member` 行即没有组织权限，无需新增判定逻辑。这不是第二套权限引擎，而是「无成员身份 → 无权限」的既有语义。

## Consequences

**收益**
- 匿名访客不产生企业成员足迹，满足 D-001 的身份分离。
- 两条路径共用 `settle-inbound` 的其余逻辑（幂等、附件缺失回复、stop 处理），不复制代码。

**风险**

| 风险 | 处置 |
|---|---|
| 查询 `externalConversations` 时假设 `userId` 非空 | 实现前审计全部引用点，逐个显式处理 `null` |
| `settleMessage` 中用 `userId` 过滤 Artifact | 访客改为按 `identity.id` 过滤；成员路径不变 |
| 迁移放宽列后旧客户端读到 `null` | 旧代码只读自己写入的行，且这两列在客户端不下发硬约束 |
| 访客令牌泄漏 | 只存 `tokenHash`；绝对过期；单会话作用域 |

## Alternatives Considered

- **为每个访客创建 `User` 行**：会产生大量伪账号，且容易被误当成员；拒绝。
- **访客消息复用安装者 `userId`**：伪造成员身份，违反文档 §14；拒绝。
- **不落 `ExternalConversation`，另建访客会话表**：与现有会话、消息、出站链路完全脱节，等于第二套会话系统；拒绝。

## Migration

- additive：新增 `ChannelVisitorSession` 表、`trustLevel` 列（带默认值 + 回填）、两处列放宽。
- 无删列，无需 `-- deferred`。
- 回滚边界：应用回滚后新表被忽略，`trustLevel` 与可空列不影响旧代码运行；访客会话数据保留但不可用。

## 实施偏差（2026-12-01，实现 Task 2 时发现）

实现阶段发现两个事实，使前述「放宽两列」对本任务不再必要：

1. `messaging_identities.bot_id` 是 `@unique`，即「一个 bot 至多一条外部身份」。多访客必然冲突，因此访客**本来就不能**使用 `MessagingIdentity`。
2. `SendUserMessageInput.authorUserId` 已是可选，注释明确「当发送者不是已知用户时省略」；`userId` 表示会话归属人。因此访客消息可以 `authorUserId` 缺省，而 `userId` 取连接创建者，语义为「会话归属连接创建者」，不是「访客是这名成员」。

**结论**：Task 2 只新增 `channel_visitor_sessions`（纯增量），不做任何列放宽。访客身份只存在于该表；不产生 `MessagingIdentity`、不产生 `Member` 行、不解析任何组织权限。

`messaging_identities.user_id` 与 `external_conversations.user_id` 的可空化推迟到 Task 4：只有当需要表达「完全没有归属人的会话」时才需要，届时按本 ADR 原方案执行。

本次实际变更：`channel_visitor_sessions` 表（`spaceId`、`connectionId`、`tokenHash`、`visitorHandleHash`、`externalConversationId`、`origin`、`expiresAt`、`lastSeenAt`）+ RLS + 纯函数 `visitor-session.ts`（哈希、常量时间比较、origin 精确匹配、过期判定）。

## 实现补充（2026-12-01，Task 2 服务端与端点）

- **连接的 origin allowlist**：`messaging_installations` 增加 `widgetOrigins String[] @default([])`（纯增量，旧发布忽略）。空 allowlist 拒绝所有 origin，因此未配置的连接不会悄悄开放。
- **Origin 语义**：签发与后续每次读取/投递都要求 HTTP `Origin` 与该连接的 allowlist 项按 scheme + host + port 精确相等；token 与签发时的 origin 绑定，换 origin 即拒绝。CORS 只决定浏览器能否读到响应，所有拒绝都在服务端完成。
- **访客会话的落点**：每个访客会话有自己的 `ExternalConversation`（`externalKey = widget-visitor:<visitorHandleHash>`，`provider = web_widget`，`conversationId` = 会话 id）和自己的 `Thread`（`externalConversationId` 关联，无 `botId`，与 team chat 同构），首条消息时创建。消息 `userId` 取连接创建者（会话归属），`authorUserId` 缺省（访客不是作者），不产生 `MessagingIdentity` / `Member`。
- **幂等**：`ExternalMessage @@unique([externalConversationId, providerEventId])` + `sendUserMessage` 的 `claim` 在同一事务内认领；重复投递不产生第二个 Run。

## 实现补充之二（2026-12-01，Task 2 嵌入页与管理入口）

- **连接的创建与配置只有一个 RPC**：`messaging.installations.widget.get/set`（`{ botId }` / `{ botId, origins }`）。一条 widget 连接以 bot 为键（`provider = web_widget`，`workspaceId = botId`），因此同一 bot 不会出现两条；`origins` 为空即删除该行，等于关闭。归一化只保留 scheme + host + port 并去重，带凭据或非 http(s) 的值直接拒绝（`ClientError`，code `widget_settings_origin_invalid`）；上限 20 条（`WIDGET_MAX_ORIGINS`）。
- **授权由归属决定**：bot 必须属于调用者（`userId`）且在调用者当前 Space（`spaceId`），否则按 `NOT_FOUND` 拒绝；已存在的行若不是同 Space 同用户，也按 `NOT_FOUND` 拒绝而不接管。这与既有 `messaging.installations.remove` 的归属语义一致，未新增权限分支。
- **列放宽**：widget 连接没有厂商凭据，`messaging_installations.ciphertext` 由 `NOT NULL` 放宽为可空（普通迁移，正向安全：旧发布永远写非空值）。`MessagingInstallations.load` 对无凭据的行返回 `null`——没有可出示凭据的连接对厂商不可用；删除该行时跳过 secret 清理。
- **嵌入页的信任边界**：`embed.js` 运行在站点页面上，由它持有访客 token 并发出全部请求，因此每个请求携带的是访客浏览器的真实 `Origin`；iframe 只渲染，不持有 token、不访问 API（`connect-src 'none'`）。frame 用 `frame-ancestors <该连接 allowlist>` 限定可嵌入页面，连接不存在时返回 404。
- **同一标签页的会话续接**：`embed.js` 按连接把访客 token 存在该页面的 `sessionStorage` 中，刷新或重新打开聊天时把它作为 `Authorization` 发给 `POST …/session`，服务端据此续用同一会话。来源、连接归属和绝对过期仍由服务端校验；无法再用的 token 会换发新会话，而不是把过期错误显示给访客。
- **CORS 不是鉴权**：仅当连接 allowlist 含该 origin 时才回写 `Access-Control-Allow-Origin`（含预检），使页面能读到拒绝原因；所有拒绝仍在服务端判定。
- **回复不靠轮询**：`GET …/messages/stream` 是一次保持住的应答（SSE），订阅该访客自己 thread 的既有 fanout 话题 `thread:<id>`；提交即唤醒并重读，唤醒但无新内容不发空帧，25 秒无变化发心跳。fanout 不可用时退化为同一 25 秒唤醒后重读（与既有 `followIncomingCallSignals` 的兜底一致）。
- **仍未实现**：访客附件（Phase 2 明示推迟）、需要 PostgreSQL 的端到端集成测试（本阶段未新建本地测试库，相关用例标记 NOT RUN）。

## Open Items

- 迁移与实现前，必须先完成 `externalConversations.userId` 全部引用点的审计（预计集中在 messaging intake 与 web 端会话列表）。
- 本 ADR 只覆盖身份与归属；接管状态、widget origin allowlist 见前一份 ADR。

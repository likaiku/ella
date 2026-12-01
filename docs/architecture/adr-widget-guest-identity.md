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
- **仍未实现**：可嵌入 JS 片段与 iframe 页面、`frame-ancestors` CSP、`widgetOrigins` 的管理 RPC 与后台入口、访客附件、需要数据库的集成测试（本阶段未新建本地测试库）。

## Open Items

- 迁移与实现前，必须先完成 `externalConversations.userId` 全部引用点的审计（预计集中在 messaging intake 与 web 端会话列表）。
- 本 ADR 只覆盖身份与归属；接管状态、widget origin allowlist 见前一份 ADR。

# Channel Gateway V8 - Product Requirements Document

## Overview
- **Summary**: 让 Ella 中的 Agent 接入外部消息渠道，形成统一的企业 AI 客服与消息自动化平台：官方渠道双向消息闭环、Webhook 安全验签与幂等、渠道连接与身份映射、可版本化的路由策略、人工客服接管、可靠出站投递。
- **Purpose**: 把「外部用户在某渠道发消息 → 由正确的 Agent 在正确的上下文里回答 → 可靠投递回去 → 必要时转人工」变成一条可审计、可恢复、可隔离的产品能力，而不是每个渠道一套临时脚本。
- **Target Users**: 配置渠道连接的 Space 管理员；需要接管对话的客服人员；查看消息记录与投递状态的运营人员。

## Goals
- 至少一个官方渠道完成双向消息闭环（现有 Telegram / Slack / WhatsApp / Lark / Teams / Sendblue 已具备，V8 补齐管理面与缺口）。
- Webhook 验签、时间戳、防重放、消息 ID 幂等全部经测试覆盖；验签使用原始请求体。
- 重复消息不触发重复 Agent 执行（复用现有 `ExternalMessage` 唯一键 + client nonce）。
- 发送失败可重试、可查询投递状态、可定位失败原因。
- 人工接管期间不出现 Bot 与人工同时回复；接管有审计记录。
- 企业连接与消息数据严格 Space 隔离（RLS）。
- 凭证只经现有 Secret Broker / sealed `ciphertext` 使用，不落明文。

## Non-Goals
- 不新增第二套 Queue、Worker、Agent Runtime、Auth、Tool Gate 或 Secret Broker；Agent 执行仍走现有 Task → Run → Attempt → Pi Runtime。
- 不通过模拟登录、非官方协议或绕过平台风控接入渠道；只使用官方 Bot API / 官方商业消息接口。
- 不重写现有 Chat SDK 适配层（`ChatSdkMessagingSurface`）与出站 outbox（`MessagingOutbound`）。
- 不把外部用户 ID 当作企业成员身份；不新增「外部用户自动成为组织成员」的路径。
- 首期不实现全渠道多模态理解；仅接入受控 Storage + 授权处理服务，禁止 Agent 访问任意外部 URL。
- 不构建完整 BI/报表系统；仅提供消息量与响应时间的基础统计。

## Background & Context（V8.0 现状审计结论）

审计对象：`apps/api`、`packages/adapters`、`packages/db`、`apps/web`。结论：**V8 文档中约 60% 的能力已存在**，直接重建会与既有实现重复。以下是已存在与缺失的准确清单。

### 已存在（复用，不重建）

| 文档概念 | 仓库现有实现 | 位置 |
|---|---|---|
| Webhook 入口 | `/api/v1/messaging/webhook/:provider` + 兼容 `/api/v1/phone/webhook` | [messaging-webhook.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/messaging/messaging-webhook.ts#L4-L22) |
| 请求体大小限制 | `MESSAGING_WEBHOOK_MAX_BODY_BYTES = 256KB`，流式读取超限即断，返回 413 | [chat-sdk-surface.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts#L71) / [readBoundedText](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts#L770) |
| 签名校验 | 由 Chat SDK 各平台适配器负责，使用原始 body | [chat-sdk-surface.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts#L494-L543) |
| 防重放 / 幂等 | Chat SDK dedupe key + `chatDedupeKey` + `redeliveryKeys`；失败返回 500 让平台重投 | [chat-sdk-surface.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts#L527-L536) |
| 渠道适配器 | `MessagingSurface` 契约 + `MessagingPlatform` 平台钩子（telegram/slack/whatsapp/lark/teams/sendblue/photon） | [chat-sdk-surface.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts#L83-L184) |
| 统一入站消息 | `MessagingInboundMessage` / `MessagingInboundEvent`（`@ella/adapter-kit`） | [chat-sdk-surface.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts#L545-L592) |
| 外部会话 | `ExternalConversation`（含 `spaceId`、`[@@unique](provider, workspaceId, externalKey)`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2993-L3017) |
| 统一消息记录 | `ExternalMessage`（`providerEventId`、`runId`、status 状态机、`[@@unique](externalConversationId, providerEventId)`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L3019-L3048) |
| 出站可靠投递 | `MessagingOutbound`（`idempotencyKey @unique`、pending/retry/sent/failed、`claimedAt` 版本隔离、`providerHandle`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2844-L2869) |
| 发送失败分类 | `MessagingSendError { permanent, retryAfterMs }`，限流按 Retry-After 退避 | [chat-sdk-surface.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts#L810-L833) |
| 投递服务 | `MessagingDelivery`、`applyMessagingOutboundStatus` | [messaging-delivery.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/messaging-delivery.ts#L196) |
| 渠道安装 | `MessagingInstallation`（`ciphertext` sealed、`[@@unique](provider, workspaceId)`）+ 安装会话 | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L3391-L3425) |
| 身份映射 | `MessagingIdentity`（`[@@unique](provider, address)`、`verifiedAt`、`botId`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2770-L2796) |
| 管理 RPC | `installations.list/start/complete/remove`、`status`、`link.start`、`identities.setBot/unlink`、`channels.list/respond/leave`、`connections.list/respond/revoke` | [messaging.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/routes/messaging.ts#L20-L314) |
| 管理 UI | `MessagingSettingsPanel`、`ExternalConversationSettings` | [MessagingSettingsPanel.tsx](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/settings/MessagingSettingsPanel.tsx) |
| RLS | `MessagingIdentity`、`MessagingInstallation`、`MessagingOutbound`、`ExternalConversation`、`ExternalMessage` 等已注册 | [row-security.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/database/row-security.ts#L104-L182) |

### 缺失（V8 必须实现）

- **G1 Web Chat Widget 渠道**：全仓无 `WEB_WIDGET` 或可嵌入聊天入口，文档渠道优先级第 1 项完全缺失。
- **G2 外部身份信任分级**：`MessagingIdentity.userId` 为必填，意味着所有外部发送者都被绑定到内部用户；无「未认证访客 / 平台临时身份」模型，无法表达文档 §3 的三分法与 §14「不默认映射为企业成员」。
- **G3 人工客服接管**：无渠道会话接管状态机（`BOT_ACTIVE/WAITING_HUMAN/HUMAN_ACTIVE/BOT_RESUMING/CLOSED`）、无接管审计、无「Bot 与人工不同时回复」的互斥保证。现有 `takeover` 均属桌面/电脑接管与 Run 接管卡，语义无关。
- **G4 可版本化路由策略**：现只有 `MessagingInstallation.botId` 固定绑定 + 会话级 `teamChatRules`/`automatedSenderPolicies`；无优先级、启停、版本记录、业务时段、无匹配转人工的策略对象。
- **G5 连接健康检查与失败消息重试 API**：无 `verifyConnection()` 健康探测、无「查询投递状态」/「重发失败消息」的管理 RPC。
- **G6 附件安全扫描**：附件经 `fetch` 进入受控存储，但无恶意内容扫描环节（文档 §14 要求）。

### 复用映射（文档对象 → 现有模型）

| 文档对象 | 采用方案 |
|---|---|
| `ChannelProvider` | 复用 `@ella/adapter-kit` 的 provider 描述符与 `MessagingPlatformDescriptor.capabilities`，不新建注册表 |
| `ChannelConnection` | 复用 `MessagingInstallation`，**新增** `name`、`status`、`connectionRef`、`createdByUserId` 派生字段（additive） |
| `ChannelBinding` | 复用 `MessagingInstallation.botId` + 新增路由策略引用 |
| `ExternalIdentity` | 复用 `MessagingIdentity`，**新增** `trustLevel`（`VERIFIED_MEMBER` / `EXTERNAL_GUEST` / `PLATFORM_ANONYMOUS`），并把 `userId` 改为可空 |
| `ChannelConversation` | 复用 `ExternalConversation`，**新增** `takeoverStatus` 等接管字段 |
| `ChannelMessage` | 复用 `ExternalMessage` + 现有 `Message` 镜像，不新建消息表 |
| `NormalizedMessage` | 复用 `MessagingInboundMessage`，缺字段以 additive 方式补齐 |

## Functional Requirements

- **FR-1 Normalized Message & Adapter 契约**：在 `@ella/adapter-kit` 确立 provider-neutral 契约：`verifyWebhook({ headers, rawBody, connectionRef })`、`normalizeInbound(payload)`、`sendMessage(input)`、`verifyConnection()`。现有 Chat SDK 适配层实现该契约，核心路由不依赖具体渠道 SDK。
- **FR-2 Web Widget 渠道**：新增 `WEB_WIDGET` 渠道：独立 JS Snippet + iframe 内嵌、服务端签发匿名 Visitor Session、域名白名单、postMessage Origin 严格校验、与现有 outbox 共用出站路径。CORS 不作为鉴权机制。访客身份为 `EXTERNAL_GUEST`，绝不映射为企业成员（D-001）。
- **FR-3 Webhook 安全**：验签使用原始请求体；时间戳窗口校验；重放防护；消息 ID 幂等；请求体大小限制（已存在）；按渠道配置的频率限制；错误响应规范；连接级隔离（一个连接被攻破不影响其他连接）。
- **FR-4 连接管理**：创建 / 更新 / 删除连接，查询健康状态（`verifyConnection` 结果持久化），绑定 Agent，凭证只存 `connectionRef` / sealed `ciphertext`。
- **FR-5 身份映射与信任分级**：`trustLevel` 三态；只有 `VERIFIED_MEMBER` 可关联内部用户与组织权限；`EXTERNAL_GUEST` / `PLATFORM_ANONYMOUS` 走受限工具集与脱敏上下文。
- **FR-6 路由策略**：策略对象含优先级、启停、版本记录；支持固定 Agent、按连接、按关键词/意图、业务时段、人工接管状态、默认 Agent、无匹配转人工或兜底消息；改动产生新版本。
- **FR-7 Agent Runtime 集成**：入站消息经现有 `ExternalMessage` → Task → Run → Attempt 执行；复用 Run Policy、Tool Gate、配额；不绕过任何现有授权。
- **FR-8 出站可靠投递**：复用 `MessagingOutbound` + Graphile Worker 备份任务；幂等、重试、发送超时、失败归类、限流退避；新增投递状态查询与失败重发 RPC。不把「发送成功」表述为「用户已读」。
- **FR-9 人工接管**：会话级状态机 `BOT_ACTIVE / WAITING_HUMAN / HUMAN_ACTIVE / BOT_RESUMING / CLOSED`，由服务端 Domain Service 控制迁移；同一会话同一时刻只有一个有效接管负责人（原子或并发冲突保护）；接管期间 Bot 停止自动回复；结束接管可附带上下文摘要交还 Agent；接管与释放写审计。授权复用现有 Space Member/Role/Permission，新增 `conversation.read` / `conversation.takeover` / `conversation.transfer` / `conversation.release` / `conversation.manage`（D-002）。
- **FR-10 会话管理**：新会话创建、外部会话绑定、超时、关闭、多轮上下文、身份映射、会话转移。外部会话 ID 不作为内部 Conversation ID（现有 `ExternalConversation.externalKey` + 内部 `conversationId` 已满足）。
- **FR-11 多模态（受控）**：附件先进受控 Storage，经授权处理服务读取；禁止 Agent 访问任意外部 URL；附件扫描（G6）在进入上下文前完成。
- **FR-12 管理后台**：连接列表/新建/凭证配置/Webhook 说明/Agent 绑定/路由规则编辑/消息记录/会话管理/接管工作台/失败重试/健康状态/基础统计。复用现有 `MessagingSettingsPanel` 扩展，不新建平行设置页。

## Non-Functional Requirements
- **NFR-1 Isolation**：所有新增列/表显式含 `spaceId` 并注册 RLS；跨 Space 负向 PostgreSQL 测试。
- **NFR-2 Secrets**：不记录明文渠道 Token；`connectionRef` 只存引用；新增 sealed 列须登记 `packages/adapters/src/secrets/secret-holder-columns.json`。
- **NFR-3 Idempotency**：重复 webhook 不重复执行 Agent；重复发送不重复投递；状态迁移幂等。
- **NFR-4 Compatibility**：迁移 additive 且 previous-release-safe；删除列用 `-- deferred`。
- **NFR-5 No Polling**：客户端不轮询；写入提交后经现有 realtime fanout 发无内容窄信号，客户端按既有授权 RPC 重读。
- **NFR-6 Shared Primitives**：重试/超时用 `@ella/core` 的 `retry`/`deadlineSignal`/`parseRetryAfter`；跨进程长工作用 `withLease`；禁止手写 lease/claim/attempt/fence 列。
- **NFR-7 Vendor Neutrality**：渠道名只出现在 adapters 与 catalog 中；核心路由不 branch 于 provider id。

## Constraints
- **Technical**：不新增第二套 Runtime/Queue/Auth/Tool Gate/Secret；仅官方 API；`pnpm checks` 必须通过（含 `import-boundaries`、`no-vendor-names-outside-adapters`、`no-hand-rolled-leases`）。
- **Working Tree**：不触碰未提交的 V7 Agent 与无关 BEUI/UI 改动；不暂存无关文件；不提交。
- **Docs**：不编辑 `CHANGELOG.md`。

## Decisions（2026-12-01 已决策）

依据用户 V8/V9/V6/Remote Execution 架构决策记录与 ADR：
- **D-001（原 OQ-1，已决策）**：Web Widget 采用**独立 JS Snippet + iframe**。可嵌入企业自有网站；Widget iframe 与企业站点 UI 隔离；经 Channel Gateway 接入；服务端签发匿名 Visitor Session；支持域名白名单；严格校验 postMessage Origin；**CORS 不作为鉴权机制**；访客只能访问自身会话；企业身份、访客身份、Agent 执行身份必须分离；现有 Web App 可复用同一套消息后端，但不得建立第二套会话执行系统。详见 [adr-channel-gateway-web-widget-and-takeover.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-channel-gateway-web-widget-and-takeover.md)。
- **D-002（原 OQ-2，已决策）**：人工接管**复用现有 Space Member / Role / Permission**，新增客服能力权限 `conversation.read`、`conversation.takeover`、`conversation.transfer`、`conversation.release`、`conversation.manage`。同一会话同一时刻只有一个有效接管负责人；接管与转交必须原子化或具备并发冲突保护；接管期间暂停自动回复；释放后恢复 Agent；权限变更即时生效；全部操作写审计。第一阶段不新增独立客服组身份模型。
- **OQ-3（仍未决）**：路由策略的「关键词/意图」首期是否允许 LLM 判定（成本与延迟）还是仅确定性关键词匹配？默认仅确定性匹配，不阻塞 Task 5。

## Acceptance Criteria
- **AC-1** 至少一个官方渠道双向闭环（现有渠道 + 新增管理面）。
- **AC-2** Webhook 验签与防重放测试通过（含伪造签名、过期时间戳、重放同一消息）。
- **AC-3** 重复消息不触发重复 Agent 执行（`ExternalMessage` 唯一键 + nonce 双重防护测试）。
- **AC-4** 发送失败可重试且不重复投递（outbox 幂等测试）。
- **AC-5** 人工接管期间 Bot 不自动回复（状态机 + 并发回复互斥测试）。
- **AC-6** 企业连接与消息数据严格 Space 隔离（RLS 负向测试）。
- **AC-7** 凭证只经 Secret Broker / sealed 字段使用（无明文断言）。

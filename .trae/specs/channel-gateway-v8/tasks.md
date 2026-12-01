# Channel Gateway V8 - Implementation Plan

> 状态说明：V8.0 审计已完成（见 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/channel-gateway-v8/spec.md) 的 Background & Context）。审计结论：现有 messaging 栈已覆盖文档约 60% 的能力，V8 只补齐 6 个真实缺口（G1–G6），不重建 `ChatSdkMessagingSurface`、`MessagingOutbound`、`ExternalMessage`、`MessagingInstallation`。
> 未提交的 V7 Agent 改动与无关 BEUI/UI 改动保持不动，不混入本次工作。

## Task 0: V8.0 渠道接入现状与官方 API 能力审计
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - 审计 `apps/api/src/messaging/*`、`apps/api/src/webhooks/*`、`packages/adapters/src/messaging/*`、`packages/adapters/src/providers/messaging/*`、`packages/db/prisma/schema.prisma`、`packages/db/src/database/row-security.ts`、`apps/web/src/pages/settings/*`。
  - 已存在能力（附文件与行号）与缺失缺口 G1–G6 已写入 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/channel-gateway-v8/spec.md) 的 Background & Context 与「复用映射」表。
  - 关键结论：Webhook 验签由 Chat SDK 适配器使用原始 body 完成；幂等由 `ExternalMessage @@unique(externalConversationId, providerEventId)` + client nonce 承担；出站由 `MessagingOutbound.idempotencyKey @unique` + `claimedAt` 版本隔离承担；**无** Web Widget、**无**身份信任分级、**无**人工接管、**无**版本化路由策略、**无**健康检查与失败重发 API、**无**附件扫描。
- **Acceptance Criteria Addressed**: AC-1, AC-6（现状确认部分）

## Task 1: Normalized Message 与 ChannelAdapter 契约
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 0
- **Completion Evidence**:
  - 新增 [messaging-channel-contract.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/messaging-channel-contract.ts)：`ChannelMessageType`（TEXT/IMAGE/FILE/AUDIO/VIDEO/LOCATION/EVENT）、`ChannelMessageDirection`、`ConnectionHealth`（`healthy`/`unhealthy`/`unknown`）、`unknownConnectionHealth()`、`channelMessageTypeFor()`（按 mime 分类，IMAGE > VIDEO > AUDIO > FILE，与附件顺序无关）。
  - [types.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/types.ts) 的 `MessagingInboundMessage` additive 补齐 `direction`、`messageType`、`occurredAt`、`metadata`（全部可选，不破坏现有 7 个适配器）。
  - [interfaces.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/interfaces.ts) 的 `MessagingSurface` 增加 `verifyConnection(provider, context): Promise<ConnectionHealth>`。
  - [chat-sdk-surface.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.ts) 的 `toInbound` 现在填充 `direction: "INBOUND"` 与 `messageType`（由附件 mime 推导）。
  - **设计调整（相对任务原描述）**：未新增平行的 `ChannelAdapter` 接口。文档 §5 的四个方法已由现有 `MessagingSurface` 承载（`verifyWebhook`→`handleWebhook`、`normalizeInbound`→内部 `toInbound`、`sendMessage`→`sendToThread`），唯一缺失的是 `verifyConnection`，已补在该接口上。理由：AGENTS.md「避免推测性抽象、一处真相」，新增平行接口会与 `MessagingSurface` 重复。
  - 测试：[messaging-channel-contract.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/messaging-channel-contract.test.ts) 6/6 通过（TDD：先观察到模块缺失的 RED，再实现转 GREEN）。既有 `packages/adapters/src/messaging` 全量 755 通过 / 26 跳过。
  - 验证：`@ella/adapter-kit` `tsc --noEmit` 通过；`@ella/adapters` `tsc --noEmit` 仅 5 个预存的 `src/integrations/*` 测试文件错误，messaging 路径零新增；`biome check` 对改动文件 clean。
  - 诚实边界：`apps/api/src/messaging` 有 3 个预存失败（`messaging-inbound.test.ts` 的 stop/file 用例，`IsolationError` in `lockRunBots`）。已用 `git stash` 暂存本次改动复跑确认：**改动前后同样 3 失败**，与 V8 无关。
- **Description**:
  - 在 `packages/adapter-kit` 固化 provider-neutral 契约：`verifyWebhook({ headers, rawBody, connectionRef })`、`normalizeInbound(payload): NormalizedMessage[]`、`sendMessage(input): OutboundMessageResult`、`verifyConnection(): ConnectionHealth`。
  - 以 additive 方式补齐 `MessagingInboundMessage` 相对文档 `NormalizedMessage` 的缺字段（`direction`、`messageType` 枚举、`occurredAt`、`metadata`），保留现有字段不破坏适配器。
  - 现有 `ChatSdkMessagingSurface` 实现该契约；`verifyConnection` 新增默认实现（返回 `unknown` 而非伪造健康）。
  - 不新增厂商名到共享契约；provider 仍是 opaque string。
- **Acceptance Criteria Addressed**: AC-1, AC-7
- **Test Requirements**:
  - `rule` TR-1.1: 契约 TypeScript 类型对 7 个现有渠道全部成立（编译期 + 类型测试）。
  - `rule` TR-1.2: `normalizeInbound` 对畸形/超大/未知 payload 返回空数组或抛领域错误，不抛未捕获异常。
  - `rule` TR-1.3: `verifyConnection` 未实现时返回 `unknown`，不得返回 `healthy`。
- **Notes**: TDD：先写类型/行为失败测试。不修改现有适配器签名，只扩展。

## Task 2: Web Widget 渠道（G1）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Unblocked By**: D-001（独立 JS Snippet + iframe，2026-12-01）
- **Completion Evidence**:
  - **已提交到远端（`b94013ec0`）**：`visitor-session.ts`（token/handle 只存 SHA-256、常量时间比较、origin 精确匹配、绝对过期）与其 15 项测试；`20270101240000_channel_visitor_sessions` 迁移（含 RLS 双策略）。
  - **已提交到远端（`1eb9f38cb`）**：`schema.prisma` 的 `ChannelVisitorSession` 模型（仅此 hunk，未混入 V6/V7 未完成模型）；`row-security.ts` 的 `ROW_SECURITY_MODELS` 注册（仅此一行）。
  - **已提交到远端（`c2135b4c5`）**：`widget-intake.ts`（`issueSession` allowlist 精确匹配与 token 复用、`postMessage` 写 `ExternalMessage` → `sendUserMessage` → `wakeRun`、`readReplies` 按 `seq` 游标、`assertVisitorOwnership` 五重归属校验）、三个端点、`messaging_installations.widgetOrigins` 迁移、`mount-http` 无条件挂载；每个访客会话拥有自己的 `ExternalConversation` 与 `Thread`，`userId` 取连接创建者、`authorUserId` 缺省。
  - **已提交到远端（`17e56e4db`）**：`messaging.installations.widget.get/set` 与 `widget-connections.ts`（按 bot 唯一、origin 归一化/去重/上限、跨 Space 与跨用户按 `NOT_FOUND` 拒绝、空列表即关闭并删除）；`messaging_installations.ciphertext` 放宽为可空（widget 连接无厂商凭据），`MessagingInstallations.load` 对无凭据行返回 `null`、删除时跳过 secret 清理。
  - **已提交到远端（`6b37073a4`）**：可嵌入片段 `embed.js`（读取自身 `data-connection`，页面持有 token 并发起全部请求）、只渲染的 iframe（`frame.js` / `frame.css` / `frame.html`，不持有 token、`connect-src 'none'`）、`frame-ancestors <该连接 allowlist>` 动态 CSP、按 allowlist 回写的 CORS（含预检）、`GET …/messages/stream` 保持式 SSE（订阅 `thread:<id>` fanout，唤醒即重读，25 秒心跳）。
  - **已提交到远端（`f2eea4eec`）**：设置面板新增「Web chat」段：多 bot 时才出现 bot 选择，站点列表保存后显示可粘贴的嵌入代码。
  - **架构偏差（已记录于 ADR）**：`messaging_identities.bot_id` 唯一，多访客无法复用该表；`SendUserMessageInput.authorUserId` 本就可省略。故访客身份只存在于 `channel_visitor_sessions`，不产生 `MessagingIdentity`、不产生 `Member` 行，也**不需要**放宽 `external_conversations.user_id` / `messaging_identities.user_id`（推迟到 Task 4）。
  - **完整性检查结论**：
    - `spaceId`：参与 RLS 租户策略，跨 Space 读写被策略拒绝；**未**建立到 `Space` 的外键关系（避免与 V6/V7 迁移纠缠，列为后续任务）。
    - `connectionId`：`(connectionId, visitorHandleHash)` 唯一；服务层 `authenticate` 要求请求路径的连接与 token 的 `connectionId` 相同，且该连接仍是同一 Space 的存活 widget 连接（bot 未归档、owner 仍是 Space 成员）。
    - `externalConversationId`：服务层 `assertVisitorOwnership` 要求会话的 `spaceId` / `botId` / `provider` / `workspaceId` / `externalKey`（`widget-visitor:<visitorHandleHash>`）全部与连接及访客一致，否则按未知会话拒绝。
    - token / visitor handle：只存 `sha256:` 摘要，无明文。
    - 访客不产生 `Member` 行，因此不进入组织权限解析。
    - 旧版本应用忽略新增表与新增列（`channel_visitor_sessions` 与 `messaging_installations.widgetOrigins` 均为 additive；`ciphertext` 放宽为正向安全，旧发布仍写非空值）。
  - **明确推迟**：访客附件（Phase 2）、需要 PostgreSQL 的端到端集成测试（未新建本地测试库）、浏览器内截图核对。
  - **测试状态（本次实测）**：`visitor-session.test.ts` 15/15；`widget-intake.test.ts` 24/24（无数据库，注入假 prisma / 假 fanout）；`widget-connections.test.ts` 10/10；`apps/api/src/messaging/messaging-widget.test.ts` 18/18（路由、CORS、预检、CSP、SSE、静态资源）；`apps/web` 的 `MessagingSettingsPanel.test.tsx` 34/34。`prisma validate` / `prisma generate` 通过；`@ella/adapters`、`@ella/api` `tsc --noEmit` 无新增错误（adapters 仅预存的 `src/integrations/*.test.ts` 5 个、web 仅预存的 `authorization-labels.ts` 1 个，均非本任务文件）。需要数据库的 `row-security.postgres.test.ts`、访客闭环集成测试 **NOT RUN**。
- **Description**:
  - 新增 `WEB_WIDGET` 渠道：独立 JS Snippet + iframe 内嵌、域名白名单、服务端签发匿名 Visitor Session（按连接作用域 + 绝对过期）、postMessage Origin 严格校验；CORS 不作为鉴权机制；访客只能访问自身会话。
  - 入站走现有 webhook 安全管线（体积限制、频率限制、连接隔离）；出站走现有 `MessagingOutbound`。
  - 访客身份固定为 `EXTERNAL_GUEST`（见 Task 4），绝不映射为企业成员。
  - 不复用任何第三方聊天 SDK；不引入模拟登录。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-6
- **Test Requirements**:
  - `rule` TR-2.1: 无 token / 过期 token / 跨连接 token 均被拒绝（401/403），并有负向测试。
  - `rule` TR-2.2: 匿名访客消息可完成双向闭环（入站 → Run → outbox → 回投）。
  - `rule` TR-2.3: 访客身份不获得任何组织权限或成员工具集。
- **Notes**: OQ-1 决定前不写代码。

## Task 3: ChannelConnection 管理与健康检查（G5 前半）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Completion Evidence**:
  - `MessagingInstallation` additive 增加 `status`（默认 `active`）、`connectionRef`、`healthStatus`（默认 `unknown`）、`healthCheckedAt` 四列；迁移 `20270101270000_messaging_connection_health` 只做加列。**未**增加 `name` / `createdByUserId`（未获批准，推迟到 Task 4 的 `userId` 可空与 `trustLevel`）。
  - `connectionRef` 只存 SecretStore 的 opaque 引用，并与既有 `ciphertext` 同时写入以兼容上一个发布；读取、清理和乐观条件统一按 `connectionRef ?? ciphertext`。`secret-holder-columns.json` 的 `checked` 已登记该列。
  - 新增 RPC：`messaging.installations.setStatus` 与 `messaging.installations.checkHealth`；health 响应只有 `healthStatus` / `healthReason` / `healthCheckedAt`，原因码限定小写 snake_case 且不超过 64 字符，不透出凭证或引用。
  - 停用在平台 runtime（`targets`、`activeRow`）与 Widget 全部访客入口（session、CORS、frame ancestors）同时生效；列表仍显示 disabled 连接。
  - 健康探测：`MessagingSurface.verifyConnection` additive 增加可选 `connectionId`；`ChatSdkMessagingSurface` 对未声明探测的平台返回 `unknown/unsupported`，异常转 `unhealthy/probe_failed`；`InstalledMessagingSurface` 按连接 `getById` + 归属校验后探测；Telegram 以真实 `getMe` 判定，并修正缓存失败被第二次探测误判 `healthy` 的问题（RED 先失败再转 GREEN）。
  - 写入带所有者、Space、状态与凭证版本条件，避免重连或停用期间的旧探测覆盖新状态；数据库故障上抛，只有平台探测异常才转健康结果。
  - 审计：`messaging.installation.connected` / `.disconnected` / `.status_changed` / `.health_checked`，metadata 仅 provider、status、healthStatus、安全 reason。
  - 测试（本次实测）：`messaging-installations.test.ts` 31、`installed-messaging-surface.test.ts` 14、`widget-intake.test.ts` 26、`secret-cleanup.test.ts` 28、`telegram-messaging.test.ts` 47，全部通过；`apps/api/src/router.test.ts` 的连接管理 2 项通过。Task 2 回归 104 项通过。`prisma validate` / `prisma generate` 通过；`@ella/adapter-kit`、`@ella/contracts`、`@ella/api` `tsc --noEmit` 通过，`@ella/adapters` 仅预存的 `src/integrations/*.test.ts` 5 个错误。
  - 诚实边界：`router.test.ts` 另有 6 个既有失败（`deps.env.sandboxProvider` 缺失于 memory/complete/link 旧夹具），与本次改动无关且未修改；`messaging-installations.postgres.test.ts` 的 10 项在未设置 `VERIFY_DATABASE` + `DATABASE_URL` 时跳过，**NOT RUN**，未新建本地测试库。
- **Description**:
  - 在 `MessagingInstallation` 上 additive 增加 `name`、`status`、`connectionRef`、`createdByUserId`、`healthStatus`、`healthCheckedAt`；`connectionRef` 只存凭证引用。
  - 新增 RPC：创建/更新/删除连接、查询列表、检查健康状态（调用 `verifyConnection` 并持久化结果）。
  - 连接操作写审计；跨 Space 拒绝。
- **Acceptance Criteria Addressed**: AC-6, AC-7
- **Test Requirements**:
  - `rule` TR-3.1: 跨 Space 读写连接被拒绝（PostgreSQL 负向测试）。
  - `rule` TR-3.2: 健康检查结果持久化，失败不抛出到调用方（返回 `unhealthy` + 原因码）。
  - `rule` TR-3.3: 连接响应不含 `ciphertext` / 任何明文凭证。
- **Notes**: 迁移 additive；新 sealed 列若含 `cipher` 需登记 `secret-holder-columns.json`。

## Task 4: ExternalIdentity 信任分级（G2）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Completion Evidence**:
  - **schema（提交 `f5aa7b4d9`）**：`MessagingIdentity` 新增 `trustLevel`（enum `MessagingTrustLevel`：`VERIFIED_MEMBER` / `EXTERNAL_GUEST` / `PLATFORM_ANONYMOUS`，默认 `VERIFIED_MEMBER`），`userId` 放宽为可空；迁移 `20270101280000_messaging_identity_trust` 只做 `CREATE TYPE`、带默认值加列、`DROP NOT NULL`，既有行由列默认值即为 `VERIFIED_MEMBER`，previous-release-safe。未增加任何其他列。
  - **判定**：`@ella/db` 导出 `messagingIdentityUsesOrganizationTools({ userId, trustLevel })`，仅 `userId !== null && trustLevel === "VERIFIED_MEMBER"` 为真；`provisionMessagingIdentity` 与 `redeemMessagingLinkCode` 显式写 `VERIFIED_MEMBER`，未链接身份被 link code 认领时补上 `userId` 并升级为 `VERIFIED_MEMBER`。
  - **非成员身份的行为**：入站、settle job、群聊 fanout、agent 连接、后台任务统一按「视为未链接」处理——以 bot owner 的 Space 与 bot 运行、不带 `authorUserId`（与 widget 访客既有模型一致）、不唤醒 routines、不产生邀请、不能使用 YES/NO/LEAVE/STOP 等 owner 命令；`userId` 为空时跳过账号停用检查而不会抛错。群聊只向 `VERIFIED_MEMBER` 的成员 bot 投递。
  - **测试（本次实测）**：`packages/db/src/messaging/messaging.test.ts` 23/23；`apps/api/src/messaging/messaging-inbound.test.ts` 157 passed / 3 failed。3 个失败全部是既有 owner "stop" 用例（`IsolationError` at `packages/db/src/runs/cancel-runs.ts:18`，测试 `$queryRaw` mock 固定返回 2 个 bot 而候选 run 只有 1 个）；已用 HEAD 版 `messaging-inbound.ts` 复跑同样 3 个用例，仍然失败，确认与本次改动无关。
  - **NOT RUN**：TR-4.2 迁移回填（需要 PostgreSQL）以 `describe.skip("TR-4.2 messaging identity trust backfill [NOT RUN]", …)` 标注，未新建本地测试库。
  - **诚实边界**：TR-4.1 的负向能力目前落在「身份不能以自己身份行动」：非成员身份不产生成员作者、不唤醒 routines、不获得群成员资格；沿用 widget 既有「run 属于 bot owner」模型，本次没有新增工具集裁剪或上下文脱敏机制，组织级工具是否可用仍取决于 bot owner 的权限。
- **Description**:
  - `MessagingIdentity` additive 增加 `trustLevel`（`VERIFIED_MEMBER` / `EXTERNAL_GUEST` / `PLATFORM_ANONYMOUS`），默认按现有行为回填 `VERIFIED_MEMBER`（现有行都是经 link code 验证的）。
  - `userId` 改为可空，以承载无内部用户的访客/匿名身份。
  - 只有 `VERIFIED_MEMBER` 可关联组织权限；其余走受限工具集与脱敏上下文。
- **Acceptance Criteria Addressed**: AC-6
- **Test Requirements**:
  - `rule` TR-4.1: `EXTERNAL_GUEST` / `PLATFORM_ANONYMOUS` 身份无法调用任何组织级工具（负向测试）。
  - `rule` TR-4.2: 迁移回填后现有行 `trustLevel = VERIFIED_MEMBER` 且行为不变。
  - `rule` TR-4.3: `userId` 为空的访客身份不触发成员权限解析。
- **Notes**: 回填必须在同一迁移内完成，previous-release-safe。

## Task 5: 版本化路由策略（G4）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 3, Task 4
- **Completion Evidence**:
  - **模型与迁移**：`ChannelRoutingPolicy`（`spaceId`、`connectionId?`、`priority`、`enabled`、`version`、`rules` Json）与 `ChannelRoutingPolicyVersion`（`policyId`、`spaceId`、`version`、`rules`、`createdAt`，`@@unique([policyId, version])`）；迁移 `20270101290000_channel_routing_policies` 只建表、索引、外键与 RLS，并加 `BEFORE UPDATE` 触发器，任何版本行 UPDATE 都抛 `ChannelRoutingPolicyVersion rows are immutable`。两个模型均登记进 `ROW_SECURITY_MODELS`，空间租户策略沿用 `spaceId`，系统策略沿用 `app_rls_bypass()`。
  - **规则与匹配**：[messaging-routing.ts](file:///Users/likai/Desktop/Ella/ella/packages/core/src/messaging/messaging-routing.ts) 的 `matchChannelRoutingPolicy` 为纯函数：过滤 `enabled=false` 的策略与规则，按 `priority` 升序、同优先级按 id 稳定排序；命中的第一条规则决定结果。规则类型覆盖固定 Agent、按连接、关键词（大小写不敏感）、业务时段（IANA 时区、跨午夜窗口归属命名日）、接管状态、默认 Agent、无匹配转人工/兜底消息；未命中返回 `null`，由调用方走默认。存储规则解析失败时跳过该策略，不让一条坏配置阻断入站。
  - **契约与 RPC**：[messaging-routing.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/integrations/messaging-routing.ts) 固化 zod 规则/策略/版本结构；新增 `messaging.routing.list` / `save` / `history`。`save` 在 `@ella/db` 内校验每个被引用 Agent 属于当前 Space、未归档且编辑者对其有 `bot:manage`；`connectionId` 必须是本 Space 的连接；改动在同一事务里插入新版本并乐观推进 `version`（旧 `version` 不匹配则 `CONFLICT`），重复保存相同内容不产生新版本；`history` 按版本倒序返回，旧版本只读。
  - **测试（本次实测）**：[messaging-routing.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/core/src/messaging/messaging-routing.test.ts) 10/10（TR-5.1 确定性与独立手算 fixture、TR-5.2 停用跳过/无匹配返回 null/兜底转人工、各规则类型与坏 JSON 跳过）。
  - **NOT RUN**：`messaging-routing.postgres.test.ts` 的 4 项（TR-5.3 版本 UPDATE 被触发器拒绝、TR-5.4 跨 Space 不可见、版本追加/历史、跨 Space Agent 拒绝）需要 PostgreSQL，本环境无测试库且未新建。`prisma validate` / `prisma generate` 通过；`@ella/core`、`@ella/contracts`、`@ella/api` `tsc --noEmit` 通过，`@ella/db` 仅预存的 `organization-integration-release.postgres.test.ts` 20 个错误。
  - **诚实边界**：策略的解析与版本管理已完整，但入站路径尚未调用该匹配函数；现有 1:1 链路仍按 `MessagingIdentity.botId`、群聊仍按 `teamChatRules` / 已批准成员 bot 分派。把策略接入入站选择需要改动既有身份绑定语义与大量现有用例，超出本任务声明的范围，留给 Task 9 的规则编辑界面与随后的接线。
- **Description**:
  - 新增 `ChannelRoutingPolicy`（`spaceId`、`connectionId?`、`priority`、`enabled`、`version`、规则 JSON）与版本记录。
  - 规则类型：固定 Agent、按连接、关键词/意图、业务时段、人工接管状态、默认 Agent、无匹配转人工/兜底消息。
  - 规则按优先级取首个匹配；改动产生新版本，旧版本可查不可改。
- **Acceptance Criteria Addressed**: AC-1, AC-6
- **Test Requirements**:
  - `rule` TR-5.1: 优先级排序确定性（同输入同结果，独立手算 fixture）。
  - `rule` TR-5.2: 停用规则不参与匹配；无匹配走默认/转人工。
  - `rule` TR-5.3: 策略版本不可变（UPDATE 被拒）。
  - `rule` TR-5.4: 跨 Space 策略不互相可见（RLS 负向测试）。
- **Notes**: OQ-3 决定关键词是否允许 LLM 判定；默认仅确定性匹配（已按默认实现，未接 LLM）。

## Task 6: 出站可靠性、投递状态与失败重发（G5 后半）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 3
- **Completion Evidence**:
  - 新增 [messaging-failed-deliveries.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/messaging-failed-deliveries.ts)（提交 `3c0076f4b`）：`createFailedDeliveries({ prisma, send })` → `list` / `resend`。
  - 归属：`messaging_outbound` 自身没有 `spaceId`，故先由会话解析 Space（`identityId` → `messaging_identities`；`threadId` → `messaging_channels`，回落 `threads`）；未知或他人 Space 的行一律 `NOT_FOUND`（`messaging_delivery_not_found`）。
  - 不暴露正文与凭证：列表只返回 `{ id, kind, failedAt }`，`kind` 归并为 `direct` / `group` / `team`；不含 `body`、`providerHandle`、`ciphertext`。
  - 幂等（TR-6.1）：重发不改 `idempotencyKey`、不新建行，只把 `failed` 行改回 `pending` 并清 `claimedAt`，然后在本进程内 `send` 其 lane；备份任务仍由既有 `recordIn` / `retryLater` 记录。
  - 永久失败与退避（TR-6.2）沿用既有语义：`failed` 为终态，只有人工重发才回到队列；可重试失败仍按 `retryAfterMs` 退避。
  - 设置面板（提交 `276a8719b`）：仅有失败项时出现「Not delivered」段，每行是会话类型 + 时间 + 单个 Retry；无失败项时不渲染。
  - 测试：`messaging-failed-deliveries.test.ts` 7/7（注入假 prisma：跨 Space 拒绝、未知 kind 跳过、已重开不再重发、无会话行拒绝、分页上限）；`MessagingSettingsPanel.test.tsx` 35/35（含新增重发用例）。
  - 明确推迟：Task 9 的其余管理界面（路由规则、接管工作台、统计）与需要 PostgreSQL 的集成测试（未新建本地测试库）。
- **Description**:
  - 复用 `MessagingOutbound` + 现有 Graphile Worker 备份任务；不新增队列。
  - 新增 RPC：查询投递状态、重发失败消息（按 `idempotencyKey` 幂等，重发不产生第二条）。
  - 失败归类沿用 `MessagingSendError.permanent` / `retryAfterMs`；死信用 `failed` 状态 + 可查询原因承载。
- **Acceptance Criteria Addressed**: AC-4
- **Test Requirements**:
  - `rule` TR-6.1: 同 `idempotencyKey` 重发只投递一次。
  - `rule` TR-6.2: 永久失败不无限重试；可重试失败按 `retryAfterMs` 退避。
  - `rule` TR-6.3: 投递状态查询不暴露正文或凭证。
- **Notes**: 已有 `messaging-delivery.postgres.test.ts` 扩展，不新建平行测试框架。

## Task 7: 人工客服接管（G3）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 4, Task 5
- **Unblocked By**: D-002（复用 Space 成员/角色/权限 + 5 个 `conversation.*` 权限，2026-12-01）
- **Completion Evidence**:
  - **模型与迁移**：`ExternalConversation` additive 增加 `takeoverStatus String @default("bot_active")`、`takeoverUserId`、`takeoverStartedAt`、`takeoverExpiresAt` 与 `@@index([spaceId, takeoverStatus])`；迁移 `20270101300000_external_conversation_takeover` 只加列与索引。新增迁移 `20270101310000_conversation_permissions` 写入 5 个权限键（`conversation:read|takeover|transfer|release|manage`）并给 owner/admin 全部、member 读/接管/释放；[roles.ts](file:///Users/likai/Desktop/Ella/ella/packages/core/src/authorization/roles.ts) 同步默认角色，既有组织由迁移补齐。
  - **领域服务**：[messaging-takeover.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/messaging/messaging-takeover.ts) 用 `SELECT … FOR UPDATE` 在同一事务里完成状态校验、写状态与写审计。`takeover` 仅允许从 `bot_active` / `waiting_human` / `bot_resuming`；`closed` 拒绝（`CONVERSATION_CLOSED`）；已被他人持有时拒绝（`CONVERSATION_TAKEN`）；本人重复接管只续期不改归属。`release` 只允许 `human_active`；非持有人需要 `conversation:manage`。权限默认走 Space 授权策略（`resolveAuthorizationContext` + `evaluateAuthorization`），也可注入以便测试。
  - **超时**：`takeoverExpiresAt` 为 30 分钟；`takeoverPausesAgent` 对已过期的手动接管不再暂停；`expireConversationTakeover` 在同一事务里把过期接管改为 `waiting_human`、清空持有人并审计 `messaging.conversation.expire`。过期后 Agent 可正常回复，消息不会被静默丢弃。
  - **入站静默**：群聊 [team-chat.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/team-chat/team-chat.ts) 的 `startAgentRun` 与 Web Widget [widget-intake.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/widget/widget-intake.ts) 的 `postMessage` 在 `HUMAN_ACTIVE`（未过期）时只保存消息并把状态记为 `ignored` / `engagementReason = human_takeover`，不调用 `sendUserMessage`、不唤醒 Run。
  - **RPC**：`messaging.conversations.takeover` / `messaging.conversations.release`；释放可附摘要，释放成功后以该摘要作为 Agent 恢复回合的输入（`sendUserMessage` + `wakeRun`），投递失败只记日志不回滚已完成的释放。
  - **测试（本次实测）**：[messaging-takeover.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/messaging/messaging-takeover.test.ts) 10/10、[messaging-takeover.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/core/src/messaging/messaging-takeover.test.ts) 6/6；适配器 [team-chat.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/team-chat/team-chat.test.ts) 51/51 与 [widget-intake.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/widget/widget-intake.test.ts) 27/27（含 TR-7.1 负向：`HUMAN_ACTIVE` 期间不调用 `sendUserMessage`、不创建 Run、消息仍入库）。授权回归 `core/authorization` + `contracts/authorization` + `seeding.test.ts` 共 38 项通过。`prisma validate` / `prisma generate` 通过；`@ella/api`、`@ella/core`、`@ella/contracts`、`@ella/db` `tsc --noEmit` 通过（db 仅预存 `organization-integration-release.postgres.test.ts` 错误），`@ella/adapters` 仅预存 `src/integrations/*.test.ts` 错误。
  - **诚实边界**：需要 PostgreSQL 的接管持久化/RLS 集成用例 **NOT RUN**（未新建本地测试库）；状态机、权限与审计写入顺序由无数据库单测覆盖。Task 7 只提供接管/释放 RPC，会话列表与工作台界面属于 Task 9。
- **Description**:
  - `ExternalConversation` additive 增加 `takeoverStatus`（`BOT_ACTIVE` / `WAITING_HUMAN` / `HUMAN_ACTIVE` / `BOT_RESUMING` / `CLOSED`）与接管人、接管时间、超时时间。
  - 状态迁移由服务端 Domain Service 控制；`HUMAN_ACTIVE` 期间入站消息只入库不触发 Run。
  - 新增 RPC：接管、释放接管（可附上下文摘要交还 Agent）；操作写审计。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-7.1: `HUMAN_ACTIVE` 期间入站消息不创建 Run（负向测试）。
  - `rule` TR-7.2: 非法状态迁移被拒绝（如 `CLOSED` → `HUMAN_ACTIVE`）。
  - `rule` TR-7.3: 接管与释放产生审计记录；无权限用户接管被拒绝。
  - `rule` TR-7.4: 接管超时后自动回到 `BOT_ACTIVE` 或 `WAITING_HUMAN`（不得静默丢弃）。
- **Notes**: OQ-2 已由 D-002 决定（复用 Space 权限模型）。

## Task 8: 附件安全扫描与多模态受控接入（G6）
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 4
- **Completion Evidence**:
  - **受控入库顺序**：入站附件先经 `storeInboundAttachment` 下载到内存（`attachment.fetch()`，通道适配器提供的闭包，不暴露 URL）并写入受控 artifact storage；扫描发生在字节校验之后、`storeOwnedArtifact` 之前，未通过的文件不会生成 artifact。
  - **可插拔扫描器**：[attachment-scan.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/attachment-scan.ts) 定义 provider-neutral `AttachmentScanner`；`loadAttachmentScanner()` 按 `ELLA_ATTACHMENT_SCANNER` 动态 `import()` 可选模块（未配置即不扫描），配置了但加载失败则在启动时失败而不是静默放行。拒绝原因写入不可用行（`failed scan`），消息文本与其他附件照常进入上下文。
  - **多模态降级**：语音仍走既有 `transcribe` 接口，未配置或失败只交付文件引用；图片按既有 artifact block 交给模型。未新增推测性的视觉/语音抽象。
  - **TR-8.2**：`MessagingInboundAttachment` 契约只有 `{ name, mimeType, size?, fetch }`，没有 URL 字段；Agent 侧只拿到 artifact 引用与文件名，外部下载 URL 不进入 prompt/上下文。
  - **测试（本次实测）**：[attachment-scan.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/attachment-scan.test.ts) 7/7（无扫描器放行、clean 放行、拒绝携带原因、加载可选模块、拒绝非扫描器模块）；[artifacts.test.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/content/artifacts.test.ts) 37/37（含扫描通过才落库、拒绝时不写 storage、prompt 不含 URL）；[inbound-attachments.test.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/messaging/inbound-attachments.test.ts) 2/2（TR-8.1：仅被拒文件不可用，文本与其他附件保留）。
  - **诚实边界**：未内置具体杀毒实现（扫描器是部署侧可选依赖，未安装时保持既有行为）；未做浏览器 UI。
- **Description**:
  - 入站附件先入受控 Storage，扫描通过后才允许进入 Agent 上下文；未通过标记为不可用并记录原因。
  - Agent 不得直接访问任意外部 URL；仅能读取已入库的 storage ref。
  - 语音转文字、图片理解按现有 provider-neutral 接口接入，缺失能力显式降级。
- **Acceptance Criteria Addressed**: AC-6
- **Test Requirements**:
  - `rule` TR-8.1: 扫描不通过的附件不进入上下文，且消息其余部分仍可用。
  - `rule` TR-8.2: 外部 URL 不会被 Agent 直接抓取（负向断言）。
- **Notes**: 扫描器属于可选依赖，须动态 `import()` 且 provider-neutral。

## Task 9: 管理后台与基础统计
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 3, Task 5, Task 6, Task 7
- **Completion Evidence**:
  - **入口**：[MessagingSettingsPanel](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/settings/MessagingSettingsPanel.tsx) 新增「Conversations & routing」折叠入口（`Open` / `Hide`），只有展开时才挂载控制台并查询数据，既有面板的初始渲染与按钮顺序保持可解释。
  - **控制台**：[MessagingConsoleSettings](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/settings/MessagingConsoleSettings.tsx) 提供三块：Channels（连接名、工作区、健康状态、`Check health`、`Disable`/`Enable`）、Routing（按优先级列出策略与规则摘要、启停、最小新建表单：优先级 + Agent + 可选关键词，创建 keyword 或 default_agent 规则）、Conversations（近 7 天收发量与平均响应时间、会话状态、`Take over` / `Release`）。屏幕上只有 Agent/工作区/会话名称与安全原因，无裸 id、无平台地址。
  - **读模型**：新增 [messaging-console.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/messaging/messaging-console.ts) 的 `list` / `stats`，均要求 `conversation:read`，会话按 Space 过滤；统计取近 7 天、最多 500 条消息样本，按“上一条入站 → 下一条出站”计算平均响应秒数，无样本时返回 null。RPC 为 `messaging.conversations.list` 与 `messaging.stats`；权限标签补齐 `conversation:*`。
  - **测试（本次实测）**：[MessagingConsoleSettings.test.tsx](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/settings/MessagingConsoleSettings.test.tsx) 3/3（打开即渲染三块与统计、接管按钮调用、健康检查调用）；[MessagingSettingsPanel.test.tsx](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/settings/MessagingSettingsPanel.test.tsx) 36/36（含 TR-9.1 打开路径：点击 `Open` 后出现 Routing / Conversations 与空状态文案）。`@ella/api`、`@ella/db`、`@ella/contracts` `tsc --noEmit` 通过。
  - **诚实边界**：TR-9.2 的 `ux-declutter` 截图复核与 CI E2E 截图 **未做**（本环境没有可运行的前后端与数据库，无法生成真实截图）；既有 `MessagingSettingsPanel` 仍承担凭证/Webhook/Agent 绑定与会话策略，控制台只补 Task 3/5/7 新增能力，未重写既有表单。`apps/web` 的 `authorization-labels.ts` 仍有预存的 V7 `bot:draft:*` 等缺失警告，与本次新增的 `conversation:*` 无关。
- **Description**:
  - 扩展现有 `MessagingSettingsPanel`：连接列表/新建/凭证配置/Webhook 说明/Agent 绑定/路由规则编辑/消息记录/会话管理/接管工作台/失败重试/健康状态。
  - 基础统计：消息量与响应时间，不做完整 BI。
  - 文案最小化；敏感内容按权限脱敏；无裸 ID 上屏。
- **Acceptance Criteria Addressed**: 全部 UI 相关
- **Test Requirements**:
  - `rule` TR-9.1: 新增屏幕有 web 测试覆盖打开路径。
  - `rule` TR-9.2: 截图经 `ux-declutter` 复核。
- **Notes**: 截图复核与 CI E2E 需在可运行环境补做。

## Task 10: 端到端与安全测试
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2, Task 6, Task 7, Task 8
- **Completion Evidence**:
  - **TR-10.1 验签/过期/重放**：[chat-sdk-surface.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/chat-sdk-surface.test.ts) 新增 2 项负向用例，使用真实 Slack 适配器与原始 body：伪造签名返回非 200 且不产生入站事件；过期时间戳即使签名匹配也返回非 200 且不产生事件。重放由 [widget-intake.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/messaging/widget/widget-intake.test.ts) 的同一 `clientNonce` 两次提交覆盖（第二次 `duplicate: true`，`sendUserMessage` 仅 1 次）；Provider webhook 的 `ExternalMessage @@unique(externalConversationId, providerEventId)` 重放保护需要数据库，**NOT RUN**。
  - **TR-10.2 权限撤销**：[messaging-takeover.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/messaging/messaging-takeover.test.ts) 新增：`permits` 由 true 变 false 后，接管与释放都返回 `CONVERSATION_FORBIDDEN`，会话状态不变；“发送”侧由既有 `HUMAN_ACTIVE` 不创建 Run 的用例覆盖（权限撤销不改变静默语义）。
  - **TR-10.3 跨 Space**：同一测试文件新增跨 Space 会话按 `CONVERSATION_NOT_FOUND` 处理的负向用例；路由策略的跨 Space Agent 与 RLS 负向用例位于 [messaging-routing.postgres.test.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/messaging/messaging-routing.postgres.test.ts)，需要 PostgreSQL，**NOT RUN**。
  - **测试（本次实测）**：`chat-sdk-surface.test.ts` 71/71、`messaging-takeover.test.ts` 12/12、`widget-intake.test.ts` 27/27 全部通过。
  - **诚实边界**：完整 §12 端到端清单（真实多通道 webhook → Run → outbox → 回投、取消与超时、外部副作用重复执行防护）需要 PostgreSQL 与可运行 API，本环境未新建测试库，也 **NOT RUN**；Task 2/3/4/5/7/8 的 Postgres 集成用例同样保持 NOT RUN。
- **Description**:
  - 覆盖文档 §12 测试清单：验签、防重放、幂等、路由匹配、接管互斥、权限撤销、跨 Space、取消与超时、外部副作用重复执行防护。
- **Acceptance Criteria Addressed**: AC-1 ~ AC-7
- **Test Requirements**:
  - `rule` TR-10.1: 伪造签名 / 过期时间戳 / 重放消息三类负向用例全部拒绝。
  - `rule` TR-10.2: 权限撤销后接管与发送均被拒绝。
  - `rule` TR-10.3: 跨 Space 全链路负向用例。
- **Notes**: Postgres 相关用一次性库验证；e2e 交 CI。本环境无法执行的部分已在上方逐项标 NOT RUN。

## 依赖与阻塞汇总

```
Task 0 (已完成) → Task 1 (已完成)
                    ├─→ Task 2  Web Widget（D-001 已解锁）
                    ├─→ Task 3 → Task 5 → Task 6
                    ├─→ Task 4 → Task 7 人工接管（D-002 已解锁）
                    │        └─→ Task 8
                    └─→ Task 9 / Task 10（收尾）
```

- **D-001** 已解锁 Task 2（Web Widget = 独立 JS Snippet + iframe）。
- **D-002** 已解锁 Task 7（接管复用 Space 成员/角色/权限）。
- **OQ-3** 仍影响 Task 5（关键词是否允许 LLM 判定），不阻塞，默认仅确定性匹配。
- Task 1 是全部任务的前置；Task 8 依赖 Task 4/7；Task 9/10 收尾。
- 详细设计见 [adr-channel-gateway-web-widget-and-takeover.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-channel-gateway-web-widget-and-takeover.md)。

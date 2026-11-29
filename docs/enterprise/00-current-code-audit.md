# Ella 企业级 AI Workforce Platform — Phase 0 现状审计

本文件对应《Ella 企业级 AI Workforce Platform 详细开发实施文档》第 21 节 Phase 0 与第 24 节源码定位清单。**本次只读取代码，不修改任何业务代码、Schema 或配置。**

| 项目 | 值 |
|---|---|
| 审计基线 | `d3a180a7c`（2026-11-25，`main`）；工作区存在与本审计无关的本地改动，审计以工作区当前状态为准 |
| 审计日期 | 2026-11-28 |
| 审计范围 | 仓库真实目录、Prisma Schema/迁移/RLS、认证、API、Worker、Agent Runtime、Tool、MCP/集成、Memory、Computer、Routine、Group、Pages、Audit、Billing、三端入口 |
| 方法 | 目录与依赖统计（`git`/`find`/`wc`）、源码逐段阅读、迁移 SQL 与 `scripts/checks` 对照 |
| 输出约束 | 不新增标识符；所有类/表/路由/函数名均来自现有源码；缺失项标注为“缺失”，不以设计文档中的建议名冒充现状 |

## 1. 审计口径与判定规则

四类判定沿用文档第 23 节：

- **已有**：模型、服务、路由、测试均存在，且行为可支撑企业版目标。
- **部分已有**：数据或能力存在，但缺少企业语义（角色/部门/审批/隔离维度/审计完整性）或只覆盖单端。
- **缺失**：仓库中不存在对应表、服务或路由。
- **冲突**：现有实现与企业目标直接矛盾，需要在 Phase 1 之前消除或明确降级。

判定以“服务端强制执行”为准。仅前端隐藏入口、或仅有字段而无策略执行，均记为“部分已有”。

## 2. 仓库基线与规模

- 包管理：`pnpm@12.18.0`（`package.json` `packageManager`），Turborepo；Node `^24.15.0 || >=26.0.0`。
- 工作区：`apps/{api,worker,web,mobile,desktop,www,e2e}`，`packages/{adapter-kit,adapters,auth,chat-ui,contracts,core,db,i18n,logging,memory,page-kit,testkit,ui-tokens,ui-web}`。
- 源码规模（`.ts/.tsx`，排除测试、`generated`、`dist`，单位：行）：

| 模块 | 行数 | 说明 |
|---|---:|---|
| `packages/adapters` | 169,838 | 运行时、Run、Tool、MCP、Provider、Computer、Messaging、Billing 适配层 |
| `apps/web` | 103,837 | Web 客户端（React 19 + Vite） |
| `apps/mobile` | 90,701 | Expo / React Native 客户端 |
| `apps/api` | 44,228 | Hono + oRPC 服务端 |
| `packages/core` | 30,020 | 纯领域原语与提示词 |
| `packages/testkit` | 29,566 | 测试/性能/E2E/评测工具 |
| `packages/db` | 22,547 | Prisma Client 扩展、仓库、RLS、迁移 |
| `packages/contracts` | 15,280 | oRPC 契约与共享类型 |
| `apps/desktop` | 14,864 | Electron 薄壳（加载 Web） |
| `packages/page-kit` | 9,142 | 页面/产物运行时 |
| `packages/ui-web` | 7,735 | shadcn/Base UI 组件 |
| `apps/worker` | 567 | Graphile Worker 宿主（注册在 adapters） |
| `packages/auth` | 4,742 | Better Auth 配置与身份辅助 |

- 关键依赖版本：`hono 4.13.17`、`@orpc/server 1.16.2`、`prisma/@prisma/client 7.10.1` + `@prisma/adapter-pg`、`better-auth 1.7.18`（`@better-auth/passkey`、`@better-auth/scim`、`@better-auth/expo`）、`graphile-worker 0.18.0`（位于 `packages/adapters`）、`zod 4.6.7`。

## 3. 真实目录树（模块粒度）

以下为实际存在的目录（省略 `node_modules`、`dist`、`generated`、`.turbo`）。

```text
apps/
  api/            src/{account,app,auth,billing,bots,calls,cli,computers,content,email,http,
                      integrations,meetings,meetings/{calendar,media},messaging,messaging/intake,
                      models,routes,routines,spaces,telemetry,threads,voice,webhooks}
  worker/         src/{index.ts,health.ts,health-check.ts,secret-store.ts}   # 6 个源文件
  web/            src/, server/（仅 Web 服务端）, e2e/, public/
  mobile/         app/（Expo Router）, components/, lib/, native/, modules/, e2e/, ios-*/
  desktop/        src/{main,preload,setup-renderer}, native/, e2e/
  www/            src/（Astro）, api/, e2e/
  e2e/            screenshots/

packages/
  adapters/src/   approvals,billing,bots,browser,calls,cli-models,cloud-agents,computers,
                  computers/{host,sandbox,screens},email,integrations,local-agent-cli,locks,
                  mcp,media,meetings,memory,messaging,messaging/{intake,team-chat},
                  model-credits,models,models/{credits,endpoints},network,notifications,pages,
                  payments,personal-calendar,providers/<family>/<id>,routines,runs,
                  runs/{assembly,executor,lifecycle,tools,turn,wakeups},runtime,
                  runtime/{context,pi},secrets,secrets/vault,storage,tasks,tools,voice,web,webhooks
  core/src/       account,agent-import,asks,avatars,billing,bots,calls,composer,computers,
                  deployment,integrations,locale,meetings,messages,messaging,models,node,
                  pages,peers,plot,primitives,routines,runs,skills,threads,workflows
  contracts/src/  account,admin,agents,artifacts,billing,bots,clients,computers,domain,
                  integrations,meetings,models,personal-calendar,routines,rpc,runs,settings-scope,
                  skills,spaces,testing,text,threads
  db/             prisma/{schema.prisma,migrations/},src/{account,artifacts,billing,bots,
                  computers,database,encryption,history,messaging,models,pages,runs,spaces,
                  speech,threads}
  auth/src/       Better Auth 配置、oidc、passkey、directory(SCIM)、账号安全、社交登录
  memory/src/     Memory 适配层入口（176 行，主体在 adapters/memory）
  page-kit/src/   页面运行时
  testkit/src/    evals、performance、topology、computer-replay、CLI

infra/
  compose/        Docker Compose（Postgres、API、Web、Worker）
  sandboxes/      computer/, desktop/, supervisor/
  updater/, railway/, systemd/, preview/

scripts/checks/   仓库自检（import-boundaries、bundle-size、folder-size、no-vendor-names-outside-adapters 等）
docs/architecture/ 既有 00–18 号架构与审计文档
```

`apps/api/src` 的实际模块目录：`account app auth billing bots calls cli computers content email http integrations meetings messaging models routes routines spaces telemetry threads voice webhooks`；`routes/` 下有 30 个路由文件，包含 `organizations.ts`、`spaces.ts`、`admin.ts`、`mcp.ts`、`pages.ts`、`routines.ts` 等。

## 4. 技术栈与运行形态

- **单产品多端**：Web（React 19 + Vite 8）、Electron 桌面（薄壳加载 `serverUrl` 的 Web 应用）、Expo Mobile，共用同一 API 与 `packages/contracts`；Electron 不是独立业务运行时。
- **服务端**：`apps/api`（Hono + `@orpc/server`）负责同步请求；`apps/worker` 以 Graphile Worker 承载持久任务；Agent 执行在 API 进程内启动，Worker 是崩溃后的兜底（见 `docs/run-execution.md`）。
- **数据库**：单 Postgres，Prisma 7 + `adapter-pg`；运行角色与迁移角色分离，运行角色受 RLS 约束（见第 7 节）。
- **实时**：客户端不轮询，写提交后经 `notifications.subscribe` 单条 SSE 流发送内容无关信号，客户端按正常 RPC 重读。
- **外部依赖**：LLM、沙箱、Memory、语音、集成均经 provider-neutral adapter（`packages/adapters/src/providers/<family>/<id>/`），核心产品不依赖托管厂商。
- **本地环境注意**：本机无 Docker；`packages/testkit/src/cli/postgres.ts` 默认使用 testcontainers，设置 `CI_POSTGRES_URL` 可指向本地 Postgres。审计期间未运行需要 Docker 的集成测试。

## 5. 数据层：Schema 与迁移全貌

- Schema：`packages/db/prisma/schema.prisma`（3,294 行，**149 个 model**，**0 个 enum**；角色、状态一律为 `String`）。生成物在 `packages/db/src/generated/prisma`，连接由 `PrismaPg` + `pg.Pool` 驱动（`packages/db/src/database/client.ts`）。
- 迁移：`packages/db/prisma/migrations/` 共 **335 个迁移目录** + `migration_lock.toml`。存在两代命名：早期顺序号 `0001_init`…`0013_mcp_registry`，之后为时间戳命名（`20260819054109_…` 至 `20261231200000_run_cancellation_cleanup`）。同一天多迁移使用后缀序号；存在同名不同目的的迁移目录（如两个 `0005_*`、三个 `0008_*`），以目录名为准。
- 延迟删除：15 个迁移以 `-- deferred` 开头（均为 `*_drop_*`），由 `packages/db/src/database/deferred-migrations.ts`（`DEFERRED_MIGRATION_MARKER` 9、`heldBackMigrations` 31、`deployMigrations` 167）识别并延后一轮执行；`_deferred_migrations` 记录首次出现。唯一延迟的 RLS 迁移是 `20261114120100_rls_bypass_key_required`。
- 迁移入口：`packages/db/prisma.config.ts`（`DATABASE_MIGRATION_URL` 使用 owner 角色）；`apps/api/src/cli/migrate-database.ts` 依次执行 `deployMigrations` → `migrateJobQueue` → `provisionRuntimeRole`（`packages/db/src/database/database-access.ts`，运行角色 `ella_app`）。
- Schema 按领域分组（组内为实际 model 名，未列全的以“等”表示）：

| 领域 | 主要 model |
|---|---|
| 账号/身份 | `User` `Account` `Session` `Verification` `Passkey` `EmailSend` `UserDevice` `UserDeviceConnection` `PushRegistration` `CallPushDevice` `SignupSurvey` `AiDataConsent` `RateLimit` `UserModelCredential` `UserVoiceCredential` `UserModelRoleChoice` `UserModelPreference` `UserVoicePreference` `WorkActivityToken` `WorkActivityStartToken` |
| 组织/空间 | `Organization` `Member` `Invitation` `AccessGrant` `ScimConnectionBinding` `ScimIdentityTombstone` `ScimSubject` `ScimUser` `ScimProjectionGrant` `ScimGroup` `ScimGroupMember` `Space` `SpaceKey` `SpaceMember` `SpaceInvite` |
| Agent 运行时 | `Bot` `BotSection` `BotDeletion` `ChatGroup` `ChatGroupMember` `Thread` `ThreadRead` `Message` `PrunedMessageNonce` `Event` `Task` `Run` `RunControlRequest` `SteeringMessage` `Attempt` `ExternalEffect` `Routine` `ScratchpadItem` `TaughtSkill` `AgentSkill` `AgentImport` `Connection` `CapabilityInstall` `MemoryDocument` `MemoryRevision` `AgentHome` `BrowserProfile` `Artifact` `Page*` `McpServer` `McpOAuthSession` `ModelOAuthSession` `BotMcpServer` `AgentConnection` |
| 计算机/设备 | `Computer` `ComputerUpdate` `ComputerRun` `ComputerExecutionLease` `ComputerHomeVersion` `HomeDeletionNotice` `Lease` |
| 密钥/凭据 | `Secret` `BotSecret` `AgentSecret` `VaultCredential` `VaultCredentialBot` `VaultCredentialLimit` `IntegrationProviderConfig` `UserDeviceConnection` |
| 消息渠道 | `MessagingIdentity` `MessagingChannel` `MessagingChannelMember` `MessagingLinkCode` `MessagingOutbound` `MessagingInstallation` `MessagingInstallSession` `ExternalConversation` `ExternalMessage` `BotEmailAddress` `BotEmailMessage` `BotEmailSend` |
| 客服/协作 | `Board` `Ticket` `TicketComment` `DeliveryHandoff` `DeliveryFinding` `Page` `PageVersion` `PageGrant` `PageComment` `PageRevisionRequest` |
| 审批/策略 | `ActionApprovalRule` `ActionAutoReviewPreference` `UserActionApprovalRule` `UserActionAutoReviewPreference` `SpendingLimit` |
| 计费/额度 | `BillingAccount` `BillingAuditEvent` `ModelCreditAccount` `ModelCreditEntry` `ModelCreditLot` `Purchase` `Payment` `PaymentWallet` `PartnerSale` `Referral` `ReferralCode` `ComputerAllowanceGrant` `SpeechAllowance` `SpeechCost` `UsageRecord` |
| 会议/语音 | `MeetingSession` `MeetingAllowanceUse` `MeetingCalendarConnection` `MeetingCalendarAuthorization` `MeetingCalendarRule` `MeetingCalendarBooking` `NativeCalendarRequest` |
| 平台/审计 | `DeploymentSettings` `DeploymentPlugin` `PluginSubmission` `SecurityEvent` `AuditEvent` `AuditEventForwarding` `FeedbackReport` `TrustedLinkSite` `NotificationPreference` `SpaceMemoryConfig` `SpaceModelPreference` `SpaceVoicePreference` `SpaceModelRoleChoice` `SpaceSettingOverride` |

**未出现的模型（相对文档目标）**：`Role`、`Permission`、`RolePermission`、`MemberRole`、`Department`、`WorkflowDefinition`、`WorkflowRun`、`KnowledgeBase`、`Document`、`Chunk`、`Customer`、`Channel`（独立的客服渠道表）、`Product`、`Order`、`Inventory`、`Shipment`。这些在 Phase 1–7 需要新增，且必须优先复用现有 `Organization`/`Space`/`Bot`/`Routine`/`Connection` 语义（文档第 23 节第 3 条）。

## 6. 现有租户模型：Organization / Member / Space / SpaceMember

这是企业版最重要的既有资产。结论：**仓库已实现两级租户（Organization → Space）+ 组织成员 + 空间成员 + 邀请 + 访客 + SCIM**，不是空白。

### 6.1 表结构与语义（`packages/db/prisma/schema.prisma`）

- `Organization`（479–498）：`id name slug logo metadata`；关系 `members invitations spaces billing modelCredits computerAllowanceGrants referralCode`；`slug` 唯一。语义上等同于文档中的 **Tenant**（计费、席位、SCIM、审计的归属单位）。
- `Member`（660–674）：`organizationId + userId` 唯一，`role String`；一个用户在一个组织内只有一条成员记录。`spaceMemberships` 反查空间成员。
- `Space`（676–753）：`organizationId` 必填，`isDefault`，`createdByUserId`（可空），`deletingAt/deletionClaimId/deletionAttemptId` 生命周期字段；`@@unique([id, organizationId])` 支撑复合外键。空间承载 bots、threads、runs、routines、computers、connections、mcpServers、pages、tickets、vault、externalConversations 等几乎全部业务数据。语义上等同于文档中的 **Workspace**。
- `SpaceMember`（771–791）：`spaceId + organizationId` 复合外键指向 `Space`，`organizationId + userId` 复合外键指向 `Member`；`role String @default("member")`；`@@unique([spaceId, userId])`。语义上等同于 **WorkspaceMember**。
- `Invitation`（793–808）：组织邀请，`email + role String? + status + expiresAt`，Better Auth organization 插件兼容表。
- `SpaceInvite`（812–826）：空间级一次性邀请链接，`tokenHash` 唯一、`expiresAt`、`acceptedAt/acceptedByUserId`；用于 `docs/spaces.md` 所述“分享空间但不加入组织”。`acceptSpaceInvite`（`packages/db/src/spaces/space-members.ts` 391–455）以 Serializable 事务接受：若还不是组织成员则建 `Member(role: "guest")`，再 `upsert SpaceMember(role: "member")`；非默认空间会删除数据库触发器为该成员自动创建的默认空间成员行（431–435），保证“只加入这一个空间”。
- `AccessGrant`（571–586）：运营发放的额度/免费月，带 `Organization` 可选归属，不是成员模型。
- SCIM：`ScimConnectionBinding` `ScimIdentityTombstone` `ScimSubject` `ScimUser` `ScimProjectionGrant` `ScimGroup` `ScimGroupMember`（schema 328 起），由 `packages/auth/src/directory.ts` 驱动。

### 6.2 关键不变量：个人空间 = 组织 + 同 id 的默认空间

`packages/db/src/account/bootstrap-user.ts` `createOrganizationWithDefaultSpace`（19–94）：

- 创建 `Organization`；
- 创建 `Member(role: "owner")`；
- 创建默认 `Space`，**`space.id === organization.id`**、`organizationId === organization.id`、`isDefault: true`；
- 创建 `SpaceMember(role: "owner")`；
- 创建 `MEMORY.md`（`MemoryDocument`，`scope: "user"`）与 `NotificationPreference`；
- 每一步对唯一冲突收敛，支持并发重复调用。

`bootstrapUserSpace`（97–114）以 `name: "Personal"`、`slug: user-<id 前 12 位>` 调用它，并在注册时调用（`bootstrapUserSpace` 的调用点见 `apps/api` 与 auth 钩子，Agent 2 清单）。**企业版“新用户自动拥有 Personal Workspace”已具备基础**，但个人/企业目前没有类型区分字段，只有 `isDefault` 与命名约定。

### 6.3 角色是字符串，不是权限系统

- 组织角色：数据库 `Member.role` 为自由字符串，可能保存 Better Auth 的逗号分隔角色；`organizationRole()`（`packages/db/src/spaces/organization-members.ts:109-112`）只解释三种对外值：`owner`（包含 `owner` 子串）、`admin`（逗号列表中含 `admin`）、`member`；`GUEST_ROLE = "guest"`（`packages/db/src/billing/billing.ts:377`），不进入成员列表、不计席位。
- 契约层：`OrganizationRoleSchema = z.enum(["owner","admin","member"])`（`packages/contracts/src/spaces/organization.ts:6`）。
- 管理权：`requireManager`（`organization-members.ts:132-141`）允许 `owner`/`admin`，拒绝 `member`；空间管理走 `requireSpaceOwner`（`space-members.ts:104`）。
- 空间角色：`SpaceMember.role` 默认 `"member"`；接受空间邀请时固定写 `"member"`（`space-members.ts:437-449`）。
- 角色校验散落在业务函数中（`isOwnerRole`、`canManage`、`manageable`）。**没有集中式 Policy Engine，没有 `resource:action:scope` 权限串，没有 `Permission`/`RolePermission` 表。**
- 权限矩阵不存在：`SpaceMember.role` 除成员管理外，几乎不参与业务读写判定；空间内任何成员可读写空间全部数据（`docs/spaces.md` 明确“Bots, chats, memory and routines: Everyone sees and can change them”）。

### 6.4 共享空间采用“访客成员”而非独立共享表

`docs/spaces.md` 37–47 与 `packages/db/src/spaces/organization-members.ts`（492、594–631）显示：受邀加入他人空间的人以 `GUEST_ROLE` 的 `Member` 存在，但不计席位、不进入组织成员列表（`role: { not: GUEST_ROLE }` 过滤），只通过 `SpaceMember` 访问该空间。组织默认空间与个人空间同 id，使“个人空间”天然是一个“一人组织”。

### 6.5 审计与租户归属

- `AuditEvent`（896 起）、`AuditEventForwarding`（SIEM 转发）、`BillingAuditEvent`、`SecurityEvent`。
- `apps/api/src/routes/organizations.ts` 在创建/改名/角色变更/邀请/移除/加入时写 `recordAuditEvent`（54–59、76–81、111–117、166–171、191–197、217–223、245–250）。
- 组织变更通过 `deps.events.publishOrganizationChange` 发内容无关信号（117、173、197、223、255）。

### 6.6 历史命名证据：Workspace 曾是 Space 的内部名

`packages/db/prisma/migrations/20260830200000_space_scope_names_and_user_credentials/migration.sql` 将 `action_approval_rules`、`bots`、`bot_sections`、`bot_deletions`、`chat_groups`、`threads`、`events`、`tasks`、`runs`、`external_effects` 等表的 `workspaceId` 列重命名为 `spaceId`（75 行起）。同一迁移创建触发器 `member_default_space_membership`：每个新 `Member` 自动获得其组织默认空间的 `SpaceMember`（id 形如 `default-space-member:<memberId>`，角色复制组织角色，50–71 行）。

因此 Phase 1 的命名决策应是：**保留 `Organization` 作为 Tenant，保留 `Space` 作为 Workspace，不新建平行实体**；对外的 `Workspace` 只作为 API/UX 术语或 DTO 别名。文档中 `WorkspaceMember` 对应 `SpaceMember`，`Member` 对应组织成员（Tenant member）。

### 6.7 冲突项：代码注释仍称“Space 即 Better Auth Organization”，但现网已是 1:N

- `packages/auth/src/index.ts:1131-1135` 的注释仍写 “Spaces are Better Auth organizations”，并据此关闭 `/organization/*` 的 HTTP 路由（`isBlockedAuthPath`）。
- 实际模型已是 **Organization 1 : N Space**。权威说明就在迁移 `20260830150000_organization_spaces/migration.sql` 开头：
  > Organizations remain the company/account boundary. Spaces are the private data, bot, and execution boundary inside an organization.

  该迁移把每个既有 `organization` 复制为一个同 id 的默认 `spaces` 行（`SELECT "id","id","name","createdAt" FROM "organization"`），从而在不重写任何 bot/thread/memory/secret 行的前提下完成边界下移。后续 `createOwnSpace`（`packages/db/src/spaces/spaces.ts:133`）用 `randomUUID()` 在同一组织下建新空间，`createSpaceForMember`（152 起）建兄弟空间。
- 只有注册时的默认空间满足 `space.id === organization.id`（`bootstrap-user.ts:45`），共享空间和后续新建空间都不满足。

**判定：冲突（命名与注释层）。** 数据模型正确，但“Space 即 Organization”的旧假设仍残留在注释、路径封锁与部分代码命名中。Phase 1 必须：
1. 不改变 `Organization` 作为 Better Auth 组织表的角色（插件仍需要它）；
2. 修正注释与文档表述，避免后续实现把 Space 当租户；
3. 对所有依赖 `space.id === organization.id` 的隐式假设做一次全仓检索（如 `defaultSpaceId === orgId` 的返回、URL、日志字段），改为显式查询默认空间；
4. 保持 `/organization/*` HTTP 路由关闭，组织生命周期只走产品 RPC（`apps/api/src/routes/organizations.ts`）。

## 7. 行级安全（RLS）

结论：**RLS 已落地并在生产路径强制执行，覆盖 87 张表，以 `Space` 为隔离单位，区分租户/系统两种上下文；但租户骨架表本身没有 RLS。**

### 7.1 数据库角色与策略

- 运行角色：`ella_app`（`NOLOGIN NOSUPERUSER NOBYPASSRLS`），由 `provisionRuntimeRole` 在迁移后创建/授权（`packages/db/src/database/database-access.ts:10,41`）。`security_events` 与 `_prisma_migrations` 对运行角色 `REVOKE UPDATE`（`20261021140000_row_level_security/migration.sql:26,28`）。
- 迁移：
  - `20261021140000_row_level_security`：首批 12 张表（`threads` `messages` `events` `memory_documents` `memory_revisions` `artifacts` `secrets` `bot_secrets` `agent_secrets` `user_model_credentials` `user_voice_credentials` `taught_skills`）。
  - `20261022120000_row_level_security_tenant_tables`：动态循环再启用 21 张表（`bots` `runs` `tasks` `routines` `connections` `mcp_servers` `mcp_oauth_sessions` `bot_mcp_servers` `computers` `boards` `tickets` `ticket_comments` `messaging_identities` `external_conversations` `usage_records` `scratchpad_items` `action_approval_rules` `messaging_outbound` `external_messages` `steering_messages` `security_events`），并用 `app_rls_version()` 做灰度；旧代码在 `app_rls_version() < 2` 时仍可读写，保证上一发布可用。
  - `20261114120000_rls_bypass_key` + `20261114120100_rls_bypass_key_required`：系统旁路需 `app.rls_bypass_key`，键为运行角色口令的 HMAC-SHA256（`rlsBypassKey`，`row-security.ts:201`），校验函数 `app_rls_bypass()` 为 `SECURITY DEFINER`，键值存 `ella_private.rls_bypass_keys`。
- 策略形态（每表两条，共约 129 条 `CREATE POLICY`）：
  - `<table>_tenant`：`"spaceId" = NULLIF(current_setting('app.space_id', true), '')`。
  - `<table>_system`：`app_rls_bypass()`（早期为 `current_setting('app.rls_bypass', true) = 'on'`）。
  - 派生策略：`messages` 经 `threads`、`memory_revisions` 经 `memory_documents`、`steering_messages` 经 `bots`、`messaging_outbound`/`external_messages` 经父表；`secrets` 允许空间行或 `spaceId IS NULL` 的用户行；`user_model_credentials`/`user_voice_credentials` 直接按 `app.user_id`。
  - 设置命名空间是 **`app.*`**（`app.space_id`、`app.user_id`、`app.rls_bypass`、`app.rls_bypass_key`、`app.vault_access_version`），不是设计文档示例里的 `ella.*`。

### 7.2 应用侧注入

`packages/db/src/database/row-security.ts`：

- `ROW_SECURITY_MODELS`（104–193）：**88 个**受保护 Prisma model 的客户端清单。
- `runAsTenant(actor, fn)`（29）、`runAsSystem(reason, fn)`（40）、`asSystem`（49）、`runAsSystemInTransaction`（72）。
- `installDbContext(pool)`（255）：包装 `pool.connect`，每次取连接写入会话级设置（`SET_SESSION` 234–235）；`client.ts` 的 `createPool`（75）与密钥池（108）都经过它。
- `withRowLevelSecurity(prisma, bypassKey)`（372）：Prisma `$extends`，把 `findUnique` 改写为 `findFirst`（避免 Prisma 批量查询绕过策略），拒绝上下文内的批量 `$transaction([...])`，并对关系读放入短事务设置本地设置。
- `drainUnscopedDatabaseAccess()`（358）与 `missingContext`（336）：检出未包上下文的访问。
- 请求侧：`apps/api/src/routes/context.ts` `asTenant`（81–100）包裹整个 oRPC 过程，并对流式结果的每一步重新进入同一作用域（90–94）；另有约 40 处 `runAsTenant` 调用（如 `packages/adapters/src/runtime/pi/models/pi-oauth.ts`、`apps/api/src/calls/voice.ts`）。

### 7.3 覆盖缺口与隔离隐患（Phase 1 必须处理）

| 缺口 | 证据 | 影响 |
|---|---|---|
| 租户骨架表无 RLS | `spaces`、`space_members`、`member`、`organization`、`invitation`、`user`、`bot_sections`、`chat_groups`、`messaging_channels` 无 `ENABLE ROW LEVEL SECURITY` | 归属/成员关系只能靠应用层查询条件；一条漏写 `spaceId` 的查询即可越界 |
| 审计表仅系统策略 | `audit_events`、`billing_audit_events` 只有 system 策略，写入/读取走 `runAsSystem("append an audit event")`（`packages/db/src/account/audit-events.ts:89`） | 审计不可被租户篡改（优点），但导出/查询必须在应用层强制组织过滤 |
| 组织级数据无隔离策略 | `model_credit_*`、`access_grants`、计费表无 `spaceId` 策略 | 计费/额度查询需专用授权路径 |
| 全局唯一键跨空间 | `Thread.botId`/`groupId`/`externalConversationId` 为 `@unique`；`Computer.scopeKey`/`homeKey` 全局唯一；`Board.spaceId @unique` | 理论上限制跨空间复用，且唯一冲突可能泄露“他空间存在该资源” |
| `AuditEvent` 无外键 | `organizationId`/`spaceId` 无 FK（schema 896 起） | 组织删除后审计孤儿行需保留，查询须容忍 |
| `UsageRecord.botId` 为悬空引用 | schema 2277–2281 注释说明刻意不加 FK | 成本归集需容忍 Bot 已删 |
| 无部门/资源级 ACL | 仅 `PageGrant` 有资源级授权 | 文档第 5.5 节的“部门/项目/私有”可见范围不存在 |

### 7.4 已有负向测试（可作为 Phase 1 基线）

- `packages/db/src/database/row-security.postgres.test.ts`：运行角色不能建表（318–322）、`security_events` 仅追加（326–344）、运营发放对租户不可见（347–364）、约 30 个空间表逐表验证两租户互不可见（371–600）、过期旁路键被拒（607）、仅开 `app.rls_bypass` 无效（616–640）、>50 条旁路策略都经过键校验（903–909）。
- `apps/api/src/spaces/caller-scoping.postgres.test.ts`：他空间 Bot 不可读（110–118）、模型凭据/Webhook 不能读他空间 Secret（157–176）、Routine Webhook 只能触发本空间（181–228）、归档群内 MCP 审批被拒（231–266）、所有已认证过程在调用者租户内执行（269–290）、双组织用户被限定到 Space 所属组织（293–315）。
- `packages/adapters/src/runs/executor/tenant-jobs.postgres.test.ts`（156、164、212）：Run 的未限定读取被限制在本空间。
- `packages/db/src/account/audit-events.postgres.test.ts`（109–124、127–186）：owner/admin 可读全部、member 仅自己、陌生人 null；Vault 审计不跨组织。

## 8. 认证与会话

结论：**Better Auth 已是唯一身份源，组织插件已启用但 HTTP 面被关闭，组织/空间生命周期走产品 RPC；SSO 只有部署级单 OIDC，缺少按租户 IdP、SAML、API Key 与 SCIM 组映射。**

### 8.1 Better Auth 配置

- 核心：`packages/auth/src/index.ts` 的 `createAuth`；挂载于 `apps/api/src/app/mount-http.ts:486-497`（`/api/auth/*`），`/api/auth/capabilities` 在 375–396，SCIM 在 436–485。
- 插件（`packages/auth/src/index.ts:486-536`）：`socialCallbackProtection`、`signedBearer`、`expo`、`accountSecurity`、`identityConfirmation`、通用 OIDC `discovery`、`emailOTP`、`breachedPasswordCheck`、`passkey`（521–529）、`lastLoginMethod`、`organization`（532–536）。
- `organization` 插件参数：`allowUserToCreateOrganization: false`、`creatorRole: "owner"`、`disableOrganizationDeletion: true`；插件 HTTP 路由全部关闭：`isBlockedAuthPath` 拒绝 `/organization*`（`index.ts:1132-1139`），在 `mount-http.ts:487-490` 强制执行。
- 客户端凭据：浏览器用会话 Cookie；原生端用 `signedBearer` 签名 Bearer（`mount-http.ts:348-357`，测试 `packages/testkit/src/product/authorization.test.ts:1129-1190`）。
- 会话读取：`readSession` 包装 `auth.api.getSession`（`mount-http.ts:342-358`）；`requestSession` 把会话转成 `Actor`（503–516），是 oRPC 与 REST（`sessionActor`，517）共用的唯一校验入口。
- `Actor`：`{ userId, spaceId, email, isDeploymentOwner }`（`packages/contracts/src/ids.ts:6-13`）；`isDeploymentOwner` 在请求路径上恒为 `false`（`packages/db/src/database/scope.ts:51`）。
- 流式请求的再校验：`stillAuthorized` 重新读会话并比较 `userId` 与 `spaceId`（`mount-http.ts:568-573`），SSE 每 `SESSION_RECHECK_MS` 复查（`apps/api/src/routes/shared.ts:229-233`）。

### 8.2 组织与成员

- 组织生命周期只走 `apps/api/src/routes/organizations.ts`：`create/rename/remove/members.*/invitations.*`；每个变更写 `AuditEvent` 并发布 `publishOrganizationChange` 信号。
- 成员角色：`OrganizationRole = "owner" | "admin" | "member"`（`packages/contracts/src/spaces/organization.ts:6`）；`requireManager` 允许 owner/admin（`packages/db/src/spaces/organization-members.ts:132-141`）；`assertOrganizationOwner`（`packages/db/src/spaces/organizations.ts:158-171`）。
- 席位：`BillingAccount.seats`（`schema.prisma:514`）由 `organizationSeatCount`（`packages/db/src/billing/billing.ts:360-369`）与 `syncSeats`（`apps/api/src/billing/billing.ts`）在加入/移除后尽力同步。
- 会话的“当前组织”：`Session.activeOrganizationId`（`schema.prisma:156`），由 `requireMembership` 的 `openedMembership` 选择并 pin（`scope.ts:55-98`），默认取最近完成 Run 所属组织，否则取最先可打开的空间。

### 8.3 SSO / SCIM / 机器身份

- OIDC：仅**部署级单 IdP**，`OidcConfig` 只有一组 `issuer/clientId`（`packages/auth/src/oidc.ts:13-19`）；不支持按组织绑定 IdP，也无 SAML。
- SCIM：`@better-auth/scim` + `packages/auth/src/directory.ts`，表为 `ScimConnectionBinding`/`ScimSubject`/`ScimUser`/`ScimGroup` 等；令牌可读写用户与组，组名按 `directoryRoleKey` 归一为自定义角色 key，经 `packages/auth/src/directory-groups.ts` 同步到用户所在组织的 `AuthorizationMemberRole`（仅撤销组名所对应的角色，手工授予的角色不动）；SCIM 连接以字符串 `connectionId` 标识，**没有租户外键**。
- API Key / 服务账号：仓库中没有 Better Auth `apiKey` 插件，也没有租户级机器令牌；`UserDevice`/`UserDeviceConnection` 是设备配对，不是 API 凭据。
- 部署管理员：`requireAdmin` 按 `ELLA_ADMIN_EMAILS` 中的已验证邮箱判定（`apps/api/src/auth/admins.ts:7-19`），仅用于 `routes/admin.ts`；部署/更新器/安全 RPC 对所有应用账号返回 FORBIDDEN（`routes/account.ts:303-336`）。

### 8.4 与企业目标的差距

| 目标 | 现状 | 判定 |
|---|---|---|
| 每租户 SSO（SAML/OIDC） | 单部署 OIDC | 缺失 |
| SCIM 用户/组同步 + 组→角色 | 用户同步；组表存在但未映射 | 部分已有 |
| 组织级邀请并指定角色 | `Invitation.role String?` 存在，但产品面以空间邀请为主 | 部分已有 |
| API Key / 机器身份 / 出站服务账号 | 无 | 缺失 |
| 会话携带角色/权限快照 | `Actor` 只有 id 与 `isDeploymentOwner` | 缺失 |
| 强制 MFA / 会话策略 | 有 passkey、邮箱 OTP、账号安全模块；无组织级策略 | 部分已有 |

## 9. API 与请求上下文

### 9.1 路由组成

- 组合点：`apps/api/src/router.ts:187-213`；契约并集：`packages/contracts/src/rpc/app-contract.ts:24-42`；实现按域拆在 `apps/api/src/routes/*.ts`。
- 主要域（契约 → 处理器）：

| 域 | 契约 | 处理器 |
|---|---|---|
| account（含 security/audit/updater/deployment/notifications） | `packages/contracts/src/account/account-rpc.ts` | `routes/account.ts` |
| admin（部署插件） | `admin/admin-rpc.ts` | `routes/admin.ts` |
| billing | `billing/billing-rpc.ts` | `routes/payment-wallet.ts`、`spending-limit.ts`、`billing/` |
| spaces / invitations / members / settings | `spaces/spaces-rpc.ts` | `routes/spaces.ts` |
| organizations | 同上 | `routes/organizations.ts` |
| server / deployment / updater | `clients/server-rpc.ts` | `routes/account.ts:304-336`（全部 FORBIDDEN） |
| computers / localAgents | `computers/computers-rpc.ts`、`agents/local-agents-rpc.ts` | `routes/computer.ts`、`computer-provider.ts`、`local-agents.ts` |
| models | `models/models-rpc.ts` | `routes/models.ts` |
| bots / groups / skills | `bots/bots-rpc.ts`、`skills/skills-rpc.ts` | `routes/bots.ts`、`routes/memory.ts:216+` |
| threads / notifications | `threads/threads-rpc.ts` | `routes/threads.ts`、`routes/account.ts:401` |
| meetings / calendar | `meetings/meetings.ts`、`meetings/calendar.ts` | `meetings/meeting-routes.ts`、`calendar/calendar-routes.ts` |
| routines | `routines/routines-rpc.ts` | `routes/routines.ts` |
| runs | `runs/runs-rpc.ts` | `routes/content.ts` |
| artifacts / boards / pages / integrations / MCP / capabilities / availability / connections / messaging / onboarding | 对应目录 | `routes/{content,pages,boards,mcp,capabilities,availability,connections,messaging,onboarding}.ts` |

### 9.2 空间解析（事实上的 Workspace Resolver）

1. 请求头 `x-ella-space-id`：`mount-http.ts:511` 传给 `requireMembership`（`scope.ts:38-46`），以 `spaceMember` 查询验证；失败抛 `IsolationError`（对外表现为 404/未授权）。
2. 无请求头：按会话 pin 的组织或“最近完成 Run 的空间”回退（`scope.ts:55-118`）。
3. 显式输入 `spaceId`：仅用于跨空间的成员/邀请操作，`routes/spaces.ts:46-58` 的 `asMemberOf` 会再次校验成员资格；`spaces/name-claims.ts:23-30,243-252` 同样。
4. 绝大多数输入只有资源 id（`botId`/`threadId`/`routineId`）：授权方式是“该行属于 `actor.spaceId`”，由仓库查询条件与 `scoped()`（`scope.ts:166-177`）保证，RLS 兜底。

**没有集中式 Resolver 类型/服务**；解析逻辑分散在 `scope.ts`、`routes/spaces.ts`、`spaces/name-claims.ts`，也没有返回“允许的 Workspace 列表 + 计划/席位/能力”的上下文对象。

### 9.3 中间件与上下文

- `signedIn`（`routes/context.ts:616-620`）= 已登录 + `asTenant(actor)`；`asTenant` 在 `runAsTenant` 内执行整个过程，并对异步迭代器逐步重入（`context.ts:81-100`）。
- `authed`（`context.ts:622-631`）= `signedIn` + 过程级安全事件（`procedureSecurityEvent`）+ 名单变更信号（`publishRosterChange`）+ 空间变更信号（`spaceChangesFor`）。
- 设备/环境门：`callsEnabled`（633–636）、`boardEnabled`（638–646，部署或用户级 lab）。
- oRPC `Context`：`{ actor, sessionId, nativeSessionId, signal, stillAuthorized }`（`context.ts:103-111`）。
- `AdapterContext`（下游适配器）：`{ operationId, traceId, spaceId, userId, botId?, runId?, signal, ... }`（`packages/adapter-kit/src/types.ts:17-38`）。
- 追踪：`requestId`/`traceparent`（`packages/logging/src/correlation.ts:19-37`、`logging/src/hono.ts:12-16`）；日志只补充 `user.id`/`space.id`（`mount-http.ts:552-554`）。
- 客户端 id 从不裸信：`spaceId` 头与输入都经过成员查询；Webhook/系统入口在 `apps/api/src/http/system-context-routes.ts:11-17` 先解析提供方身份，再确定租户。

### 9.4 实时信号

- `PostgresRealtimeFanout`（`packages/adapters/src/notifications/realtime.ts:32-201`）单通道 `ella_events`，单条上限 7.9 KB。
- 主题均为**内容无关信号**：`thread:{threadId}`（`packages/db/src/threads/event-stream.ts:92-94`，载荷 `{cursor}`）、`space-changes:{spaceId}`（`packages/db/src/spaces/space-changes.ts:9,18-31`）、`chat-alerts:{userId}`（`packages/db/src/threads/chat-alerts.ts:15-17,30-45`，再按 `spaceId` 过滤）、`incoming-calls:{userId}`（`packages/db/src/threads/events.ts:277,433`）。
- `notifications.subscribe`（`packages/contracts/src/threads/threads-rpc.ts:217-245`）在 `apps/api/src/routes/account.ts:402-488` 用 `actor.spaceId/userId` 订阅，`spaceId` 不符的提醒直接丢弃（486）。fanout 本身没有 ACL，隔离依赖“主题由服务端生成”。

### 9.5 与企业目标的差距

| 目标 | 现状 | 判定 |
|---|---|---|
| 统一 Workspace Resolver | 分散在 `scope.ts`/`routes/spaces.ts`/`name-claims.ts` | 部分已有 |
| RBAC/ABAC Policy Engine | 角色检查散落服务层；`Actor` 无角色 | 缺失 |
| 权限快照 + 二次授权 | 前端只拿到 `canRename/canDelete/canManage` 标志；服务端按域自行检查 | 部分已有 |
| 每租户限流/配额 | `/rpc/*` 仅有 body 大小限制；限流只在 auth 与个别端点 | 缺失 |
| 请求审计（读操作/策略决策） | 只记录变更与安全事件 | 部分已有 |
| 跨端一致 | 三端共用 `@ella/contracts`；无客户端授权逻辑 | 已有 |
| `runAsSystem` 受控 | 693 处、188 个文件；`worker` 整进程 bypass；无按原因的 allowlist/审计 | 冲突（需在 Phase 1 收敛） |

## 10. Worker 与异步上下文

### 10.1 结构

- 入口：`apps/worker/src/index.ts`（488 行）；整个进程包在 `runAsSystem("worker process", main)`（479–482），注释说明这是**唯一**的进程级 RLS 旁路，具体 Job 必须显式重新进入租户。
- Graphile 宿主：`createReservedGraphileJobWorkerHost`（`index.ts:348-355`）；发布器 `GraphileJobPublisher`（`packages/adapters/src/runs/wakeups/wakeup.ts:58-140`），支持 `jobKey`/`jobKeyMode`/`maxAttempts`，`enqueueIn(tx)` 与业务事务一起提交（113–131）。
- Job 载荷目录：`BackgroundJobPayloads`（`packages/adapter-kit/src/types.ts:1011-1075`），含 `run.continue`、`routine.wakeup`、`routine.retry`、`computer.sleep/update/control-expire`、`call.expire`、`history.compact`、`memory.retain-turn/purge-history`、`messaging.send/inbound_settle`、`media.poll`、`purchase.poll`、`push.receipt`、`email.lifecycle` 等。
- 租户重建：`asOwner(owner, handler)`（`packages/adapters/src/runs/wakeups/background-job-handlers.ts:74-88`）先用一次窄系统读找到归属行（`run/routine/computer/thread/skill/cloudAgent/purchase/messagingIdentity`，131–160），再在 `runAsTenant({spaceId,userId})` 内执行。跨租户任务（`push.receipt`、`email.lifecycle`）显式 `runAsSystem`（323–329）。
- Run 派发：`packages/adapters/src/runs/wakeups/run-wakeup.ts` 的 `RunStarter/RunJobPublisher/RunWorkerHost`；派发 `runAsSystem("run dispatch")`（151），并有恢复扫描（309）。API 侧唤醒：`deps.jobs.enqueue(routineWakeupJob(...))`（`apps/api/src/routines/routines.ts:235-237`）。

### 10.2 与企业目标的差距

| 目标 | 现状 | 判定 |
|---|---|---|
| Job 携带租户声明 | 仅携带资源 id，执行时反查归属 | 部分已有 |
| Worker 不丢租户上下文 | `asOwner` 逐 Job 重入；`run.continue` 有特例（`wakeup.ts:74-79`） | 部分已有 |
| 旁路可审计/可限权 | 693 处 `runAsSystem` 以“原因字符串”约定，无策略校验 | 缺失 |
| 每租户重试/隔离配额 | 使用 Graphile 全局重试与命名队列；无租户级配额 | 缺失 |
| 任务级 Workspace/审批上下文 | 无；审批在 Run 内处理 | 缺失 |

## 11. Agent Run 与 Tool Call 时序

### 11.1 Run 状态机

- 状态是封闭枚举 8 个：`queued / leased / running / waiting_input / waiting_takeover / completed / failed / cancelled`（`packages/contracts/src/ids.ts:15`）。
- 合法迁移表在 `packages/core/src/runs/run-state.ts:51`，`canTransition`/`assertTransition`（66）与 `isTerminal`（101）；唯一重试边是 `failed → queued`，恢复边是 `waiting_input|waiting_takeover → leased`。
- 三类 Run 触发：用户消息（`trigger` 为空/chat）、后台触发（routine、webhook、bot 唤醒等 `BACKGROUND_RUN_TRIGGERS`）、helper（`trigger = "helper"`）。
- Run 行固定三项“钉住”值：`Run.modelPinned`（`schema.prisma:1360`）、`promptVersion`（1364）、加密的 `checkpoint`（1376），以及 `delegatedFromRunId`（1375）。模型选择优先读钉住值，再读 Bot 当前设置。
- 领取：`claimRun`（`packages/adapters/src/runs/lifecycle/run-lifecycle.ts:405`）递增 `leaseFence`、写 `leaseOwner` 与 5 分钟租约，空间暂停工作时拒绝领取；完成走 `finalizeRun`（`packages/db/src/threads/events.ts:788`）。
- 取消/重试/暂停/恢复：`RunControlRequest` 幂等键（`apps/api/src/threads/run-controls.ts:90`），事务内 `cancelRunsInTransaction`（`packages/db/src/runs/cancel-runs.ts:9`），提交后登记持久清理意图（`runs/lifecycle/run-cancellation-cleanup.ts:47`）。
- 恢复：`findContinuableRun`（`runs/lifecycle/run-attempt.ts:62`）只接续非终态、未暂停、账号未停用、成员未离开的 Run；`stuck-work` 扫描兜底。

### 11.2 一次对话 Run 的完整时序

1. **API 提交**：`routes/threads.ts` 在事务里写 `Message`/`Run`，提交后 `wakeRun(deps.jobs, runId)`（如 `routes/threads.ts:414`、`646`）。
2. **队列**：`wakeRun` → `GraphileJobPublisher` 入队 `run.continue`；进程崩溃由 job 自己触发。
3. **Worker 重建租户**：`asOwner` 用窄系统读定位 Run 的 `{spaceId,userId}`，再 `runAsTenant` 调 `run.continue` 处理器（`packages/adapters/src/runs/wakeups/background-job-handlers.ts:74-88`）。
4. **组装**：`runs/assembly/run-assembly.ts` 生成系统提示、历史、记忆、技能、工具清单与 connector 快照、当前 Space 说明；这一步确定本次 Run **可见的工具集合**。
5. **执行**：`executor.ts` + `run-execution.ts` 驱动 `PiAgentRuntime`（`packages/adapters/src/runtime/pi/pi-runtime.ts:121`，`new Agent` 在 617）。Pi 在进程内运行，按 Turn 流式产出文本与 tool call。
6. **工具分发**：`runs/tools/run-tools.ts` 按 `TOOL_HANDLERS` 表分发；每次调用先过 `gateToolCall`（`runs/tools/run-tool-gate.ts:123`）。
7. **效果记账**：有副作用调用写 `ExternalEffect`（`schema.prisma:1627`），键来自 `approvalEffectKey` 或 `toolEffectIdempotencyKey`（`run-tool-gate.ts:451`），重复效果走 replay 门（588）。
8. **审计**：`auditToolCall` → `recordAuditEvent`，`action: "tool.call"`（`runs/tools/run-tool-audit.ts:7`）。
9. **收尾**：`run-complete.ts` / `run-fail.ts` 写终态、推进消息投递与通知；`chat-wait.ts` 负责“用户消息在 Run 中到达”的等待语义。
10. **信号**：事务提交后向 `thread:{id}` 发布内容无关信号（`packages/db/src/threads/event-stream.ts:92-94`），客户端经 `notifications.subscribe` 重读。

### 11.3 工具授权与审批

- 每次调用即时判定，不在 Run 开始时一次性授权；Run 级只固定“工具清单 + connector 快照”。
- 判定输入（`run-tool-gate.ts:379-470`）：动作允许规则（`ActionApprovalRule`/`UserActionApprovalRule`）、站点信任（`TrustedLinkSite`）、外部内容污染（taint）、支付/凭据/登录、购买审批、站外发送、批量动作、重复被拒动作、Auto Review（可选模型评审，`approvals/auto-review.ts`）。
- 决策三态：`allow / ask / judge`（Auto Review）；`allow` 可直接执行，`ask` 生成审批卡（`requestApproval`，751），`judge` 交给评审模型后落为 allow/ask。
- 审批卡：`packages/adapters/src/approvals/approval-ask.ts` 生成 `ApprovalActionBlock` 与详情；`approval-expiry.ts` 到期作废；`approval-effect.ts` 处理重复效果与不确定结果。
- 风险不是数值等级：只有 `readOnly` 布尔 + 强制审批集合 + 站外/批量等语义集合（`packages/core/src/runs/action-approval.ts`）。
- 没有逐工具速率限制；成本控制只在 Run/组织级（spending gate、购买钱包、模型额度、MCP 响应/工具上限）。

### 11.4 多 Agent

- `run_subagent`（`packages/adapters/src/tools/builtin-fleet.tool-definition.ts:113`）创建 helper Run，预算：深度 1、每 Run 8 个子 Run、每父 4M tokens / $20 / 1 小时，遍历上限 8 跳 / 100 后代（`packages/adapters/src/tasks/background-helper-budget.ts:1-7`），超限拒绝（`background-helpers.ts:153`）。
- `spawn_bot` 创建同 Space 的**对等** Bot，只有 `parentBotId` 作为来源记录（`packages/adapters/src/bots/child-bots.ts:103`），无权限继承、无子 Bot 数量上限（`FLEET_BOT_LIMIT = 200` 仅限制列表，`tools/fleet-tools.ts:476`）。
- 群聊接力：`nextBotMessageHop`，默认 6 跳（`packages/core/src/bots/bot-messages.ts:14`），由 `bots/group-handoff.ts:157` 执行，在同一 Space/Thread 产生 `follow_up` Run。
- 跨 Space Bot 消息：`bots/agent-connections.ts:286,405`，在目标 Space 以目标用户身份创建 Run，属于**有意的跨租户写路径**。

### 11.5 与目标的差距

| 目标 | 现状 | 判定 |
|---|---|---|
| Run 状态机 + 租约栅栏 | 完整 | 已有 |
| Run 级模型/提示/检查点钉住 | 完整 | 已有 |
| 逐调用授权 + 审批 + 幂等效果 | 完整 | 已有 |
| 工具清单版本化 / 风险等级 | 只有布尔与集合，无版本号、无数值风险 | 部分已有 |
| 逐工具限流 / 租户配额 | 无 | 缺失 |
| ToolCall 一等模型（可查询、可统计） | 用 `ExternalEffect` + `AuditEvent` 近似，无独立表 | 部分已有 |
| 子 Agent 预算 | 完整（helper） | 已有 |
| 子 Bot 数量/权限继承 | 只有来源字段 | 缺失 |
| 跨 Space 协作的显式授权 | 存在跨租户写路径，审计依赖 `runAsSystem` | 冲突（需策略化） |
| 工作流编排定义/运行 | `packages/core/src/workflows/workflow-graph.ts` 仅有图调度原语，**无表、无契约、无执行器、无消费方** | 缺失 |

## 12. 业务能力盘点

### 12.1 Memory / 知识

- Markdown 记忆落在 Postgres：`MemoryDocument`（`schema.prisma:1902`）/`MemoryRevision`（1922），`MarkdownMemoryStore`（`packages/memory/src/index.ts:17`）。
- 检索是**子串匹配**，`score` 恒为 1（`packages/memory/src/index.ts:50-71`）；仓库无 pgvector、无 embedding 存储。
- 语义记忆外包给 provider：`supermemory / honcho / serenity / hindsight / mnemoverse`（`packages/adapters/src/providers/memory/*`），经 `memory-provider-factory.ts` 与 `routes/memory.ts` 配置。
- ACL：`spaceId` + `scope(bot|user)` + `botId`，RLS + 查询过滤双重约束。
- **无 KnowledgeBase / Document / Chunk / 向量索引**；企业知识库需新增模型与检索层。

### 12.2 MCP 与集成

- 传输：stdio 精确命令白名单 + Ella 安装目录校验（`mcp/mcp-transport.ts:329-359`）；远程仅 HTTPS，Streamable HTTP/SSE，主机与请求头白名单（163-240）。
- 远程调用做 DNS 固定、私网/元数据地址拒绝、代理分发（`mcp/remote-mcp.ts`）；上限 250 工具/20 页、30s 列表、6 分钟调用、15 分钟总计。
- OAuth broker 与 token vault：`mcp/mcp-oauth.ts`；表单式 elicitation：`mcp-elicitation.ts`；MCP App：`mcp-app.ts`。
- 自定义连接器四类源：`mcp | openapi | graphql | cli`（`apps/api/src/integrations/integration-catalog.ts:131`）；Composio、Pipedream 为已实现 provider。
- 插件市场：Cursor/xAI 注册表只作发现，安装按摘要固定（`integrations/plugin-marketplace.ts:50-52`）。
- 每个 MCP 赋值有工具允许清单（`mcp/mcp-tool-permissions.ts:2`）。
- **风险点**：“在所有 Space 可用”的 MCP 服务器把凭据存为 `Secret.spaceId = null`（`apps/api/src/integrations/mcp-servers.ts:310-318`），凭据天然跨租户共享，与“Secret 不得跨 Workspace”目标冲突。

### 12.3 Computer

- 契约 `SandboxProvider`（`packages/adapter-kit/src/interfaces.ts:108`），16 种 provider（`computers/computer-providers.ts:23`）。
- 能力描述 `sandboxKindCapabilities`（`computers/sandbox/sandbox-kind-capabilities.ts:24`）：`terminal, inPlaceUpdate, nativeShell, runsOnUserMachine, screen, serverHomeMount, serverOwnsStoredTeamHome, storedHomeIsBackup`。
- Docker 控制面是独立 supervisor（`infra/sandboxes/supervisor/src/routes.ts`）；屏幕代理 `apps/api/src/computers/screen-proxy.ts:9`。
- 桌面 host-computer 是完整子系统（`computers/host/*`，约 4.1k 行）。
- 文档明确：团队 Bot 文件夹是组织约定，**不是安全边界**（`docs/computer-runtime.md`）；同 Space 内 Bot 共享计算机/浏览器配置。

### 12.4 Routine

- `Routine`（`schema.prisma:1654`）：`crons[]`、`timezone`、`webhookEnabled`、`githubEnabled`、`messageProvider`、`emailSenders`、`watch`（文件/命令/工具/HTTP）、`nextRunAt`、退避计数。
- 触发器与调度：`routines/routine-triggers.ts:11`，协调扫描入队 `routine.wakeup`（`runs/wakeups/job-reconciler.ts:509`），按租户 Job 执行（`background-job-handlers.ts:232`）。
- 历史：`apps/api/src/routines/routine-runs.ts:9`。
- 没有工作流 DAG、没有跨 Bot 编排、没有人工审批节点。

### 12.5 Group / Thread

- `ChatGroup`/`ChatGroupMember`、`Thread`/`ThreadRead`/`Message`/`Event`；消息投递与已读、提醒、来电在 `packages/db/src/threads/*`。
- Bot 间接力与随访见 11.4；群成员变更发布 `space-changes` 与 roster 信号。

### 12.6 Pages / Artifacts / Board

- `Page`（`schema.prisma:2168`）：`visibility`、`shareTokenHash`、封存的 `shareSecretId`；`PageGrant`（2216）、`PageComment`、`PageRevisionRequest`。
- `Artifact`（2129）：版本化、哈希、对象存储键。
- 页面运行时在 `packages/page-kit/src`（编译/校验/运行/影子 DOM）。
- `Board`（2763）/`Ticket`（2777）/`TicketComment` 是**内部工作看板**：字段只有 `status/priority/assigneeBot/createdBy`，**无客户、请求人、SLA、渠道会话字段**。
- 页面分享是公开 bearer token，RLS 之外的可读入口。

### 12.7 审计与安全事件

- `AuditEvent`（896）以组织为归属，`spaceId` 可选；导出 NDJSON（`apps/api/src/account/audit-export.ts:45`、`packages/db/src/account/audit-events.ts:276`）；SIEM 转发 `AuditEventForwarding`（922）+ `adapters/src/webhooks/audit-forwarding.ts:41`。
- 记录点：组织/空间变更（`routes/organizations.ts`、`routes/spaces.ts`）、成员变更、工具调用（`run-tool-audit.ts`）、金库操作（`secrets/vault/*`）、删除与导出（`apps/api/src/account/*`）。
- `SecurityEvent` 由一张受审过程表声明（`apps/api/src/auth/security-audit.ts:19`）。
- `recordAuditEvent` 不抛错：写失败时整条事件落到日志 sink（`packages/db/src/account/audit-events.ts:76-79`）。
- 审计元数据只允许标量，内容型键被丢弃（同文件 44-47）。

### 12.8 计费与成本

- Stripe provider（`adapters/src/providers/billing/stripe/stripe-billing.ts`），Webhook（`apps/api/src/billing/billing-webhook.ts`）。
- 用量账本 `UsageRecord`（`schema.prisma:2272`）+ `packages/db/src/billing/usage.ts:23`。
- 额度：`ModelCreditAccount/Entry/Lot`（2875+）、`ComputerAllowanceGrant`、`SpeechAllowance/SpeechCost`、`SpendingLimit`、`PaymentWallet`（1554）/`Purchase`（1574）。
- 计划限制 `adapters/src/billing/plan-limits.ts`；席位计费存在（8.2），但**没有按席位的用量配额**。

### 12.9 消息渠道

- 平台：Slack、Teams、WhatsApp、Telegram、Lark/Feishu、Photon、Sendblue（`adapters/src/providers/messaging/*`，目录 `messaging/messaging-platforms.ts`）。
- 模型：`MessagingIdentity`（2476）、`MessagingInstallation`、`MessagingChannel(+Member)`、`MessagingOutbound`、`ExternalConversation`（2680）/`ExternalMessage`。
- 自动消息有专门的 prompt 与测试（`messaging/automated-messages.ts`），但**无客服工单/客户档案/SLA 路由**。

### 12.10 前端三端

- Web：`apps/web/src/pages` 234 个 `.tsx`（含测试），主要分区 `settings/`、`space/`、`shell/`、`integrations/`、`model-settings/`、`routines/`、`admin/`、`onboarding/`、`auth/`。
- 缓存键含 `[user, space]`（`apps/web/src/lib/query/query.ts:34`）；切换 Space 通过 epoch 重挂载（`pages/shell/space-switch.ts:39`），跨组织切换整页重载。
- 失效由服务端信号驱动（`lib/query/space-changes.ts`），无轮询。
- Mobile：`apps/mobile/app` 74 个 `.tsx` 屏幕，含 `new-organization.tsx`、`space-members.tsx`、`pages/`、`routines/`、`meetings/`。
- Desktop：Electron 薄壳加载 Web；桥接契约 `packages/contracts/src/clients/desktop.ts`。
- **授权是 UI 级**：页面可见性、名单操作、计算机接管按钮在前端隐藏；真正的边界是 RPC。企业版不得沿用“只藏入口”的做法。

### 12.11 测试与评测底座

- 评测：`packages/testkit/src/evals`（runner、grading、judge、measurement、step-accounting；20+ 套件，含 approval/group/memory/silence/customer-support）。
- 计算机回放：`packages/testkit/src/computers/computer-replay.ts` + Docker 测试。
- 拓扑：`packages/testkit/src/cli/topology.ts:8` 启动 compose。
- 隔离：`packages/testkit/src/product/authorization.test.ts:49,243` 枚举受保护 RPC 并断言跨空间隔离；RLS 在 `packages/db/src/database/row-security.postgres.test.ts`。
- 企业版新增的每个跨 Workspace 查询都应加入该枚举，而不是只写服务层单测。

## 13. 现有表 → 目标领域模型映射

| 目标领域 | 现有承载 | 判定 | 需要补的边界 |
|---|---|---|---|
| 租户 / 公司 | `Organization` + `BillingAccount` | 已有 | 租户级策略、SSO、API Key |
| 部门 / 组织树 | 无 | 缺失 | `Department`（或组织单元）+ 成员归属 |
| 成员 / 席位 | `Member`、`Invitation`、`ScimUser/Group` | 部分已有 | `Member.departmentId`、组→角色映射 |
| 角色 / 权限 | `Member.role`、`SpaceMember.role` 字符串 | 部分已有 | `Role`/`Permission` 表与策略引擎 |
| Workspace | `Space` + `SpaceMember` + `SpaceInvite` | 已有 | 统一 Resolver、RBAC 上下文 |
| Agent | `Bot` + `BotSection` + 技能/连接 | 已有 | 权限继承、组织级 Agent 目录 |
| Agent Run | `Run`/`Attempt`/`RunControlRequest`/`ExternalEffect` | 已有 | 可查询 ToolCall、租户配额 |
| Tool / ToolCall | 工具定义文件 + `ExternalEffect` + `AuditEvent` | 部分已有 | 工具清单版本、风险等级、调用表 |
| 审批 | `ActionApprovalRule`/`UserActionApprovalRule`/`ApprovalCard` | 已有（Agent 内） | 通用业务审批（删除/退款/群发） |
| 工作流 | `workflow-graph.ts` 原语，无表 | 缺失 | 定义/版本/运行/人工节点 |
| 知识库 | 无（只有 Markdown 记忆） | 缺失 | KB/Document/Chunk/索引 |
| 客户 / 联系人 | 无 | 缺失 | `Customer`/`Contact` + 渠道身份关联 |
| 客服工单 | `Board`/`Ticket`（内部看板） | 冲突（同名不同义） | 请求人、SLA、渠道路由 |
| 商品 / 订单 / 库存 | 无 | 缺失 | 电商域模型 |
| 支付 / 订阅 | `PaymentWallet`/`Purchase`/`ModelCredit*`/Stripe | 部分已有 | 订阅计划、退款单、幂等键 |
| 审计 | `AuditEvent` + `SecurityEvent` + SIEM 转发 | 已有 | 读操作与策略决策审计 |
| 集成 | `Connection`/`McpServer`/`CapabilityInstall`/`IntegrationProviderConfig` | 已有 | 租户级凭据隔离 |
| 消息渠道 | `Messaging*` + `ExternalConversation` | 已有 | 客服会话/SLA |
| 页面 / 产物 | `Page`/`PageGrant`/`Artifact` | 已有 | 组织级共享策略 |
| 计算机 | `Computer`/`ComputerRun`/`ComputerHomeVersion` | 已有 | Bot 间硬隔离（当前明确非边界） |

## 14. 四类判定汇总

### 14.1 已有（可直接复用，不新建）

1. 两级租户模型：Organization（公司边界）+ Space（数据/执行边界），含默认空间不变量与成员触发器。
2. Postgres RLS：`ella_app` 最小权限角色、87 张表策略、旁路密钥、分阶段 `app_rls_version()`。
3. 请求租户上下文：`runAsTenant`/`asSystem` + Prisma 扩展 + findUnique→findFirst 改写。
4. 认证：Better Auth + 组织插件 + SCIM + passkey + 签名 Bearer。
5. 组织/空间/成员/邀请 RPC 与审计。
6. Run 状态机、租约、检查点、幂等效果、控制请求。
7. 逐调用工具授权、审批卡、Auto Review、工具审计。
8. Helper 预算与多 Agent 基础。
9. MCP（stdio/远程）、OAuth、插件市场、四类连接器源。
10. 计算机沙箱与桌面 host-computer。
11. Routine 调度与失败退避。
12. Pages/Artifacts/Board 基础。
13. 用量/额度/钱包/购买账本。
14. 单流实时信号与三端共享契约。
15. 评测与跨空间隔离测试底座。

### 14.2 部分已有（可扩展，不重写）

| # | 能力 | 缺什么 |
|---|---|---|
| 1 | 角色 | 只有字符串角色；无权限表、无 Policy Engine、`Actor` 不带角色 |
| 2 | 组织治理 | 无部门、无组织级设置/策略、无每组织 IdP/API Key |
| 3 | 工具治理 | 无工具版本、风险等级、逐工具限流、调用表 |
| 4 | 审计 | 只覆盖变更与工具调用，缺读操作与策略决策 |
| 5 | 计费 | 有账户/额度/用量，缺订阅计划与席位配额 |
| 6 | 客服 | 有渠道与会话，缺客户档案、工单语义、SLA |
| 7 | 知识 | 有 Markdown 记忆，缺 KB/文档/切片/向量 |
| 8 | 工作流 | 有图调度原语，缺持久化与执行器 |
| 9 | 多 Agent | 有 helper 预算，缺子 Bot 上限与权限继承 |
| 10 | 隔离测试 | 有 RPC 枚举，缺组织级与跨租户负向矩阵 |

### 14.3 缺失（需要新增）

- `Department`/组织单元、`Role`/`Permission`/`RolePermission`/`MemberRole`。
- Policy Engine（集中决策）与权限快照。
- `KnowledgeBase`/`Document`/`Chunk`/检索索引。
- `WorkflowDefinition`/`WorkflowRun`/步骤与人工审批节点。
- `Customer`/`Contact`/客服工单（含请求人、SLA、渠道）。
- 电商域：`Product`/`Sku`/`Inventory`/`Order`/`Refund`。
- `ToolCall` 一等表与工具清单版本。
- 每租户 SSO/SAML、API Key/服务账号。
- 每租户 RPC/工具限流与配额。
- 组织级 RLS 与租户骨架表（`organization`/`member`/`space`/`space_member`/`invitation`）的策略缺口。

### 14.4 冲突（必须先消除或明确降级）

| # | 冲突 | 证据 | Phase 1 处理建议 |
|---|---|---|---|
| 1 | 注释仍称“Spaces are Better Auth organizations”，与 1:N 事实矛盾 | `packages/auth/src/index.ts:1131-1135` | 改注释与文档；保留 `/organization` 封锁 |
| 2 | `Org` 名字被用作“个人空间”语义 | `bootstrap-user.ts` 创建同名同 id 的 Organization+Space | 文档化不变量；新代码不得再依赖“同 id” |
| 3 | `runAsSystem` 693 处/188 文件，无策略校验 | 全仓 grep | 收口到受控入口 + 审计 + 按原因 allowlist |
| 4 | “所有 Space” MCP 凭据 `spaceId = null` | `integrations/mcp-servers.ts:310-318` | 改为租户级凭据显式声明，不与 Space 凭据混用 |
| 5 | 跨 Space Bot 消息以目标用户身份建 Run | `agents/agent-connections.ts:405` | 显式授权记录 + 审计事件 + 目标空间可见性 |
| 6 | `Ticket` 是内部看板，与企业“客服工单”同名不同义 | `schema.prisma:2777-2804` | 新模型另起名；禁止复用 `Ticket` 承载客户语义 |
| 7 | Bot 间文件夹/浏览器配置明确非安全边界 | `docs/computer-runtime.md` | 企业版若要求 Bot 隔离，需新能力或明确不支持 |
| 8 | 审批只覆盖 Agent 工具调用 | `run-tool-gate.ts` | 业务侧删除/退款/群发需独立审批与幂等 |
| 9 | 前端隐藏即“权限” | `apps/web` 页面可见性 | 所有新能力必须服务端强制 |
| 10 | Web 切换 Space 不清理旧空间缓存（键隔离但驻留内存） | `lib/query/query.ts:226` | 切换时清理或按 epoch 丢弃 |

## 15. 第 24 节源码定位清单

| # | 主题 | 事实位置 | 判定 |
|---|---|---|---|
| 1 | Prisma Schema / 迁移 | `packages/db/prisma/schema.prisma`（149 model，0 enum）；`packages/db/prisma/migrations/*`（335 目录，15 个 `-- deferred`） | 已有 |
| 2 | RLS | `packages/db/src/database/row-security.ts`；`20261021140000_row_level_security`、`20261022120000_row_level_security_tenant_tables`、`20261114120000_rls_bypass_key*` | 已有（骨架表缺口） |
| 3 | Auth | `packages/auth/src/index.ts`（插件 486-536，`isBlockedAuthPath` 1132）；`packages/auth/src/oidc.ts:13`；`apps/api/src/app/mount-http.ts:486-497` | 部分已有 |
| 4 | API | `apps/api/src/router.ts:187`；`packages/contracts/src/rpc/app-contract.ts:24`；`apps/api/src/routes/*` | 已有 |
| 5 | Agent | `packages/adapters/src/runtime/pi/pi-runtime.ts:121,617`；`runs/executor/executor.ts:32`；`runs/turn/run-turn.ts:48` | 已有 |
| 6 | Tools | `packages/adapters/src/tools/builtin*.tool-definition.ts`；`runs/tools/run-tools.ts:55`；`runs/tools/run-tool-gate.ts` | 已有 |
| 7 | Worker | `apps/worker/src/index.ts`（479-482 进程级系统上下文）；`runs/wakeups/wakeup.ts:58`；`background-job-handlers.ts:74` | 已有（旁路待治理） |
| 8 | Memory | `packages/memory/src/index.ts:17,50`；`packages/adapters/src/providers/memory/*`；`routes/memory.ts` | 部分已有 |
| 9 | Integration | `packages/adapters/src/mcp/*`；`apps/api/src/integrations/*`；`providers/integration/{composio,pipedream}` | 已有（凭据隔离缺口） |
| 10 | Computer | `packages/adapter-kit/src/interfaces.ts:108`；`computers/computer-providers.ts:23`；`infra/sandboxes/supervisor/src/routes.ts` | 已有 |
| 11 | Routine | `schema.prisma:1654`；`packages/adapters/src/routines/*`；`runs/wakeups/job-reconciler.ts:509` | 已有 |
| 12 | Group | `schema.prisma` 的 `ChatGroup*`/`Thread*`；`packages/db/src/threads/*`；`bots/group-handoff.ts:157` | 已有 |
| 13 | Pages | `schema.prisma:2129,2168,2216`；`packages/page-kit/src`；`apps/api/src/routes/pages.ts` | 已有 |
| 14 | Audit | `packages/db/src/account/audit-events.ts`；`apps/api/src/account/audit-export.ts:45`；`adapters/src/webhooks/audit-forwarding.ts:41` | 部分已有 |
| 15 | Billing | `adapters/src/providers/billing/stripe/*`；`packages/db/src/billing/*`；`schema.prisma:500,1554,1574,2272,2875` | 部分已有 |
| 16 | Web / Desktop / Mobile | `apps/web/src/pages`（234 tsx）；`apps/desktop/src/main`（Electron 薄壳）；`apps/mobile/app`（74 tsx） | 已有 |

## 16. Phase 1 前置结论与风险

### 16.1 结论

1. **企业版不是绿地项目**：租户、RLS、Run、审批、审计、计费、渠道均已存在，Phase 1 的主要工作是“收口与补齐”，而不是“重建平台”。
2. **最优先的不是新表，而是三处收口**：
   - 统一 Workspace Resolver + 权限上下文（替代分散解析与前端标志）；
   - 单一 Policy Engine（消除 API handler 内的权限 if/else，`Actor` 携带角色与能力）；
   - `runAsSystem` 治理（受控入口、原因 allowlist、审计）。
3. **RLS 已覆盖业务表，但未覆盖租户骨架**：`organization`/`member`/`space`/`space_member`/`invitation` 依赖应用层校验；企业版跨租户负向测试必须同时覆盖这些表。
4. **Secret 跨租户共享是现实存在的路径**（“所有 Space”MCP 凭据），必须在 Phase 1 与服务端凭据模型一起修正，否则“Secret 不得进前端/日志/payload”只能部分成立。
5. **客服与电商是真正的缺失域**，且 `Ticket` 名称已被内部看板占用；新模型必须另起命名，不能复用。
6. **工作流有原语无产品**：`workflow-graph.ts` 未被任何运行时消费，可直接作为新 Workflow 执行器的内核，但不要误记为“已有工作流”。

### 16.2 Phase 1 必须一起交付的边界

- Workspace Resolver 契约（Web/Desktop/Mobile 共用，经 `@ella/contracts`）。
- Policy Engine 的服务端入口与拒绝语义（`ClientError` + 稳定 code）。
- `runAsSystem` 收口清单与审计事件。
- 租户骨架表的负向测试：每个跨 Workspace 查询至少一条“另一 Space 不可见/不可写”。
- 数据迁移约束：幂等、可 dry-run、先备份；删除列/表沿用 `-- deferred` 两阶段；不得在同一 PR 改 `CHANGELOG.md` 或翻译目录。
- Secret 边界：新增含 `cipher` 的列必须登记 `packages/adapters/src/secrets/secret-holder-columns.json`。

### 16.3 需产品/架构确认的开放问题

1. Organization 与“公司账号”是否一一对应；个人账号是否允许升级为企业组织（现为独立 Organization）。
2. 部门是否影响数据可见性，还是仅用于管理与计费。
3. 组织级 SSO 是每组织一份配置，还是允许“组织组”共享。
4. 客服工单与内部看板是否需要互相转换，还是彻底分离。
5. Bot 之间是否需要强隔离（当前文档明确“不是安全边界”）。
6. 子 Bot 是否需要权限继承与数量上限。
7. 工作流是否需要人工节点与外部事件节点（当前只有图调度原语）。

### 16.4 审计本身的限制

- 本次未启动数据库，未执行迁移，未运行测试；所有结论来自源码与迁移 SQL 静态阅读。
- 未审计 `apps/www`（营销站）与私有 `ellabot/marketing` 仓库。
- 未覆盖部署环境（K8s/Compose）的运行时策略；本文只描述代码事实。

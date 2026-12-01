# Enterprise Admin / Billing / SSO / Operations V11 - Product Requirements Document

## Overview
- **Summary**: 在现有 Workspace / Tenant / Auth / Authorization / Audit / Queue / Observability 之上，建立统一的企业管理后台：企业概览、组织与成员、角色权限与安全策略、SSO、SCIM、用量计量、账单账本、配额与预算、审计中心、运维监控与告警。
- **Purpose**: 让企业客户可以自助管理成员与权限、接入企业身份、核算用量与费用、审计敏感操作、运维排障，而不是依赖平台内部脚本或直接查库。
- **Target Users**: 企业 OWNER / ADMIN / SECURITY_ADMIN / BILLING_ADMIN / AUDITOR；平台运维人员。

## Goals
- 企业成员、角色、资源权限可管理，权限变更即时影响后续请求与 Worker 执行。
- SSO 登录严格校验 Issuer / Audience / Signature / Expiration / Nonce / State / Redirect URI。
- SCIM 同步幂等、可审计；禁用后会话撤销、权限失效、后续执行阻断。
- 用量可追溯到 Run / Task，计量规则有版本，账单可核算、可调整、可审计。
- 配额与预算并发扣减正确，耗尽行为明确。
- 审计记录不可被普通管理员修改，查看按权限脱敏。
- 运维中心可观测队列、Worker、失败与超时任务，且不泄露 Secret 或无权对话。
- 不新建第二套权限引擎、审计系统、队列或计费执行系统。

## Non-Goals
- 不新增第二套 RBAC / Policy 引擎、审计存储、Job Queue、Worker 或支付执行系统。
- 不在缺乏产品定价决策时固定所有计费规则（文档 §6.1 明确）。
- 不通过直接修改历史用量事件来修正账单金额。
- 不允许管理员绕过权限校验任意重放外部副作用任务。
- 不把估算值展示成真实扣费数据。

## Background & Context（V11.0 现状审计结论）

审计对象：`packages/db/prisma/schema.prisma`、`packages/core/src/authorization`、`packages/contracts/src/{authorization,admin}`、`packages/db/src/{authorization,account,billing}`、`packages/auth/src`、`apps/api/src/{routes,app,http,billing,account}`、`apps/worker/src`、`packages/adapter-kit/src/{background-jobs,payments}.ts`、`apps/web/src/pages/settings`。

结论：**V11 文档中约 65% 已存在**。RBAC、SCIM 2.0（含组同步）、OIDC SSO、成员停用与会话撤销、用量幂等记录、Stripe 账单、append-only 审计、平台管理权限、健康端点都已落地。真正缺口是「按组织的 SSO 策略、企业角色模板、企业概览聚合、账单账本、计量规则版本、运维中心、告警」。

### 已存在（复用，不重建）

| 文档概念 | 仓库现有实现 | 位置 |
|---|---|---|
| 企业组织 | `Organization`（`kind`、members、invitations、spaces、authorizationRoles/Departments/PolicyState） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L480-L507) |
| 成员 / 邀请 / Space | `Member`、`Space`、`SpaceMember`、`SpaceInvite`、`Invitation` | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L669-L895) |
| RBAC 系统角色 | `owner` / `admin` / `member` / `guest` + `systemRolePermissions()` | [roles.ts](file:///Users/likai/Desktop/Ella/ella/packages/core/src/authorization/roles.ts#L3-L99) |
| 自定义角色 / 部门 / 授权 | `AuthorizationPermission` / `AuthorizationRole` / `AuthorizationRolePermission` / `AuthorizationDepartment` / `AuthorizationMemberRole` / `AuthorizationMemberDepartment` / `AuthorizationPolicyState` | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L669-L781)、[authorization.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/authorization/authorization.ts#L3-L220) |
| 授权决策 | `resolveAuthorizationContext()` + `buildAuthorizationSubject()`（系统角色 ∪ 自定义角色 ∪ 部门，带策略版本） | [context.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/authorization/context.ts#L21-L83)、[subject.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/authorization/subject.ts#L20-L62) |
| SSO（OIDC） | discovery、授权 URL、nonce 校验、id_token 校验（issuer/audience/expiry）、subject 绑定、reauth | [oidc.ts](file:///Users/likai/Desktop/Ella/ella/packages/auth/src/oidc.ts#L11-L261) |
| SCIM 2.0 | `@better-auth/scim`，路由 `/api/auth/scim/v2/*`；用户创建/更新/停用、组同步映射为自定义角色 | [directory.ts](file:///Users/likai/Desktop/Ella/ella/packages/auth/src/directory.ts#L31-L174)、[directory-groups.ts](file:///Users/likai/Desktop/Ella/ella/packages/auth/src/directory-groups.ts#L30-L144)、[mount-http.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/app/mount-http.ts#L449-L498) |
| 成员停用 | `deactivatedAt` + `settleDirectoryChange()` 撤销 session / 设备 / 推送 / 会议日历 / 通话设备 / 消息链接 / Bot 屏幕 | [account-status.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/account/account-status.ts#L26-L121) |
| 用量计量 | `UsageRecord`（provider/model/tokens/`costUsd`/`runId`/`botId`/`costSource`/`pricingVersion`）+ `recordUsage` 幂等（`createMany` `skipDuplicates` + `callId @unique`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2563-L2605)、[usage.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/billing/usage.ts#L23-L117) |
| 计费与额度 | `BillingAccount`、`Payment`、`PaymentWallet`、`SpendingLimit`、`BillingAuditEvent`（`BigInt amountMicros`）、`ModelCreditLot`（micros）；Stripe provider + 账单 webhook | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L509)、[billing-webhook.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/billing/billing-webhook.ts#L22-L50)、[stripe-billing.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/providers/billing/stripe/stripe-billing.ts#L186-L209) |
| 支付幂等 | `PurchaseRequest.idempotencyKey` | [payments.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/payments.ts#L60-L70) |
| 审计 | `AuditEvent` append-only（唯一删除路径为保留期清理）+ `recordAuditEvent` / `tryRecordAuditEvent` / `recordAuditEventInTransaction`；作用域解析（平台 / 组织 / 个人组织 / 不记录） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L1001-L1029)、[audit-events.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/account/audit-events.ts#L32-L220) |
| 审计 UI | `OrganizationSettingsPanel` 的 "Activity log" → `AuditLog` 页面 | [OrganizationSettingsPanel.tsx](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/settings/OrganizationSettingsPanel.tsx#L65-L165) |
| 平台管理权限 | `ADMIN_PERMISSIONS` 12 项（dashboard/users/organizations/devices/runs/models/audit/plugins/settings） | [access.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/admin/access.ts#L4-L17) |
| 管理 API | `admin.access`、`admin.dashboard`（`DASHBOARD_READ`，按 `AUDIT_READ` 附带审计） | [admin.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/routes/admin.ts#L155-L173) |
| 健康端点 | `/health`（常量）、`/internal/health`（部署细节）；Worker health 文件 | [health.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/http/health.ts#L39-L40)、`apps/worker/src/health.ts` |
| 后台任务 | `BackgroundJob` 种类注册与派发；内存队列暴露 pending / ordered 可见性 | [background-jobs.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/background-jobs.ts#L19-L189)、[in-memory-job-queue.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/wakeups/in-memory-job-queue.ts#L84-L188) |
| 租户隔离 | `ROW_SECURITY_MODELS` | [row-security.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/database/row-security.ts) |

### 缺失（V11 必须实现）

- **G1 无 SAML 2.0**：只有 OIDC（`packages/auth/src/oidc.ts`），全仓无 SAML / Assertion 解析。
- **G2 无按组织的 SSO 配置与策略**：无 `SsoConfig` 类模型、无 IdP 元数据管理、无登录域名限制、无强制 SSO 策略；OIDC 目前是部署级配置。
- **G3 企业角色模板不足**：只有 `owner/admin/member/guest` 四个系统角色。文档 9 个角色中的 `SECURITY_ADMIN`、`BILLING_ADMIN`、`AGENT_MANAGER`、`KNOWLEDGE_MANAGER`、`WORKFLOW_MANAGER`、`AUDITOR` 没有内置模板（只能用自定义角色手工搭建）。
- **G4 无企业概览聚合**：`admin.dashboard` 是平台级；没有按组织聚合成员数、活跃成员、Agent 数、Agent/Workflow 运行量、知识文档数、渠道消息量、Token/模型用量、费用、失败率与健康状态。
- **G5 无账单账本**：无 Invoice / 账本明细 / 调整记录 / 退款模型。且金额精度不一致：`Payment.amount`、`SpendingLimit.amount` 为 `Int`，而 `BillingAuditEvent.amountMicros`、`ModelCreditLot` 为 `BigInt micros`。
- **G6 无计量规则版本与补算归档**：`UsageRecord` 幂等，但没有 `meteringRuleVersion`、没有延迟到达补算、没有账期归档。
- **G7 无运维中心**：无队列积压 / Worker 健康 / 失败任务 / 超时任务 / 运行时长 / Tool 成功率 / Connector 健康 的查询 API 与界面；只有 `/health`、`/internal/health` 与内存队列内省。
- **G8 无告警与事件**：全仓无 alert / incident 模型与通知路径。
- **G9 审计缺少按查看者权限的字段级脱敏与受控导出**：`AuditLog` 已存在，但未见按查看者权限对详情脱敏，也未见受控导出。
- **G10 配额并发扣减缺少显式验证**：`SpendingLimit` / `ModelCreditLot` 存在，但未见并发扣减的负向测试。

### 复用映射（文档对象 → 采用方案）

| 文档对象 | 采用方案 | 是否新增模型 |
|---|---|---|
| 管理端角色 | 复用 `AuthorizationRole`；新增内置角色模板常量（不新建权限引擎） | 否 |
| 企业管理模块 | 复用 `Organization` / `Member` / `Invitation` / `SpaceMember` | 否 |
| SSO | 复用 `packages/auth` OIDC；新增按组织的 SSO 配置与策略 | **是** |
| SCIM | 复用 `@better-auth/scim` + `directory.ts` / `directory-groups.ts` | 否 |
| Usage Event | 复用 `UsageRecord`（`callId` 唯一即幂等键）；补 `meteringRuleVersion` | 否（仅加列） |
| Billing Ledger | 复用 `BillingAuditEvent`（micros）+ `Payment` / `BillingAccount`；新增账本明细、调整、退款 | **是** |
| Quota / Budget | 复用 `SpendingLimit` / `ModelCreditLot` / 现有预算停止事件 | 否 |
| 审计中心 | 复用 `AuditEvent` + `recordAuditEvent` + `AuditLog` | 否 |
| 运维中心 | 复用 `BackgroundJob` + Worker health + `Run`/`ExternalEffect` 查询 | 否 |
| 告警 | 新增最小 `OperationsAlert`（或复用现有通知系统，按最小复杂度选择） | **待定** |

## Functional Requirements

- **FR-1 企业概览**：按组织聚合成员数、活跃成员、Agent 数、Agent/Workflow 运行量、知识文档数、渠道消息量、Token/模型用量、费用、失败率与健康状态。每个指标必须标注数据来源；不可用的指标返回 `unavailable`，不得以 0 或估算值冒充真实数据。
- **FR-2 组织与成员**：企业资料、成员邀请与过期、加入与退出、禁用成员、角色分配、Space 分配、成员活动记录。离职处理：禁止新建会话与执行、撤销登录会话、撤销或重新分配连接授权、列出其创建的 Agent / Workflow / 资源，且不删除需保留的审计记录。
- **FR-3 权限管理**：提供文档 §2 的 9 个角色模板（`OWNER`/`ADMIN`/`SECURITY_ADMIN`/`BILLING_ADMIN`/`AGENT_MANAGER`/`KNOWLEDGE_MANAGER`/`WORKFLOW_MANAGER`/`AUDITOR`/`MEMBER`）作为**默认权限模板**，落到现有 `AuthorizationRole`；最终授权仍由现有权限系统判断（不新建引擎）。权限变更即时影响后续请求与 Worker 执行。
- **FR-4 SSO**：OIDC 复用现有实现；新增按组织的 SSO 配置（issuer / client / scopes / 元数据）、登录域名限制、强制 SSO 策略、IdP 发起与 SP 发起登录（按实现范围）、用户映射与登录失败审计。必须校验 Issuer / Audience / Signature / Expiration / Nonce / State / Redirect URI；不得接受未签名或未验证的身份声明。SAML 2.0 按 OQ-1 决定是否首期。
- **FR-5 SCIM**：复用现有用户/组同步；保证请求幂等；禁用用户后触发会话撤销、权限失效与后续执行阻断（已有 `deactivateAccount` 路径，补测试与审计）。
- **FR-6 Usage Event 与 Metering**：统一用量事件语义，`quantity` 使用精确数值类型（micros，禁止浮点累计）；事件幂等、可追溯到 Run / Task、记录 model / provider / usageType / 计量规则版本；支持延迟到达补算与账期归档。
- **FR-7 Billing Ledger**：区分原始用量事件、计费规则、账单明细、发票或支付记录、调整记录、退款记录。账单金额不得通过修改历史用量事件修正，只能以调整记录形成可追溯变更。
- **FR-8 Quota / Budget**：复用现有 Quota / Policy；支持 Workspace / 用户 / Agent / Workflow / 单次 Run / 模型上限与告警阈值；并发扣减正确；预算耗尽行为必须显式配置（阻断 / 降级 / 等待 / 审批）。
- **FR-9 审计中心**：展示登录与认证、成员权限变化、Agent 发布、Workflow 发布、Connector 授权、Secret 轮换、高风险 Tool 调用、人工审批、数据导出、计费变更、管理员操作。审计记录不可被普通管理员修改；查看按查看者权限脱敏。
- **FR-10 运维中心**：Task/Run/Attempt 状态、Worker 健康、队列积压、失败与超时任务、Agent 运行时延、Tool 调用成功率、Connector 健康。故障处理：查看失败任务、安全重试、取消任务、重新授权、事件追踪、Trace 跳转、错误详情脱敏。**不得在无权限校验下任意重放外部副作用任务**。
- **FR-11 告警**：队列积压、Worker 离线、错误率过高、Provider 不可用、费用异常、配额接近上限、Connector 授权过期、Webhook 失败、Workflow 长时间等待审批。
- **FR-12 API**：Organization / Workspace、Members / Invitations、Roles / Permissions、SSO Configuration、SCIM Provisioning、Usage / Metering、Subscription / Invoice、Quota / Budget、Audit Events、Operations / Health、Alerts / Incident，沿用仓库现有 RPC 风格。
- **FR-13 前端**：按文档 §10 导航结构扩展企业管理后台；Web / Desktop / Mobile 共用 contracts 与 API。

## Non-Functional Requirements
- **NFR-1 Reuse**：不新增第二套权限引擎、审计存储、队列、Worker 或支付系统。
- **NFR-2 Isolation**：所有新增表显式含 `organizationId` 或 `spaceId` 并注册 RLS；企业成员隔离有 PostgreSQL 负向测试；管理员不能突破个人与企业数据隔离。
- **NFR-3 Precision**：金额与用量以 micros 整数累计；禁止浮点累计误差。
- **NFR-4 Idempotency**：SCIM、用量事件、配额扣减、账单调整均幂等。
- **NFR-5 Auditability**：审计 append-only；调整与退款形成可追溯链路；高风险管理员操作写审计。
- **NFR-6 Secrets**：运维界面不得泄露 Secret 或无权访问的对话；错误详情脱敏。
- **NFR-7 Compatibility**：迁移 additive 且 previous-release-safe；删列首行 `-- deferred`。
- **NFR-8 No Polling**：客户端不轮询；写入后经 realtime fanout 发窄信号。

## Constraints
- **Technical**：`pnpm checks` 必须通过；格式化用 Biome；JSON 列 `readJsonColumn`；不新增手写 lease/claim/attempt 列。
- **Dependencies**：企业概览的 Agent/Workflow/渠道指标依赖 V6/V8/V9 落地；缺失时对应指标返回 `unavailable`。
- **Working Tree**：不触碰未提交的 V7/V9/V10 改动与无关 BEUI/UI 改动；不提交。
- **Docs**：不编辑 `CHANGELOG.md`；不在 feature PR 里运行 `intl:extract`。

## Assumptions
- 现有 OIDC 与 SCIM 已满足大部分标准协议要求，V11 主要补「按组织的配置与策略」。
- `AuditEvent` 的 append-only 语义已足够，V11 只补查看侧脱敏与导出控制。
- 计费不新增执行系统，账本以 `BillingAuditEvent` micros 为准。

## Open Questions
- **OQ-1（影响 FR-4 / V11.3）**：SAML 2.0 是否纳入首期？默认否（仅 OIDC + 企业配置），SAML 按客户需求单列。
- **OQ-2（影响 FR-3 / V11.2）**：9 个企业角色是否作为系统内置角色模板写入代码与迁移（可开箱使用），还是仅提供文档化的自定义角色示例？默认内置模板。
- **OQ-3（影响 FR-7 / V11.6）**：是否把 `Payment.amount` / `SpendingLimit.amount` 从 `Int` 迁移到 micros（需要 backfill 与双读窗口）？默认是，但分阶段。
- **OQ-4（影响 FR-10 / V11.9）**：运维中心是否允许管理员重放外部副作用任务？默认禁止任意重放，只允许在工具原有幂等键保护下重试。
- **OQ-5（影响 FR-7 / V11.6）**：发票是自建 `Invoice` 模型，还是仅镜像支付提供方的发票对象？默认镜像，避免双源。

## Acceptance Criteria
- **AC-1** 企业成员、角色和资源权限可管理，权限变更即时生效。
- **AC-2** SSO 登录正确验证身份（含伪造签名 / 过期 / 错误 audience / 重放 nonce 负向用例）。
- **AC-3** SCIM 同步幂等且可审计；禁用后会话撤销与执行阻断可验证。
- **AC-4** 用量数据可追溯到执行记录（Run / Task / callId）。
- **AC-5** 账单可核算、可调整、可审计；金额精度无浮点误差。
- **AC-6** 预算与配额并发扣减正确。
- **AC-7** 管理员不能突破个人与企业数据隔离。
- **AC-8** 运维人员不能通过监控界面泄露 Secret 或无权访问的对话。

# 07 集成授权（V4 E3）

> 类型：实施记录
>
> 基线 Commit：0647f2edca5322f3269ab79f8eb0ec0af46e67f4
>
> 范围：Organization Integration Grant 的表结构、RLS、权限目录、仓储、纯函数判定器、RPC、撤销即时生效与跨组织隔离测试。

## Task ID

E3：Integration Grant（E3-01 至 E3-08）

## 基线 Commit

`0647f2edca5322f3269ab79f8eb0ec0af46e67f4`。E1 的集成资源与 E2 的企业凭证已在该提交链中独立完成。

## 目标

为企业集成资源增加按主体（角色、部门、成员、Agent、Space）的授权：允许或拒绝该主体使用整个集成，或只允许/禁止其中若干 Tool。判定满足三条不变量：

1. 拒绝优先于允许，且一个未列工具清单的拒绝授权直接拒绝整个集成。
2. 授权只在本 Organization 内匹配，其他组织的 Grant 永不参与判定。
3. 过期 Grant 视为不存在，撤销在下一次判定时立即生效，不做缓存。

## 源码证据

- `packages/core/src/authorization/roles.ts`：`systemRolePermissions()` 与 `ADMIN_PERMISSIONS` / `MEMBER_PERMISSIONS`；`systemRoleFor()` 决定系统角色键。
- `packages/db/src/authorization/context.ts`：`resolveAuthorizationContext()` 读取成员、Space 成员、自定义角色、部门与策略版本，产出 `roleIds` / `departmentIds`。
- `packages/db/src/authorization/subject.ts`：`buildAuthorizationSubject()` 合并系统角色与自定义角色权限，`roleIds` 含系统角色 ID 与命中的自定义角色 ID。
- `packages/db/src/integrations/organization-integrations.ts`：`requireOrganizationIntegrationManager()` 复用 V3 `organization:manage` 与 `kind === "enterprise"` 校验。
- `packages/db/src/account/audit-events.ts`：`recordAuditEventInTransaction()` 在业务事务内写审计。
- `packages/db/prisma/migrations/20270101170000_organization_integration_grants/migration.sql`：权限目录补种、系统角色权限回填、Grant 表与 RLS。
- `packages/core/src/integrations/organization-integration-grant-resolver.ts`：纯函数判定器，供模拟与运行时共用。

## 现有模块与调用链

- 授权：`asTenant()` → `resolveAuthorizationContext()` → `buildAuthorizationSubject()` → `evaluateAuthorization()`；`organization:manage` 决定能否管理 Grant。
- 权限目录：`authorization_permissions` 是 `authorization_role_permissions` 的外键目标；新权限键必须先有目录行，自定义角色才能引用。
- 审计：`recordAuditEventInTransaction()` 与 `AuditEvent`，本 Epic 使用 `organization.integration.grant.*` 与 target `organization_integration_grant`。
- 实时刷新：客户端不轮询，写提交后 `deps.events.publishOrganizationChange()` 发出无内容信号。

## 改造策略

| 项目 | 策略 |
| --- | --- |
| V3 RBAC | REUSE：Grant 只消费现有 `AuthorizationSubject` 的 `roleIds` / `departmentIds`，不新建授权引擎 |
| 权限目录 | EXTEND：新增 12 个 `integration*` 权限键并回填系统角色 |
| Grant 表 | NEW：`OrganizationIntegrationGrant`，复合外键锁定集成与组织 |
| 判定器 | NEW：`resolveOrganizationIntegrationGrant()` 纯函数，拒绝优先、过期忽略、跨组织不匹配 |
| 模拟 | NEW：`simulateOrganizationIntegrationGrant()` 复用同一判定器 |
| 运行时校验 | NEW：`resolveOrganizationIntegrationGrantForSubject()` 每次读取 Grant，撤销即时生效 |
| RPC | EXTEND：`organizations.integrations.grants.{list,create,update,remove,simulate}` |
| resourceScope / service_identity | DEFER：文档未给出语义与底层身份模型，本 Epic 不实现 |
| Console 与灰度 | DEFER：属于 E6 与 E7 |

## 真实文件路径

- `packages/contracts/src/integrations/organization-integration-grants.ts`
- `packages/contracts/src/authorization/authorization.ts`
- `packages/contracts/src/spaces/spaces-rpc.ts`
- `packages/contracts/src/index.ts`
- `packages/core/src/integrations/organization-integration-grant-resolver.ts`
- `packages/core/src/integrations/organization-integration-grant-resolver.test.ts`
- `packages/core/src/authorization/roles.ts`
- `packages/core/src/index.ts`
- `packages/db/prisma/schema.prisma`
- `packages/db/prisma/migrations/20270101170000_organization_integration_grants/migration.sql`
- `packages/db/src/database/row-security.ts`
- `packages/db/src/integrations/organization-integration-grants.ts`
- `packages/db/src/index.ts`
- `apps/api/src/routes/organization-integrations.ts`
- `apps/api/src/integrations/organization-integration-grants.postgres.test.ts`
- `apps/web/src/components/spaces/authorization-labels.ts`
- `apps/mobile/lib/spaces/authorization-labels.ts`

## Schema / Migration

表 `organization_integration_grants`：

- `principalType` ∈ `role | department | member | agent | space`（CHECK）。
- `permissionMode` ∈ `allow | deny`（CHECK），默认 `allow`。
- `allowedTools` / `deniedTools` 为 `TEXT[]`，空允许清单表示整个集成/全部工具。
- `expiresAt` 可空，写入时只接受未来时间。
- 复合外键 `(integrationId, organizationId)` → `organization_integration_resources(id, organizationId)`，级联删除。
- 复合外键 `(organizationId, createdByUserId)` → `member(organizationId, userId)`，删除受限。
- 唯一键 `(integrationId, principalType, principalId, permissionMode)`，同一主体可各有一条允许与拒绝。
- RLS：租户 SELECT 按 `app_current_organization_id()`；INSERT/UPDATE/DELETE 要求 `app_can_manage_organization()`；系统旁路策略存在。

同一迁移补种 12 个权限键（`integration:read|discover|use|manage|share|rotate|revoke`、`integration_tool:discover|execute|execute_write|execute_external_send|execute_destructive`），并为既有 `owner` / `admin` / `member` 角色回填对应权限。迁移为纯前向增量。

## API / RPC

`organizations.integrations.grants`：

- `list`：要求管理者权限，返回该集成的全部 Grant。
- `create`：校验主体属于本组织（角色、部门、成员、Agent、Space），重复主体同模式返回 `CONFLICT`，过去时间返回 `BAD_REQUEST`。
- `update`：至少一个字段；改变模式时检查唯一键冲突。
- `remove`：删除后审计。
- `simulate`：用与运行时相同的判定器返回 `allowed` / `reason` / `grantIds` / `deniedBy`。

所有写操作提交后调用 `deps.events.publishOrganizationChange(organizationId)`，客户端据此重读。

## Runtime / Adapter

- `resolveOrganizationIntegrationGrantForSubject()`：解析调用者授权上下文后读取该集成的最新 Grant 并判定。不缓存，因此撤销与过期在下一次调用即生效；供后续 E5 Connector Runtime 与 `run-tool-gate.ts` 调用。
- 判定器是纯函数，模拟与运行时共用同一语义，避免“模拟通过、实际拒绝”。

## Web / Mobile / Desktop

本 Epic 不新增界面。Web 与移动端的权限标签表补齐 12 个键，保证 `Record<AuthorizationPermissionKey, string>` 完整；控制台展示属于 E6。

## 授权与安全边界

- 管理写操作先 `requireOrganizationIntegrationManager()`，再在事务内校验集成属于本组织；授权在任何外部副作用之前。
- 跨组织读写集成或主体一律 `NOT_FOUND`，不泄露其他组织是否存在该资源；个人 Workspace 返回 `FORBIDDEN`。
- 判定器额外校验 `grant.organizationId === subject.organizationId`，即使数据层被绕过也不会命中其他组织的 Grant。
- 审计只记录主体类型、主体 ID、模式与集成 ID，不含任何 Secret 或凭证材料。
- Grant 只影响工具可见性，不替代 `organization:manage`；管理操作仍需 V3 权限。

## 测试

- `packages/core/src/integrations/organization-integration-grant-resolver.test.ts`：7 个用例，覆盖成员允许、联合允许与工具不受允许、拒绝优先、整集成拒绝、过期与其他组织忽略、Agent/Space 主体、模拟主体构造。通过。
- `packages/core/src/authorization/*`：角色、权限、策略共 21 个用例通过，确认新权限键与系统角色一致。
- `apps/api/src/integrations/organization-integration-grants.postgres.test.ts`（`VERIFY_DATABASE=1`，3 个用例通过）：
  - 生命周期：创建去空格与去重、重复 `CONFLICT`、过去时间 `BAD_REQUEST`、更新、空更新 `BAD_REQUEST`、列表、模拟允许/工具不受允许/无 Grant、删除，审计按序为 created/updated/deleted。
  - 判定：角色 + 部门 + 成员 + Agent + Space 联合允许；成员拒绝工具优先于允许；Agent 授权命中与未命中；全部 Grant 过期后为 `no_grant`；撤销后下一次判定不再包含该 Grant。
  - 隔离：跨组织列表/写入 `NOT_FOUND`，普通成员 `FORBIDDEN`，个人 Workspace `FORBIDDEN`，跨组织角色/部门/成员/Space/Agent 主体 `NOT_FOUND`，租户直查只能看到本组织行。
- `pnpm checks`：171 个仓库检查通过。

## 迁移 / 回滚

前向迁移。回滚代码不读取新表，旧版本继续工作；权限目录新增行对旧代码无害。需要彻底删除时按仓库规则另写 `-- deferred` 删除迁移。

## 验收

- E3-01：Grant 只属于 Organization，复合外键锁定集成与组织。
- E3-02：支持 role / department / member / agent / space 五类主体，并在写入时校验主体归属。
- E3-03：允许与拒绝可同时存在，拒绝优先；未列工具的拒绝即整集成拒绝。
- E3-04：`allowedTools` / `deniedTools` 为空表示全部；非空时按工具名精确匹配，支持 `*`。
- E3-05：`expiresAt` 只接受未来时间，过期在判定时视为不存在。
- E3-06：撤销未缓存，下一次判定立即生效。
- E3-07：模拟与运行时共用判定器，结果一致。
- E3-08：RPC、审计与测试确认跨组织不可见，且不泄露 Secret。

## 遗留风险

- `resourceScope` 与 `service_identity` 主体未实现：文档未定义其判定语义与底层身份模型，留待后续 Epic 补充；当前枚举不包含它们，避免出现永远无法命中或永远允许的 Grant。
- 运行时接入尚未发生：`run-tool-gate.ts` 与 Connector Runtime 的调用属于 E5，本 Epic 只提供判定入口与测试。
- 自定义角色对新权限键的引用依赖迁移补种；新建组织的权限目录由 `ensureOrganizationAuthorization()` 写入，二者需在 E6 控制台一起验证。

# 06 企业凭证绑定（V4 E2）

> 类型：实施记录
>
> 基线 Commit：ab08988945f090c3f8065ba8663418ed496e95f6
>
> 范围：Organization Integration Credential 的表结构、RLS、仓储、生命周期、Secret Store 复用、轮换撤销、告警失效与不泄露测试。

## Task ID

E2：Enterprise Credential Binding（E2-01 至 E2-07）

## 基线 Commit

`ab08988945f090c3f8065ba8663418ed496e95f6`。E1 的 Organization Integration Resource 已在该提交中独立完成。

## 目标

为企业集成资源绑定一份只属于 Organization 的凭证（OAuth 或 API Key），密文交给现有 Secret Store 封装，数据库只保存密文引用；实现 pending → active → expired / revoked / error 的生命周期、单调递增的版本号、轮换与撤销，并让凭证替换自动触发下游 MCP Session / Connector Cache 的失效。

E2 不把个人 `Secret` 自动转成企业凭证，不返回任何 Secret 明文，也不进入 Prompt、Model Message、Run Snapshot 或 Worker Job Payload。

## 源码证据

- `packages/adapter-kit/src/secrets.ts`：`SecretStore.put(plaintext, context, { recordId })` 返回 `{ id, ref, ciphertext }`，密文与 `recordId` 通过 AAD 绑定。
- `packages/adapters/src/secrets/secret-persistence.ts`：`withSecretPersistence()` 拦截含 `ciphertext` 列的模型写入，替换引用后在提交后清理旧引用；父级级联同样被跟踪。
- `packages/adapters/src/secrets/secret-cleanup.ts`：`secretTablesHold()` 通过 `secret-holder-columns.json` 的 `checked` 列表确认引用是否仍被持有。
- `scripts/checks/secret-holder-columns.test.mjs`：Schema 中任何含 `cipher` 的列必须被显式登记。
- `packages/adapters/src/mcp/`：`McpConnector` 订阅 `secrets.onChange`，绑定引用变化时驱逐对应 Session。
- `packages/db/src/account/audit-events.ts`：`recordAuditEventInTransaction()` 在业务事务内写审计。
- `packages/db/prisma/migrations/20270101140000_organization_authorization_rls/migration.sql`：`app_current_organization_id()`、`app_can_manage_organization()` 与组织级 RLS 已存在。
- `packages/db/src/authorization/organization-integrations.ts`：`requireOrganizationIntegrationManager()` 复用 V3 `organization:manage` 权限。
- `docs/enterprise/04-organization-integration-ownership-adr.md`：企业凭证不修改个人 `Secret` 所有权模型。

## 现有模块与调用链

- 个人凭证：`Secret` → `EncryptedSecretStore` → `ComposedSecretStore` → Provider Adapter，按 `userId` 归属。
- 组织权限：请求中间件 `asTenant()` → `resolveAuthorizationContext()` → `evaluateAuthorization()`；企业集成管理要求 `organization:manage` 且 `organization.kind === "enterprise"`。
- 审计：`recordAuditEventInTransaction()` 与 `AuditEvent`。
- RLS：`ROW_SECURITY_MODELS` → `row-security.ts`；租户读 `app_current_organization_id()`，管理写 `app_can_manage_organization()`。
- 失效：`ComposedSecretStore` 在引用删除/替换后触发 `onChange(ref)`，`McpConnector` 据此驱逐 Session。

## 改造策略

| 项目 | 策略 |
| --- | --- |
| Secret Store | REUSE：`EncryptedSecretStore` + `withSecretPersistence()`，不新增加密实现 |
| 凭证表 | NEW：`OrganizationIntegrationCredential` |
| 生命周期 | NEW：纯函数状态机 `organization-integration-credential-state.ts` |
| 版本 | NEW：每次写入 `version` 自增 |
| 轮换撤销 | NEW：`rotate` / `revoke` 仓储与 RPC |
| Session 失效 | REUSE：旧引用提交后清理 → `onChange` → `McpConnector` 驱逐 |
| Grant / Console | DEFER：属于 E3 与 E6 |

## 真实文件路径

- `packages/contracts/src/integrations/organization-integration-credentials.ts`
- `packages/contracts/src/spaces/spaces-rpc.ts`
- `packages/contracts/src/index.ts`
- `packages/core/src/integrations/organization-integration-credential-state.ts`
- `packages/core/src/integrations/organization-integration-credential-state.test.ts`
- `packages/core/src/index.ts`
- `packages/db/prisma/schema.prisma`
- `packages/db/prisma/migrations/20270101160000_organization_integration_credentials/migration.sql`
- `packages/db/src/integrations/organization-integration-credentials.ts`
- `packages/db/src/integrations/organization-integrations.ts`
- `packages/db/src/database/row-security.ts`
- `packages/db/src/index.ts`
- `packages/adapters/src/secrets/secret-holder-columns.json`
- `packages/adapters/src/secrets/secret-persistence.ts`
- `packages/adapters/src/secrets/secret-cleanup.ts`
- `apps/api/src/integrations/organization-integration-credentials.ts`
- `apps/api/src/routes/organization-integrations.ts`
- `apps/api/src/integrations/organization-integration-credentials.postgres.test.ts`

## Schema / Migration

新增表 `organization_integration_credentials`：

- `organizationId`：所有者，删除 Organization 时级联删除。
- `integrationId`：所属企业集成；通过 `(integrationId, organizationId)` 复合外键指向 `organization_integration_resources`，资源与凭证不能跨组织拼接。
- `credentialType`：`oauth | api_key`，数据库检查约束。
- `status`：`pending | active | expired | revoked | error`，数据库检查约束。
- `version`：从 0 开始的单调计数，每次写入 `+1`。
- `ciphertext`：Secret Store 返回的密文引用；`active` 状态必须非空。
- `expiresAt`、`rotatedAt`：可空时间戳。
- `createdBy`、`updatedBy`：通过复合外键指向同一 Organization 的 `member`，成员删除被 `RESTRICT` 阻止，避免审计主体消失。
- `createdAt`、`updatedAt`。

索引与约束：`(integrationId, credentialType)` 唯一，`(organizationId, status)` 普通索引；`version >= 0`；`ciphertext` 为空或非空串；`status = 'active'` 时 `ciphertext` 非空。

RLS：租户 `SELECT` 限本组织；系统可通过 `app_rls_bypass()`；`INSERT` / `UPDATE` / `DELETE` 要求 `app_can_manage_organization("organizationId")`。

迁移为纯新增：唯一的旧表改动是给 `organization_integration_resources` 增加 `(id, organizationId)` 唯一索引，不改变现有列、主键或业务语义，旧版本代码可在迁移应用后继续运行。

## API / RPC

`packages/contracts/src/spaces/spaces-rpc.ts` 在 `organizations.integrations` 下新增：

- `credentials.begin`：`{ organizationId, integrationId, credentialType }` → 凭证元数据。
- `credentials.complete`：`{ organizationId, integrationId, credentialId, secret, expiresAt? }` → 激活。
- `credentials.rotate`：同一入参，替换密文并递增版本。
- `credentials.revoke`：`{ organizationId, integrationId, credentialId }`。
- `credentials.status`：列出该集成的凭证，按类型与 id 排序。

所有输出都是 `OrganizationIntegrationCredentialSchema`：只含 id、organizationId、integrationId、credentialType、status、version、expiresAt、rotatedAt、createdAt、updatedAt，没有 `ciphertext` 或 Secret。

`apps/api/src/routes/organization-integrations.ts` 复用既有 `actor(context, organizationId)`：Workspace 与请求组织不一致时返回 `FORBIDDEN`；仓储在事务内再次校验 `organization:manage` 与企业组织类型。

## Runtime / Adapter

- `apps/api/src/integrations/organization-integration-credentials.ts`：先 `requireOrganizationIntegrationManager()`，再 `deps.secrets.put(secret, computerContext(actor, "integration", operation), { recordId: credentialId })`；写入数据库失败时用 `bestEffort` 删除刚写入的密文。
- 凭证行 id 即 Secret Store 的 `recordId`，`begin` 先返回 id，`complete` / `rotate` 用同一 id 绑定 AAD。
- `withSecretPersistence()` 已登记 `OrganizationIntegrationCredential` 表：轮换替换 `ciphertext` 后，旧引用在事务提交后清理；撤销把 `ciphertext` 置 `null`，同样释放旧引用。
- `composed` Secret Store 对引用变化发出通知，`McpConnector` 收到后驱逐绑定该引用的 Session，实现 E2-06 的失效链路。
- 删除 Organization 时，`cascadedCleanups()` 收集该组织全部凭证引用（再处理 Space 下的个人 Secret 等），引用随事务提交后清理。

## Web / Mobile / Desktop

本 Epic 不新增界面。RPC 已可被三个客户端调用；企业控制台展示凭证状态与版本属于 E6。

## 授权与安全边界

- 授权检查发生在 `secrets.put()` 之前；仓储在事务内再次校验，任何外部副作用之前完成。
- DTO 与审计只含类型、状态、版本与目标名称，不含 Secret、Authorization Header 或密文。
- 个人 `Secret` 不会被自动迁移为企业凭证；`begin` 只为给定企业集成创建新行。
- 跨组织访问返回 `NOT_FOUND`，不泄露其他组织是否存在该凭证；个人 Workspace 返回 `FORBIDDEN`。
- 凭证与集成通过复合外键绑定同一 Organization；即便伪造 `credentialId` 也无法读写其他组织的数据。

## 测试

- `packages/core/src/integrations/organization-integration-credential-state.test.ts`：3 个用例覆盖全部合法迁移、拒绝未知/自迁移、过期时间生效。
- `apps/api/src/integrations/organization-integration-credentials.postgres.test.ts`（`VERIFY_DATABASE=1`）：
  - 生命周期：`begin` pending v0 → `complete` active v1，数据库密文 ≠ 明文且可加载 → `rotate` v2 且发出旧引用变更通知 → `revoke` 清空密文 → 审计 4 条且无 Secret。
  - 隔离：跨组织列表/写入 `NOT_FOUND`，普通成员 `ClientError`，个人 Workspace `FORBIDDEN`，租户直查只看到本组织行。
  - 清理：对不存在的凭证 `complete` 返回 `NOT_FOUND`，刚写入的密文以 `{ recordId }` 删除，pending 行密文保持 `null`。
- `packages/adapters/src/secrets/secret-cleanup.test.ts`：26 个用例，新表加入持有列检查。
- `node --test scripts/checks/secret-holder-columns.test.mjs`：2 个用例通过。

## 迁移 / 回滚

前向迁移。回滚代码不删除表：`ciphertext` 可空，旧版本代码不读取该表，新增索引不影响旧查询。若需彻底移除，按仓库规则另写 `-- deferred` 删除迁移。

## 验收

- E2-01：复用 `EncryptedSecretStore`，未新增加密算法或密钥来源。
- E2-02：凭证只属于 Organization，并通过 `(integrationId, organizationId)` 外键锁定集成。
- E2-03：OAuth 与 API Key 共用同一生命周期；非法迁移返回 `CONFLICT`。
- E2-04：`version` 每次写入递增，初始为 0。
- E2-05：轮换替换密文并记录 `rotatedAt`；撤销清空密文且幂等。
- E2-06：旧引用在提交后清理并触发 `onChange`，连接器的 Session 缓存随之失效。
- E2-07：RPC、DTO、审计与测试均确认 Secret 不出现。

## 遗留风险

- Session 失效依赖 `ComposedSecretStore` 的通知；未配置队列时旧引用的远端删除失败只记录日志，由队列补齐。
- 凭证过期目前是读取时生效状态（`effective...Status`），后台批量标记 `expired` 留给 E7 的运维任务。
- 凭证授权粒度（按部门/角色/Agent）属于 E3，本 Epic 只允许 `organization:manage` 管理者操作。

# 05 组织集成资源（V4 E1）

> 类型：实施记录
>
> 基线 Commit：04c905d08c46c9873b6c60c2d827b614b807fbd5
>
> 范围：Organization Integration Resource 的所有权、Schema、RLS、仓储、RPC、状态机、审计与隔离测试。

## Task ID

E1：Organization Integration Resource（E1-01 至 E1-08）

## 基线 Commit

`04c905d08c46c9873b6c60c2d827b614b807fbd5`。E0 的审计与 ADR 已在该提交中独立完成。

## 目标

新增一个只属于 Organization 的集成资源，用于承载未来 MCP、OpenAPI、GraphQL 和托管连接的企业级共享连接，同时保持现有个人 `Connection`、`McpServer`、`CapabilityInstall` 与 `Secret` 的所有权语义不变。

E1 只建立资源、作用域、状态和审计，不保存凭证、不执行工具，也不把个人连接自动转为企业连接。

## 源码证据

- `packages/db/prisma/schema.prisma`：`Connection`、`McpServer` 和 `CapabilityInstall` 都要求 `spaceId` 与 `userId`；`Secret` 要求 `userId`。它们不能直接表达组织所有权。
- `packages/db/src/spaces/workspace.ts`：请求打开的 Space 与其 Organization 由真实成员关系解析。
- `packages/db/src/authorization/context.ts`：权限主体要求同时存在 Organization Member 与 SpaceMember，并校验两者 Organization 一致。
- `packages/core/src/authorization/policy.ts`：资源 Organization 必须与主体 Organization 一致。
- `packages/db/prisma/migrations/20270101140000_organization_authorization_rls/migration.sql`：已有 `app_current_organization_id()`、`app_can_manage_organization()` 与组织级 RLS。
- `packages/db/src/database/row-security.ts`：受保护模型必须登记在 `ROW_SECURITY_MODELS`。
- `packages/db/src/account/audit-events.ts`：事务内审计使用 `recordAuditEventInTransaction()`，业务 Handler 不需要 `runAsSystem`。
- `docs/enterprise/04-organization-integration-ownership-adr.md`：决定采用统一 `OrganizationIntegrationResource`，而不是修改个人表所有权。

## 现有模块与调用链

- 个人连接：`connection-context.ts` → `connector-registry.ts` → `tool-authorization.ts`，均按 `spaceId + userId` 读取个人 `Connection`。
- 组织权限：请求中间件 `asTenant()` → `resolveAuthorizationContext()` → `evaluateAuthorization()`。
- 组织管理 RPC 已在 `apps/api/src/routes/organizations.ts` 下聚合。
- 审计：`recordAuditEventInTransaction()` 在业务事务内写 `AuditEvent`，并临时启用受控的系统写权限。

## 改造策略

| 项目 | 策略 |
| --- | --- |
| 组织资源 | NEW：新增 `OrganizationIntegrationResource` |
| 个人连接 | REUSE：不修改字段与语义 |
| 组织授权 | REUSE：沿用 `organization:manage` 与 V3 策略评估器 |
| 审计 | REUSE：事务内审计 |
| 状态机 | NEW：纯函数，不依赖数据库 |
| 凭证与 Runtime | DEFER：属于 E2 与 E5 |

## 真实文件路径

- `packages/contracts/src/integrations/organization-integrations.ts`
- `packages/contracts/src/spaces/spaces-rpc.ts`
- `packages/core/src/integrations/organization-integration-state.ts`
- `packages/db/prisma/schema.prisma`
- `packages/db/prisma/migrations/20270101150000_organization_integration_resources/migration.sql`
- `packages/db/src/integrations/organization-integrations.ts`
- `packages/db/src/database/row-security.ts`
- `apps/api/src/routes/organization-integrations.ts`
- `apps/api/src/routes/organizations.ts`

## Schema / Migration

新增表 `organization_integration_resources`：

- `organizationId`：资源的所有者，删除 Organization 时级联删除。
- `kind`：`managed | mcp | openapi | graphql`，由数据库检查约束限制。
- `catalogKey`、`providerIdentity`：连接目录与提供方身份，不对 UI 暴露为权限依据。
- `status`：`pending | connected | disabled | error`。
- `configRevision`：安全配置版本的单调计数；修改 `safetyConfig` 时递增。
- `safetyConfig`：允许域名和私有端点开关，默认全部拒绝。
- `createdBy`、`updatedBy`：通过复合外键指向同一 Organization 的 `member`，创建者离职不会删除资源。
- `createdAt`、`updatedAt`。

索引：`(organizationId, status)` 与 `(organizationId, kind, catalogKey)`。

迁移仍是纯新增，不修改旧表主键、外键或所有权语义，因此旧版本代码可以在迁移已应用后继续运行。

## RLS

表启用 Row Level Security：

- 读取：`organizationId = app_current_organization_id()`。
- 写入、更新、删除：`app_can_manage_organization(organizationId)`。
- 系统任务：沿用 `app_rls_bypass()`。

`OrganizationIntegrationResource` 已加入 `ROW_SECURITY_MODELS`。跨 Organization 的查询在没有当前组织设置时返回空集，写入被拒绝。

## API / RPC

新增 `organizations.integrations`：

- `list({ organizationId })`
- `create(input)`
- `update(input)`
- `disable({ organizationId, id })`
- `remove({ organizationId, id })`

Handler 通过请求的 `context.workspace` 校验 `organizationId`，不匹配直接拒绝；随后在请求已有的租户上下文中调用仓储。业务 Handler 不调用 `runAsSystem`。

## Runtime / Adapter

E1 不接入 Runtime。资源尚未被 Tool Discovery 或 Tool Execution 读取；这些接入属于 E3 与 E5。

## Web / Mobile / Desktop

E1 只提供后端契约与接口。企业控制台在 E6 实现，桌面端复用 Web 管理界面，移动端按要求只读展示与授权入口。

## 授权与安全边界

- 仅 `enterprise` 工作区可以创建企业集成；个人工作区返回 `FORBIDDEN`。
- 管理操作要求当前 V3 主体的 `organization:manage` 权限，且资源 Organization 必须等于当前工作区 Organization。
- 跨组织读取返回空集，跨组织更新与删除返回 `NOT_FOUND`，不泄露资源是否存在。
- 创建者与更新者必须是同一 Organization 的成员；离职不会删除资源，管理员可以继续接管。
- 本 Epic 不保存、不读取、不返回任何 Secret 或 Token。
- 状态机拒绝回退路径，例如 `connected -> pending`、`disabled -> connected`。

## 测试

- `packages/core/src/integrations/organization-integration-state.test.ts`：持久化状态集合与合法/非法转换。
- `packages/db/src/integrations/organization-integrations.postgres.test.ts`：
  - Owner 创建、更新、安全配置版本递增、禁用、删除及四类审计事件。
  - 跨 Organization 列表为空，按 ID 更新返回 `NOT_FOUND`。
  - 个人工作区拒绝创建企业集成。
  - 缺少 `organization:manage` 的成员被拒绝。
  - 运行态角色直接查询时 RLS 只返回当前 Organization 的行。

PostgreSQL 测试用运行态角色执行，先应用全部迁移，再运行测试。

## 迁移 / 回滚

- 迁移只新增表和索引。
- 回滚应用版本时旧个人连接继续工作，新表可以保留。
- 自动化下滚脚本（仅在需要时人工执行）：

```sql
DROP TABLE IF EXISTS "organization_integration_resources";
```

- 不把 `createdBy` 或任何企业资源重新归属给创建员工。
- 外部提供方授权撤销与 ExternalEffect 不在 E1 范围内，仍由后续 Provider 状态机处理。

## 验收

1. 全部迁移在空 PostgreSQL 数据库上按顺序应用成功。
2. 状态机测试通过。
3. PostgreSQL 隔离测试通过。
4. `@ella/contracts`、`@ella/core`、`@ella/db` 与 `@ella/api` 类型检查通过。
5. 生产回滚不要求删除个人连接或企业资源表。

## 遗留风险

- E1 没有企业凭证，资源状态 `connected` 目前只是管理状态，不代表提供方已授权。
- E1 没有 Integration Grant，因此资源尚不可被 Agent 使用。
- `safetyConfig` 的语义尚未接入 MCP/OpenAPI 网络策略，接线在 E4/E5。
- 企业资源创建后暂不发布实时变更信号；管理界面接入时与 E6 一并补齐。

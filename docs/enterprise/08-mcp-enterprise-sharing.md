# 08 MCP 共享连接（V4 E4）

> 类型：实施记录
>
> 基线 Commit：26a2dfec03fa7fb73af353e254075d7e687db01a
>
> 范围：组织 MCP Server 的数据归属与 RLS、管理 RPC、Endpoint 安全与 Probe 复用、企业凭证装载、Agent 分配、Grant 接入、Session Cache 隔离与越权测试。

## Task ID

E4：MCP Enterprise Sharing（E4-01 至 E4-08）

## 基线 Commit

`26a2dfec03fa7fb73af353e254075d7e687db01a`。E1 的集成资源、E2 的企业凭证与 E3 的 Grant 判定已在该提交链中独立完成。

## 目标

把 MCP 从"个人 Workspace 私有连接"扩展为可由组织共享的受治理连接，满足：

1. 组织 MCP Server 归属 Organization 的集成资源，凭证是 E2 的企业凭证，个人不能把它当作自己的连接管理。
2. 成员只能通过 E3 Grant 发现与执行组织 Server 的工具；撤销与过期在下一次调用即时生效。
3. Agent 只能在被分配（`BotMcpServer`）的前提下使用，`mcpToolAllowed()` 继续作为分配的子层过滤。
4. 不同组织、不同 Workspace、不同用户的连接会话互不串用；企业凭证轮换或撤销时旧会话立即失效。

## 源码证据

- `packages/adapters/src/mcp/mcp-connector.ts`：`authorizedTools()`、`currentAssignment()`、`withSession()`、`sessionFor()`、`connectSession()` 与 `secrets.onChange` 驱逐；`mcpToolAllowed()` 的分配子层语义。
- `packages/adapters/src/mcp/oauth.ts` 与 `packages/adapters/src/secrets/*`：Token 刷新与密封存储的既有边界，企业凭证沿用同一装载路径。
- `apps/api/src/integrations/mcp-servers.ts`：`assertMcpRemoteEndpoint()` 的 Endpoint 安全校验与 `deps.mcp.probe()` 的健康检查。
- `apps/api/src/routes/mcp.ts`：个人连接的 `availableInSpace()` 与 `IsolationError` 边界。
- `packages/db/src/integrations/organization-integrations.ts`：`requireOrganizationIntegrationManager()` 复用 V3 `organization:manage` 与 `kind === "enterprise"`。
- `packages/db/src/integrations/organization-integration-credentials.ts`：E2 的 active 凭证行（`ciphertext` 列）与轮换版本。
- `packages/db/src/authorization/*`：`app_current_organization_id()` / `app_can_manage_organization()` 与租户 RLS。

## 现有模块与调用链

- 个人连接：`authed.mcp.servers.*` → `availableInSpace(actor)`（spaceId + 可用性）→ `mcpServer` 行 → `McpConnector` 按 owner 装载个人 `Secret`。
- 工具发现：`authorizedTools(context)` → `botMcpServer` 分配 + `allBots` 服务器 → `mcpToolAllowed()` 过滤 → catalog。
- 执行：`run-tool-gate.ts` → Connector `currentAssignment()` → `withSession()` 复用或新建会话。
- 凭证：`SecretStore.load(ref, { recordId })`，`secrets.onChange(ref)` 在轮换后驱逐引用该记录的所有会话。
- 审计与实时刷新：`recordAuditEventInTransaction()`；写提交后 `deps.events.publishOrganizationChange()`。

## 改造策略

| 项目 | 策略 |
| --- | --- |
| 组织 MCP 数据归属 | EXTEND：`McpServer` 增加可空唯一 `integrationId`，经集成资源关联 Organization；个人行保持 `integrationId = null` |
| RLS | EXTEND：新增 `mcp_servers_organization` SELECT，组织成员可从自己的 Space 读到组织 Server；既有个人策略不动 |
| 个人路由 | REFACTOR：所有个人 MCP 查询补 `integrationId: null`，防止组织 Server 混入个人可见集 |
| 管理 RPC | EXTEND：`organizations.integrations.mcpServers.{list,configure,update,remove,assign,unassign}` |
| Endpoint 安全与 Probe | REUSE：直接调用 `assertMcpRemoteEndpoint()` 与 `deps.mcp.probe()` |
| 凭证 Owner | REUSE：组织行不持有个人 `Secret`，改为装载 E2 active 企业凭证 |
| Agent Assignment | EXTEND：复用 `BotMcpServer` 与 `mcpToolAllowed()`，只加组织归属校验 |
| Grant 接入 | REUSE：`resolveOrganizationIntegrationGrantForSubject()` 校验组织 Server 的使用权 |
| Session Cache | EXTEND：会话键加入 `integrationId`，按"server × space × user"隔离，组织凭证轮换依赖 `onChange` 驱逐 |
| stdio 组织共享 | DEFER：文档只覆盖远程 HTTP/SSE 共享，stdio 仍为个人本地连接 |
| Console 与灰度 | DEFER：属于 E6 与 E7 |

## 真实文件路径

- `packages/contracts/src/integrations/organization-integration-mcp-servers.ts`
- `packages/contracts/src/spaces/spaces-rpc.ts`
- `packages/contracts/src/index.ts`
- `packages/db/prisma/schema.prisma`
- `packages/db/prisma/migrations/20270101180000_organization_mcp_sharing/migration.sql`
- `packages/db/src/integrations/organization-integration-mcp-servers.ts`
- `packages/db/src/index.ts`
- `packages/adapters/src/mcp/organization-credential.ts`
- `packages/adapters/src/mcp/organization-credential.test.ts`
- `packages/adapters/src/mcp/mcp-connector.ts`
- `packages/adapters/src/mcp/mcp-session-key.test.ts`
- `apps/api/src/routes/organization-integrations.ts`
- `apps/api/src/routes/mcp.ts`
- `apps/api/src/integrations/organization-integration-mcp-servers.postgres.test.ts`

## Schema / Migration

`mcp_servers` 增量：

- `integrationId TEXT NULL UNIQUE`，外键 → `organization_integration_resources(id)`，`ON DELETE CASCADE`。Organization 由集成资源的 `organizationId` 推导，不再复制一列。
- CHECK `NOT ("integrationId" IS NOT NULL AND "secretId" IS NOT NULL)`：组织 Server 永远不持有个人 `Secret`，凭证唯一来源是 E2 的企业 active 凭证。
- RLS：新增 `mcp_servers_organization` SELECT，条件为关联集成资源的 `organizationId = app_current_organization_id()`；既有 `mcp_servers_tenant`、`mcp_servers_available`、`mcp_servers_system` 保持不变。
- `bot_mcp_servers` 沿用按 Space 的租户策略，组织 Server 的分配同样落在成员自己的 Space。

迁移为纯前向增量：加列、加唯一索引、加外键、加 CHECK、加策略，不重写既有行。

## API / RPC

`organizations.integrations.mcpServers`：

- `list`：管理者权限，返回本组织全部组织 MCP Server 及其 Agent 分配。
- `configure`：首次创建或按集成更新；先 `assertMcpRemoteEndpoint()`，再在事务内校验集成存在、类型为 `mcp`、属于本组织；已存在的 Server 必须由它所属的 Space 配置（否则 `FORBIDDEN`）。提交后发组织变更信号并后台 Probe。
- `update`：只更新给出的字段；Endpoint 变更时 bump `revision` 并重新 Probe。
- `remove`：删除 Server，分配随之级联；审计后发信号。
- `assign` / `unassign`：Agent 必须在本组织且在本管理者的 Space 内，否则 `NOT_FOUND`；分配写 `BotMcpServer`（`allowAllTools` + 去空格去重的 `allowedTools`）。

所有写操作提交后调用 `deps.events.publishOrganizationChange(organizationId)`。

## Runtime / Adapter

- `mcpSessionKey(server, { spaceId, userId })`：`serverId + integrationId|personal + spaceId + userId`，组织 Server 与个人 Server、不同 Space、不同用户各自独立会话。
- `authorizedTools()`：个人查询固定 `integrationId: null`；组织查询按 `botId + spaceId + integrationId != null` 读取分配，再经 Grant 判定后才进入 catalog。
- `currentAssignment()`：个人分配优先；组织分配要求 `BotMcpServer` 命中且 Grant 允许，否则视为未分配。
- `organizationAccess()`：每次 run 内缓存判定结果（`WeakMap<AbortSignal, …>`），调用 E3 的 `resolveOrganizationIntegrationGrantForSubject()`；判定异常按拒绝处理并记录警告。
- `connectSession()`：组织行不读个人 `Secret`，改为读取该集成版本最高的 active 凭证 ciphertext，经 `SecretStore.load(ref, { recordId })` 装载；没有 active 凭证时抛 `McpConnectFailure("reconnect")`。凭证材料用 `organizationCredentialMaterial()` 解析，兼容裸 Token 与 JSON。
- 凭证轮换/撤销：E2 的 `secrets.onChange(ref)` 驱逐所有引用该记录的会话，下一次调用重新装载，不需要轮询。
- `currentCredentialWhere()`：组织行只按 `id + revision` 读取，个人行仍带 `integrationId: null` 与可用性条件，避免组织变更被个人重试路径读到。

## Web / Mobile / Desktop

本 Epic 不新增界面。管理入口与控制台展示属于 E6；Web、移动端与桌面端继续通过同一 API 读取，组织 Server 不会出现在个人 MCP 列表中。

## 授权与安全边界

- 管理写操作先 `requireOrganizationIntegrationManager()`，再在事务内校验集成归属；授权在 Probe 等外部副作用之前。
- 跨组织访问集成或 Server 一律 `NOT_FOUND`，个人 Workspace 访问组织管理接口返回 `FORBIDDEN`。
- 成员使用组织 Server 必须同时满足：E3 Grant 允许、Agent 已被分配、`mcpToolAllowed()` 允许该工具；引用 `run-tool-gate.ts` 的既有检查，不允许绕过。
- 组织 Server 不能持有个人 `Secret`（数据库 CHECK 兜底），企业凭证不会进入 Prompt、Model Message、Run Snapshot 或 Worker Job Payload。
- 审计只记录集成 ID、Server ID、Bot ID、transport、启用状态与工具名，不记录 Authorization Header 或凭证材料。
- Session Cache 以组织 + Space + 用户为键，企业凭证轮换后旧会话被驱逐，防止旧凭证继续使用。

## 测试

- `packages/adapters/src/mcp/organization-credential.test.ts`：4 个用例，覆盖裸 Token、JSON 对象、JSON 字符串/数组回退与空值，全部通过。
- `packages/adapters/src/mcp/mcp-session-key.test.ts`：2 个用例，覆盖组织/个人与 Space/用户隔离，全部通过。
- `apps/api/src/integrations/organization-integration-mcp-servers.postgres.test.ts`（`VERIFY_DATABASE=1`，3 个用例通过）：
  - 生命周期：configure 创建 `org-<integrationId>` slug 且 `secretId` 为空、重复 configure 更新、Endpoint 变更 bump `revision`、CHECK 拒绝个人凭证、remove、审计按序 configured/configured/updated/removed。
  - 分配：`allowedTools` 去空格去重、未知 Agent `NOT_FOUND`、列表含分配、unassign、审计 assigned/unassigned。
  - 越权与 Grant：跨组织列表为空、跨组织 configure `NOT_FOUND`、普通成员 `FORBIDDEN`、个人 Workspace `FORBIDDEN`、成员可从本 Space 读到组织 Server 行、其他组织读不到、无 Grant 为 `no_grant`、成员允许工具 Grant 后可命中、组织外用户看不到行。
- `@ella/db`、`@ella/contracts`、`@ella/adapters`、`@ella/api` 类型检查通过；E4 迁移已应用到本地验证库（356 个迁移）。

## 迁移 / 回滚

前向迁移。旧版本代码不读取 `integrationId`，新列可空、不改变个人行为；回滚代码后组织 Server 行仍在但无人读取，可由集成资源级联删除清理。需要彻底删除时按仓库规则另写 `-- deferred` 删除迁移。

## 验收

- E4-01：个人 MCP 路由全部限定 `integrationId: null`，组织 Server 不进入个人列表、测试、授权与重连路径。
- E4-02：组织 Server 的 Endpoint 复用 `assertMcpRemoteEndpoint()`，创建与 Endpoint 变更后复用 `deps.mcp.probe()`。
- E4-03：组织 Server 不持有个人 `Secret`（CHECK 兜底），连接时装载 E2 active 企业凭证。
- E4-04：组织 Server 与 Agent 分配复用 `BotMcpServer`，分配与回收均审计。
- E4-05：`mcpToolAllowed()` 仍是分配内的工具子层，组织路径不绕过。
- E4-06：组织 Server 的发现与执行先经 E3 Grant 判定，撤销与过期下一次调用生效。
- E4-07：Session Key 含 `integrationId`、Space 与用户，组织凭证轮换经 `onChange` 驱逐旧会话。
- E4-08：跨组织、普通成员、个人 Workspace 与无 Grant 的越权测试确认拒绝且不泄露资源存在性。

## 遗留风险

- stdio 组织共享未实现：文档只覆盖远程 HTTP/SSE，stdio 涉及本机进程与路径，留待后续明确边界后补充。
- 跨 Space 分配未开放：管理者只能管理自己 Space 内的 Agent，跨 Space 管理属于 E6 控制台的职责。
- 组织 Probe 以管理者身份执行，健康状态反映管理者视角；多 Space 下的健康汇总留待 E6 的 Health 页统一处理。
- 企业凭证的轮换与撤销依赖 E2 的 `secrets.onChange` 通知；若通知丢失，旧会话需等到下一次 revision 校验才失效，E7 的演练会覆盖这一点。
- 前端控制台尚未接入，E4 只提供 RPC 与运行时语义；E6 需要补 Web/Mobile 界面与 E2E。

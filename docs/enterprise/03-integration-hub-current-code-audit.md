# Ella V4 E0 — Integration Hub 与共享连接现状审计

> 类型：只读源码审计（按最新基线重审计）
>
> 基线 Commit：`ba99dd5b03a32d47bf74bc664263cdda6c5e9868`（2026-11-29 17:36，`feat(enterprise): enforce organization integration grants before tool effects`）
>
> 上一版基线：`9e753a085ea60779555b5d57fdccf6d332d67dd3`（2026-11-29，本文的初版由 `04c905d08` 交付）
>
> 审计日期：2026-11-29
>
> 方法：以 HEAD 已提交源码为主证据，工作区未提交改动单独标记；逐文件阅读 Schema、迁移 SQL、Runtime 与测试。
>
> 限制：E0 不修改数据库 Schema、不写迁移、不修改业务代码。本文中的建议项不代表已经存在。

## 0. 基线变更与结论修正

### 0.1 基线已前移

`9e753a0..ba99dd5b` 之间有 6 个提交，V4 的 E0–E5 已依次落地：

| Commit | 内容 |
|---|---|
| `04c905d08` | V4 E0 审计与 ADR（本文上一版、`04-...-adr.md`） |
| `ab0898894` | E1 组织集成资源 |
| `0647f2edc` | E2 企业凭证绑定 |
| `26a2dfec0` | E3 Integration Grant |
| `5db912319` | E4 MCP 企业共享 |
| `ba99dd5b` | E5 工具副作用前强制 Grant |

因此上一版审计中“Organization Integration 不存在”“没有 Grant 与执行期校验”的结论已经过时，本文按 HEAD 重新核实。每项结论都标注 CURRENT / PARTIAL / MISSING。

### 0.2 当前结论摘要

1. **所有权模型已按 ADR 落地（CURRENT）**：新增 `OrganizationIntegrationResource`、`OrganizationIntegrationCredential`、`OrganizationIntegrationGrant` 三张组织表，个人 `Connection` / `McpServer` / `CapabilityInstall` / `Secret` 的所有权字段一个未改。
2. **企业连接执行路径目前只开 MCP（PARTIAL）**：`organizationSharingForKind()` 只允许 `kind = "mcp"`，`managed`（Composio/Pipedream）、`openapi`、`graphql` 明确拒绝，不静默降级为个人连接。
3. **Grant 在执行前生效（CURRENT，HEAD）**：`authorizeToolCall()` 在 V3 授权、审批与 ExternalEffect 记录之前校验资源状态、Provider 共享能力与 Grant；工作区另有未提交的事务内 `beforeClaim` 复核。
4. **Grant 尚未接入 V3 权限判定（PARTIAL）**：`integration:*` 与 `integration_tool:*` 已进权限目录与 UI 标签，但没有任何 `evaluateAuthorization` 以这些 action 发起请求；实际门禁是 `organization:manage` + Grant。
5. **组织 MCP Server 仍寄居个人行（PARTIAL）**：企业共享 Server 复用了 `McpServer` 行，`spaceId` / `userId` 仍必填且级联删除，存在“删除创建者空间/用户会连带删除企业 Server 行”的所有权风险。
6. **凭证轮换可失效 Session，撤销不能立即失效活会话（PARTIAL）**：Session 复用前会按 secret ref 重新取明文比对 digest，轮换可触发重建；但撤销只把 `ciphertext` 置空，不删除 Secret Store 记录，也不提升 revision，活着的 MCP Session 在下一次 digest 比对时仍可能匹配。
7. **企业集成管理后台与运营面缺失（MISSING）**：无 Web / Mobile UI，无 probe / publish / health / usage / audit / export RPC，无企业集成 E2E。
8. **`CapabilityInstall` 仍无 RLS（MISSING，历史缺口）**：`ROW_SECURITY_MODELS` 未收录，迁移也未启用；RLS 覆盖断言按“注册集合 = 已启用表集合”成立，因此该缺口不会被现有测试报出。
9. **企业 OAuth 只是标签（PARTIAL）**：`credentialType` 允许 `oauth`，但 `complete` / `rotate` 直接接收客户端提交的明文 `secret`，没有授权 URL、回调、state 或 refresh；`McpOAuthSession` 完全不参与企业路径。
10. **凭证过期在运行期不生效（PARTIAL）**：`effectiveOrganizationIntegrationCredentialStatus()` 只在 DTO 层把过期读成 `expired`；`McpConnector.connectSession()` 按 `status = "active"` 直接查询，不比较 `expiresAt`，过期凭证仍会被装载。

## 1. 证据口径：HEAD 与工作区

| 证据 | 状态 | 说明 |
|---|---|---|
| 组织集成三表、四个迁移、RLS、仓储、RPC、Grant Resolver、Runtime 校验 | HEAD | 已提交，可复用与扩展 |
| `beforeClaim` 事务内授权复核 | **仅工作区，未提交** | `packages/adapters/src/runs/tools/tool-authorization.ts`、`run-tool-gate.ts` 的未提交差异 |
| 审批 manifest digest 绑定 | **仅工作区，未提交** | `run-tool-approval-binding.ts`、`run-tool-approval-card.ts`、迁移 `20270101130000_approval_manifest_digest`（未跟踪） |
| Secret Broker（handle / API / supervisor / CLI） | **仅工作区，未提交** | `packages/adapters/src/secrets/broker/`、`apps/api/src/secrets/`、`infra/sandboxes/supervisor/src/secret-broker.ts`、迁移 `20270101120000_secret_broker_handles`（未跟踪） |
| 企业集成 Web / Mobile UI、E2E | 不存在 | 无对应组件、页面与产品测试 |

工作区共有 176 个未提交路径，除上表三项外主要是沙箱出口代理、策略证据与运行控制相关改动，与本 Epic 无关。本审计不读取、不输出任何 `.env`、密文或真实凭证。

## 2. 现有模块与真实调用链

### 2.1 个人连接（保持原语义）

```text
apps/api/src/routes/connections.ts
  → apps/api/src/integrations/connection-flows.ts
    → ConnectorRegistry.managed(connectorId)
    → ManagedConnectorProvider.begin / complete / revoke
    → Connection(spaceId, userId, connectorId, provider, secretId?, providerRef?)
```

- 读取、同步、撤销都以 `spaceId + userId` 为所有者边界。
- `packages/adapters/src/integrations/connection-context.ts` 的 `connectedContext()` 只序列化元数据，不授予权限。

### 2.2 组织集成管理面

```text
apps/api/src/routes/organizations.ts:41
  → organizationIntegrationRoutes()            apps/api/src/routes/organization-integrations.ts
    → actor(context, organizationId)           workspace.organizationId 必须等于入参
    → packages/db/src/integrations/organization-integrations.ts
        requireOrganizationIntegrationManager()  organization.kind === "enterprise"
                                                 + evaluateAuthorization(organization:manage)
        create / update / disable / remove + recordAuditEventInTransaction
    → organization-integration-credentials.ts  begin / complete / rotate / revoke / list
    → organization-integration-grants.ts       create / update / remove / simulate / resolve
    → organization-integration-mcp-servers.ts  configure / update / remove / assign / unassign
```

凭证落盘走 `apps/api/src/integrations/organization-integration-credentials.ts:28-47`：先授权，再用 `secrets.put(secret, ctx, { recordId: credentialId })` 封存，只把 store 引用写入 `organization_integration_credentials.ciphertext`。

### 2.3 组织 MCP 的发现与执行

```text
assembleRunTurn
  → run-assembly-records.ts:392-409
      organizationIntegrationResource.findMany({ status: connected, organization.spaces.some(run.spaceId) })
      → AdapterContext.organizationIntegrations
  → McpConnector.authorizedTools()              mcp-connector.ts:513-558
      个人：BotMcpServer(spaceId,userId) 或 allBots
      组织：BotMcpServer(botId, spaceId) 且 server.integrationId != null
            → organizationAccess()  mcp-connector.ts:1021-1049（按 run signal 缓存）
            → resolveOrganizationIntegrationGrantForSubject()
  → McpConnector.currentAssignment()            mcp-connector.ts:738-774（执行前复核）
  → withSession → connectSession                mcp-connector.ts:1115 / 1292
      组织 Server 只读 organization_integration_credentials 的 active 记录
```

工具命名固定为 `mcp__org-<integrationId>__<tool>`（`organization-integration-runtime.ts:20-28`），slug 由服务端生成（`organization-integration-mcp-servers.ts:84-86`），模型无法凭空构造可用的 integrationId 前缀。

### 2.4 工具授权与副作用

```text
applyTool
  → gateToolCall
    → authorizeToolCall()                      HEAD: tool-authorization.ts:346
        snapshot 校验 → 实时 AuthorizationSubject
        → authorizeOrganizationIntegrationTool()   429-444（状态 + Provider 能力 + Grant）
        → requirementsFor() / resourceFor()        445-498（V3 live ∩ frozen ceiling）
    → approval / auto review
    → recordEffect()                            HEAD: run-tool-gate.ts:611
    → createToolCall()                          HEAD: run-tool-gate.ts:732
        → claimEffect()                         run-tool-call.ts:269
        → 工作区新增 beforeClaim 事务内二次 authorizeToolCall
  → ConnectorRegistry.execute / McpConnector.execute
  → provider 网络调用 → 清洗 → 审计
```

HEAD 的授权发生在 `recordEffect` 之前；只有事务内二次复核（`beforeClaim`）仍是工作区改动。

## 3. E0-01 所有权与关系

```text
Task ID: E0-01
基线 Commit: ba99dd5b
目标: 确认 Connection / McpServer / BotMcpServer / CapabilityInstall / Secret / 组织三表的 owner 语义与关系
源码证据: packages/db/prisma/schema.prisma:1998-2112, 2557-2689
现有模块与调用链: routes/connections.ts → connection-flows.ts；routes/mcp.ts → integrations/mcp-servers.ts；organization-integrations.ts → 三张组织表
改造策略: EXTEND（组织表已新增）；MISSING 部分见遗留风险
真实文件路径:
  - packages/db/prisma/schema.prisma
  - packages/db/src/integrations/organization-integrations.ts
  - packages/db/src/integrations/organization-integration-credentials.ts
  - packages/db/src/integrations/organization-integration-grants.ts
  - packages/db/src/integrations/organization-integration-mcp-servers.ts
Schema / Migration: organization_integration_resources / _credentials / _grants；迁移 20270101150000、160000、170000、180000
API / RPC: packages/contracts/src/spaces/spaces-rpc.ts:200-270
Runtime / Adapter: 见 E0-04 / E0-05
Web / Mobile / Desktop: 无企业集成 UI（MISSING）
授权与安全边界: 组织表的 createdBy/updatedBy 是 Member 复合外键（onDelete Restrict），仅追责，不代表所有权
测试: packages/db/src/integrations/organization-integrations.postgres.test.ts
迁移 / 回滚: 纯 additive；删除新表不影响个人连接
验收: 个人表所有权字段零改动；组织表归属唯一 Organization
遗留风险: 见下方“所有权缺口”
```

| 模型 | 当前所有者 | 共享语义 | 判断 |
|---|---|---|---|
| `Connection` | 必填 `spaceId + userId` | 无组织字段 | 保持个人（未改） |
| `McpServer` | 必填 `spaceId + userId`，另有 `integrationId @unique` | `allSpaces` / `allBots` 是个人范围；组织共享靠 `integrationId` | PARTIAL：企业 Server 仍挂个人空间/用户 |
| `BotMcpServer` | Bot ↔ Server 分配 | `allowAllTools`、`allowedTools` | 保留为 Agent Assignment 子层，无同组织约束 |
| `CapabilityInstall` | 必填 `spaceId + userId` | `allSpaces` 个人范围 | 保持个人；无 RLS |
| `Secret` | 必填 `userId`，`spaceId` 可空 | 空 Space 表示该用户跨 Space | 未被组织凭证复用（正确） |
| `McpOAuthSession` | `spaceId + userId + serverId` | 个人 OAuth 状态 | 组织 OAuth 未使用该表 |
| `OrganizationIntegrationResource` | `organizationId` | 统一承载 managed / mcp / openapi / graphql | CURRENT |
| `OrganizationIntegrationCredential` | `organizationId` + 自身 `ciphertext` 列 | 一集成一类型一条 | CURRENT |
| `OrganizationIntegrationGrant` | `organizationId` | principalType × principalId × permissionMode | CURRENT |

### 所有权缺口（本项遗留风险）

1. 组织 `McpServer` 行的 `spaceId` / `space` 与 `userId` / `user` 仍是 `onDelete: Cascade`（`schema.prisma:2578, 2580`）。删除创建管理员的 Space 或用户会级联删除企业 Server 行，违背“创建人离职不影响企业连接”。
2. `configureOrganizationIntegrationMcpServer()` 拒绝在其他 Space 修改（`organization-integration-mcp-servers.ts:156-160`），说明 Server 行绑定的是“某个管理员的 Space”，而不是组织。
3. `BotMcpServer` 只有 `botId + serverId` 唯一约束，Bot、Server、Space 是否同组织由应用层校验，数据库不强制。
4. `OrganizationIntegrationResource.status` 没有任何服务端代码自动置为 `connected`；只能由管理员通过 `update` RPC 手动设置，且不校验凭证或 Server 是否就绪。

## 4. E0-02 Provider 对组织账号与共享连接的支持

```text
Task ID: E0-02
基线 Commit: ba99dd5b
目标: 核实各 Provider 对 Organization-owned / Service Account / 共享连接的真实支持
源码证据: packages/adapters/src/providers/integration/{composio,pipedream}/*.ts；organization-integration-runtime.ts:31-33
现有模块与调用链: ConnectorProvider.describe() → ConnectorRegistry；执行期 organizationSharingForKind(kind)
改造策略: REUSE（kind 门禁）；DEFER（Provider 级 capability 契约）
真实文件路径:
  - packages/adapters/src/providers/integration/composio/composio-connector.ts:481-506, 1162-1175
  - packages/adapters/src/providers/integration/pipedream/pipedream-connector.ts:125-132
  - packages/adapters/src/integrations/organization-integration-runtime.ts
  - packages/contracts/src/integrations/organization-integrations.ts:4
Schema / Migration: 无
API / RPC: 无（能力门禁在执行期）
Runtime / Adapter: organizationSharingForKind() 只允许 mcp
Web / Mobile / Desktop: 无
授权与安全边界: 不支持的 Provider 一律拒绝，不回落个人凭证
测试: packages/adapters/src/integrations/organization-integration-runtime.test.ts:51-54
迁移 / 回滚: 无
验收: 任何非 MCP 的 kind 都不能借企业资源执行
遗留风险: 能力按 kind 判定而非 Provider 描述符
```

| 能力 | Composio | Pipedream | Ella 当前实现 |
|---|---|---|---|
| 个人 connected account | 支持，按 `userId` 建 session | 支持，按 `external_user_id` 隔离 | 支持（个人连接） |
| workspace / 组织级服务身份 | Provider 侧有 workspace 概念，但 Ella 未使用 | 未使用 | MISSING |
| 跨用户共享连接 | 未启用 | 未启用 | MISSING |
| 声明共享能力的契约 | `describe().capabilities` 只有 `discover / oauth / secretsBrokered` | 同上 | 无 ownership/sharing 字段 |
| 企业资源执行门禁 | `kind = "managed"` → refused | `kind = "managed"` → refused | CURRENT（明确拒绝） |
| 是否静默降级为个人连接 | 否 | 否 | 否 |

结论：只按 `kind` 放行 MCP，是目前唯一被验证的共享路径；`managed` / `openapi` / `graphql` 资源可以创建但执行必然被拒。文档要求的“Provider Capability Contract”只实现了 kind 级门禁，Provider 描述符没有表达能力，属于 PARTIAL。

## 5. E0-03 MCP OAuth / Session Cache 隔离与生命周期

```text
Task ID: E0-03
基线 Commit: ba99dd5b
目标: 确认 Session Cache Key 维度、失效触发条件与组织凭证装载
源码证据: packages/adapters/src/mcp/mcp-connector.ts:387-397, 513-558, 1013-1049, 1115-1290, 1315-1327
现有模块与调用链: mcpSessionKey → sessions Map；sessionFor → revision/digest 校验；connectSession → 组织凭证
改造策略: EXTEND（已加 integrationId 维度）
真实文件路径:
  - packages/adapters/src/mcp/mcp-connector.ts
  - packages/adapters/src/mcp/mcp-oauth.ts
  - packages/adapters/src/mcp/mcp-session-key.test.ts
Schema / Migration: mcp_oauth_sessions（个人 OAuth）；组织凭证走 organization_integration_credentials
API / RPC: 无
Runtime / Adapter: Session Key = `${server.id} ${integrationId|personal} ${spaceId} ${userId}`
Web / Mobile / Desktop: 无
授权与安全边界: 不同集成、不同 Space、不同用户不共用 Session
测试: mcp-session-key.test.ts；organization-integration-mcp-servers.postgres.test.ts:321-491
迁移 / 回滚: 无
验收: 个人与组织 Server 即使 id 相同也不会命中同一 Session
遗留风险: 无 organizationId / credentialVersion 维度；撤销不失效活会话；企业 OAuth 无授权流程；过期凭证运行期仍可用
```

现状与缺口：

- 已覆盖：`integrationId` 进入 Key，个人与共享行隔离；`revision` 变化重建；复用前用 `secrets.load(existing.ref)` 重新取明文比对 `credentialDigest`（`mcp-connector.ts:1204-1210`），因此**轮换**（写入新密文）会触发重建。
- 未覆盖 1：Key 不含 `organizationId` / `credentialVersion` / principal 类型；隔离依赖 `integrationId` 唯一，以及 `spaceId + userId`。
- 未覆盖 2：`revokeOrganizationIntegrationCredential()` 只把 `ciphertext` 置空（`organization-integration-credentials.ts:330`），不删除 Secret Store 记录，也不提升 `McpServer.revision`。已建立的活 Session 下一次 digest 复核仍能取到旧引用并匹配成功，撤销不会立刻中断该会话；新连接才会因 “no active credential” 失败。
- 未覆盖 3：`organizationAccess()` 的 Grant 结果按 run 的 `AbortSignal` 缓存（`mcp-connector.ts:1021-1049`），同一 Run 内撤权不会改变发现结果；执行期仍由 Tool Gate 每次重新判定，因此不构成越权执行，只是同 Run 内工具仍可见。
- 未覆盖 4：跨进程没有主动失效通道，轮换/撤销依赖下一次 probe 或 digest 复核。
- 未覆盖 5（企业 OAuth）：`OrganizationIntegrationCredentialTypeSchema` 允许 `oauth` 与 `api_key`（`packages/contracts/src/integrations/organization-integration-credentials.ts:4`），但 `CompleteOrganizationIntegrationCredentialInputSchema` / `Rotate...` 都只有一个 `secret` 字符串字段（同文件 `:46-63`）。企业路径没有授权 URL、OAuth 回调、PKCE/state、refresh token 轮转，`McpOAuthSession` 只服务个人服务器。名称上的 OAuth 实际是“管理员粘贴 token”。
- 未覆盖 6（过期不生效）：`McpConnector.connectSession()` 以 `{ integrationId, status: "active", ciphertext: { not: null } }` 查询（`mcp-connector.ts:1315-1327`），不比较 `expiresAt`；`effectiveOrganizationIntegrationCredentialStatus()` 只用于 DTO（`packages/db/src/integrations/organization-integration-credentials.ts:53-57`）。因此凭证过期后仍会被装载，除非有人显式 rotate 或 revoke。

## 6. E0-04 AdapterContext / connectedConnections 传递链

```text
Task ID: E0-04
基线 Commit: ba99dd5b
目标: 确认组织身份与连接元数据如何进入 Provider 上下文
源码证据: packages/adapter-kit/src/types.ts:26-57；run-assembly-records.ts:388-411；connection-context.ts:56-72
现有模块与调用链: assembleRunTurn → run-assembly-records → AdapterContext → ConnectorRegistry → provider
改造策略: EXTEND（已加 organizationIntegrations 字段）
真实文件路径:
  - packages/adapter-kit/src/types.ts
  - packages/adapters/src/runs/assembly/run-assembly-records.ts
  - packages/adapters/src/integrations/connection-context.ts
  - packages/adapters/src/integrations/connector-registry.ts:100-131
Schema / Migration: 无
API / RPC: 无
Runtime / Adapter: context.organizationIntegrations 只含 id/kind/catalogKey/providerIdentity
Web / Mobile / Desktop: 无
授权与安全边界: 上下文只声明“组织拥有哪些集成”，不含 secret、不含 Grant 结论
测试: organization-integration-runtime.test.ts:68；run-assembly-records.test.ts
迁移 / 回滚: 无
验收: 上下文字段不携带明文凭证
遗留风险: 字段当前没有任何 Provider 消费
```

关键事实：

- `AdapterContext` 新增 `organizationIntegrations?: OrganizationIntegrationContext[]`（`types.ts:45-57`），语义写明“只有集成归属，权限每次调用重新判定”。
- 该字段由 `run-assembly-records.ts:392-409` 填充，条件是 `status = connected` 且组织拥有当前 Run 的 Space。
- **除测试外没有任何 Provider 读取它**（全仓库仅 6 处引用，5 处是定义/填充，1 处是测试）。因此它目前是“预留但未接线”的元数据，不能当作已完成的组织解析路径。
- `ConnectorRegistry.execute()` 仍只按 `connectedConnections` 过滤；组织 MCP 走 `McpConnector` 自身的 `BotMcpServer` 查询，不经过该过滤。

## 7. E0-05 Connection Resource Resolver

```text
Task ID: E0-05
基线 Commit: ba99dd5b
目标: 确认 Tool Authorization 中资源解析的覆盖范围
源码证据: packages/adapters/src/runs/tools/tool-authorization.ts:184-325, 429-444
现有模块与调用链: requirementsFor → resourceFor → evaluateAuthorization
改造策略: EXTEND
真实文件路径:
  - packages/adapters/src/runs/tools/tool-authorization.ts
  - packages/adapters/src/integrations/organization-integration-runtime.ts
Schema / Migration: 无
API / RPC: 无
Runtime / Adapter: 组织集成在 resourceFor 之前用工具名前缀单独解析
Web / Mobile / Desktop: 无
授权与安全边界: connection 资源仍只查个人 Connection(spaceId,id)
测试: organization-integration-mcp-servers.postgres.test.ts:417-491
迁移 / 回滚: 无
验收: 未知/跨组织 integrationId 一律拒绝
遗留风险: 无 Organization Integration 资源类型
```

- 个人路线：`resourceFor()` 的 `connection` 分支仍是 `db.connection.findFirst({ where: { spaceId: run.spaceId, id: target } })`（`tool-authorization.ts:290-293`），未改。
- 组织路线：不进入 `resourceFor`，而是在 `authorizeToolCall()` 里先调用 `authorizeOrganizationIntegrationTool()`。该函数按 `mcp__org-<id>__` 提取 integrationId，查 `{ id, organizationId }`，要求 `status = connected`，再走 kind 能力门禁与 Grant。解析失败返回 `integration_unavailable`，跨组织查不到同样返回该码，不泄露资源是否存在。
- 缺口：`Requirement.resourceType` 仍只有 `tool | bot | routine | connection | computer | space`，没有 `integration`；组织集成不进 V3 `evaluateAuthorization`，因此 `connection:use` 与新增的 `integration:use` 都不会作用在组织集成上，组织集成的唯一门禁是 Grant + `tool:use/execute`。

## 8. E0-06 Tool Gate 授权、审批、Effect Claim 与执行顺序

```text
Task ID: E0-06
基线 Commit: ba99dd5b
目标: 确认授权一定发生在审批、Effect Claim 与外部副作用之前
源码证据: packages/adapters/src/runs/tools/run-tool-gate.ts:213, 611, 732；run-tool-call.ts:269
现有模块与调用链: gateToolCall → authorizeToolCall → policy/approval → recordEffect → createToolCall → claimEffect → execute
改造策略: REUSE；工作区的 beforeClaim 属 EXTEND（未提交）
真实文件路径:
  - packages/adapters/src/runs/tools/run-tool-gate.ts
  - packages/adapters/src/runs/tools/run-tool-call.ts
  - packages/adapters/src/runs/tools/tool-authorization.ts
  - packages/adapters/src/runs/lifecycle/run-effects.ts
Schema / Migration: external_effects（既有）
API / RPC: 无
Runtime / Adapter: 组织集成校验在 authorizeToolCall 内、requirementsFor 之前
Web / Mobile / Desktop: 无
授权与安全边界: 授权数据库异常 → denied("authorization_unavailable")，fail closed
测试: run-tool-gate.test.ts；organization-integration-mcp-servers.postgres.test.ts:417-491
迁移 / 回滚: 无
验收: 拒绝路径不产生 approved / executing 的 Effect
遗留风险: HEAD 在 recordEffect 与 claimEffect 之间没有二次复核
```

顺序核对（HEAD）：

1. `authorizeToolCall()`（`run-tool-gate.ts:213`）——含组织集成状态、Provider 能力、Grant、V3 live ∩ frozen。
2. 策略、审批、Auto Review。
3. `recordEffect()`（`:611`）——只读且无需审批的工具可跳过。
4. `createToolCall()`（`:732`）→ `claimEffect()`（`run-tool-call.ts:269`）→ Provider 执行。

工作区差异：`beforeClaim` 在 claim 事务内再跑一次 `authorizeToolCall(ctx, request, manifest, tx)`，任何拒绝抛 `ToolAuthorizationClaimError`。这补上了第 3–4 步之间的窗口，以及“审批等待期间被撤权”的竞态。该能力尚未提交，不能算 HEAD 已有。

未覆盖的执行入口：`packages/adapters/src/routines/routine-watch.ts:735-765` 直接 `discoverTools` + 调用工具，不经过 Tool Gate / Effect Claim。组织 MCP 工具在此路径上只受 `McpConnector.authorizedTools()` 的 Grant 检查保护，没有 `authorizeToolCall` 的第二次判定。

## 9. E0-07 Secret Store / Infisical / Worker

```text
Task ID: E0-07
基线 Commit: ba99dd5b
目标: 确认企业凭证的封存、读取与隔离边界
源码证据: apps/api/src/integrations/organization-integration-credentials.ts:28-47；packages/adapters/src/secrets/secret-store-factory.ts；packages/adapters/src/secrets/secret-holder-columns.json:7
现有模块与调用链: complete/rotate → secrets.put(recordId) → ciphertext 列；MCP connectSession → secrets.load(ref, recordId)
改造策略: REUSE（现有 Secret Store）
真实文件路径:
  - packages/adapters/src/secrets/secret-store-factory.ts
  - packages/adapters/src/secrets/secret-holder-columns.json
  - packages/adapters/src/secrets/secret-persistence.ts:145
  - packages/adapters/src/providers/secret-store/infisical/infisical-secret-store.ts
  - apps/worker/src/secret-store.ts
  - apps/api/src/integrations/organization-integration-credentials.ts
Schema / Migration: organization_integration_credentials.ciphertext（已登记为 checked 封存列）
API / RPC: credentials.begin / complete / rotate / revoke / status（只回元数据）
Runtime / Adapter: Worker 复用同一 store；组织凭证不经个人 Secret 表
Web / Mobile / Desktop: 无凭证 UI
授权与安全边界: 写前 requireOrganizationIntegrationManager；失败则删除已写密文
测试: organization-integration-credentials.postgres.test.ts:117-320
迁移 / 回滚: 无
验收: API 响应、审计、Run Snapshot、Worker Payload 均无明文
遗留风险: 撤销未释放 Secret Store 记录；无 Broker handle 路径（未提交）；OAuth 无授权流程；过期凭证运行期仍可装载
```

- 企业凭证有独立列与独立生命周期，不复用 `Secret.userId`；`Secret` 表的 `userId` 仍必填。
- 写入路径是“客户端提交明文 → 服务端封存”，因此 `oauth` 类型只是命名：没有 `begin → 授权页 → 回调` 的浏览器流程，也没有 refresh 轮转；`McpOAuthSession` 未被企业路径使用。
- 过期只是展示状态：`credentialDto()` 用 `effectiveOrganizationIntegrationCredentialStatus()` 把过期读成 `expired`，但运行期装载不看 `expiresAt`。
- 撤销把 `ciphertext` 置空却不调用 `secrets.delete`，Secret Store 中的密文依赖后续清理流程释放。
- `ciphertext` 列已进入 `secret-holder-columns.json` 的 `checked` 列表，具备 write-ahead 清理前提。
- `secret-persistence.ts:145` 已把模型映射到物理表，清理与轮换可定位。
- 工作区的 `SecretBrokerHandle` + broker 服务尚未提交，因此“短期单次 handle 换取凭证”的能力不属于 HEAD。

## 10. E0-08 RLS、审计事件与 Integration E2E

```text
Task ID: E0-08
基线 Commit: ba99dd5b
目标: 确认新表的租户隔离、审计覆盖与可验证性
源码证据: packages/db/src/database/row-security.ts:104-160；迁移 20270101150000/160000/170000；organization-integration-*.ts 的 recordAuditEventInTransaction
现有模块与调用链: Prisma 扩展拦截 → 无上下文即拒绝；管理操作在事务内写审计
改造策略: REUSE；补测试属 EXTEND
真实文件路径:
  - packages/db/src/database/row-security.ts
  - packages/db/src/database/row-security.postgres.test.ts:1239-1249
  - packages/db/prisma/migrations/20270101150000_organization_integration_resources/migration.sql:28
  - packages/db/prisma/migrations/20270101160000_organization_integration_credentials/migration.sql:32
  - packages/db/prisma/migrations/20270101170000_organization_integration_grants/migration.sql:77
  - packages/db/src/account/audit-events.ts
Schema / Migration: 三张表均 ENABLE ROW LEVEL SECURITY + tenant policy
API / RPC: 无 audit / usage / health 查询接口
Runtime / Adapter: 无
Web / Mobile / Desktop: 无
授权与安全边界: 业务 Handler 未使用 runAsSystem 绕过
测试: 有 Postgres 级隔离测试；无产品 E2E
迁移 / 回滚: 删除新表即可回滚
验收: 跨组织读写被拒绝
遗留风险: CapabilityInstall 无 RLS；无企业集成 E2E
```

RLS 现状：

- `ROW_SECURITY_MODELS` 已含 `OrganizationIntegrationResource` / `Credential` / `Grant`（`row-security.ts:151-153` 附近）。
- `row-security.postgres.test.ts:1239-1249` 断言“数据库里启用 RLS 的表集合”等于“注册集合”，因此新表已受保护；也正因为是集合相等断言，`CapabilityInstall` 缺失不会被报出（两边都没有它）。
- `CapabilityInstall` 仍未注册、未启用 RLS：历史缺口，MISSING。

审计事件（已实现）：

```text
organization.integration.created / updated / disabled / deleted
organization.integration.credential.begun / activated / rotated / revoked
organization.integration.grant.created / updated / deleted
organization.integration.mcp.configured / updated / removed / assigned / unassigned
```

未覆盖：Tool Discovery、Tool Allow/Deny 拒绝原因、MCP Probe 结果、调用成功/失败与延迟、高风险外发。这些属于 E6/E7 的运营面，目前 MISSING。

测试现状：

| 层 | 文件 | 覆盖 |
|---|---|---|
| 单元 | `packages/core/src/integrations/organization-integration-grant-resolver.test.ts` | Grant 合并、Deny 优先、过期 |
| 单元 | `packages/adapters/src/integrations/organization-integration-runtime.test.ts` | 工具名前缀、状态、kind 门禁 |
| 单元 | `packages/adapters/src/mcp/mcp-session-key.test.ts` | Session Key 隔离 |
| Postgres | `packages/db/src/integrations/organization-integrations.postgres.test.ts` | CRUD、跨组织、无管理权限 |
| Postgres | `apps/api/src/integrations/organization-integration-{credentials,grants,mcp-servers}.postgres.test.ts` | 凭证生命周期、Grant 矩阵、MCP 分配与执行前判定 |
| 产品 E2E | 无 | MISSING |
| Web / Mobile E2E | 无 | MISSING |

## 11. E0-09 Ownership ADR 与迁移方案

```text
Task ID: E0-09
基线 Commit: ba99dd5b
目标: 定稿所有权模型、备选方案、迁移与回滚
源码证据: 本文第 3-10 节；docs/enterprise/05-09
现有模块与调用链: 见 ADR 第 13 节符合性表
改造策略: NEW（ADR 已 Accepted，E1-E5 已实施）
真实文件路径:
  - docs/enterprise/04-organization-integration-ownership-adr.md
Schema / Migration: 迁移 20270101150000-180000（additive）
API / RPC: organizations.integrations.*
Runtime / Adapter: 见 E0-04 / E0-05 / E0-06
Web / Mobile / Desktop: MISSING
授权与安全边界: 见 ADR 第 8 节
测试: 见 E0-08
迁移 / 回滚: 关闭企业入口 → 保留个人数据 → 新表可留可删；远端 Provider 授权需单独撤销
验收: ADR 第 11 节
遗留风险: ADR 第 14 节
```

完整决策与实施符合性见 [04-organization-integration-ownership-adr.md](04-organization-integration-ownership-adr.md)。

## 12. 交付检查

| 要求 | 证据 | 状态 |
|---|---|---|
| E0-01 所有权关系 | 第 3 节、Schema、四个迁移 | 完成 |
| E0-02 Provider 支持 | 第 4 节、Provider 描述符 | 完成；无 Provider 级能力契约 |
| E0-03 MCP Session | 第 5 节、`mcp-connector.ts` | 完成；记录撤销不失效 |
| E0-04 Context 传递 | 第 6 节 | 完成；字段未被消费 |
| E0-05 Resolver | 第 7 节 | 完成；组织集成绕开 V3 资源判定 |
| E0-06 Gate 顺序 | 第 8 节 | 完成；`beforeClaim` 未提交 |
| E0-07 Secret Store | 第 9 节 | 完成；Broker 未提交 |
| E0-08 RLS/Audit/E2E | 第 10 节 | 完成；记录 RLS 与 E2E 缺口 |
| E0-09 ADR/迁移 | 第 11 节及 ADR | 完成 |

**E0 验收结论**：E0 已完成并按 `ba99dd5b` 重审计，未修改 Schema、迁移或业务代码。个人连接语义无回归证据；企业共享执行当前仅 MCP 生效，其余 kind 明确拒绝。E6（管理后台）、E7（灰度与安全发布）与 E0 中标注的 PARTIAL / MISSING 项是本轮后续工作的输入。

## 参考资料

- 初版审计与 ADR：本文档 Git 历史（`04c905d08`）
- Composio B2B agents：https://docs.composio.dev/docs/b2b-agents.md
- Composio shared connections：https://docs.composio.dev/docs/extending-sessions/shared-connections.md
- Pipedream Connect API：https://pipedream.com/docs/connect/api/
- Pipedream projects：https://pipedream.com/docs/projects.md

# Ella V4 E0 — Integration Hub 与共享连接现状审计

> 类型：只读源码审计
>
> 基线 Commit：`9e753a085ea60779555b5d57fdccf6d332d67dd3`
>
> 审计日期：2026-11-29
>
> 方法：以 HEAD 的已提交源码为基线，并单独标记工作区未提交改动；逐文件阅读、迁移 SQL 核对、官方 Provider 文档核对。
>
> 范围：Connection、McpServer、BotMcpServer、CapabilityInstall、Secret、OAuth/Session、AdapterContext、Discovery、Tool Gate、Secret Store、RLS、Audit 与 Integration E2E。
>
> 限制：E0 不修改数据库、Runtime 或业务源码。本文件中的 V4 新模型均为建议，不代表当前已经存在。

## 1. 结论摘要

1. **V3 已真实落地**：Workspace Resolver、RBAC/ABAC Policy、Run Authorization Snapshot、实时 Tool Authorization、RLS 和授权审计均已存在。不能重建第二套 Authorization Service。
2. **现有集成是个人/Space 所有权**：`Connection`、`McpServer`、`CapabilityInstall` 同时要求 `spaceId + userId`；`Secret` 要求 `userId`。`allSpaces` 是个人资源跨自己的 Space 可用，不是组织共享。
3. **现有 Tool Gate 顺序基本正确**：Authorization 在审批和 Effect Claim 之前；工作区还在增强事务内 `beforeClaim` 重校验。V4 应扩展这条链路，而不是另建执行入口。
4. **Grant 不能只控制工具可见性**：必须在 Provider Discovery 前过滤连接，在审批/Claim 前授权，并在 Provider 执行前再次防御性校验；Routine Watch 和 Installed Connector 也必须覆盖。
5. **Secret Broker 尚未进入 HEAD**：工作区存在未提交的 broker/schema/API/supervisor 实现，不能把它写成已提交能力，也不能假设它已经提供组织凭证所有权。
6. **Provider 能力不同**：Composio 官方支持 workspace-owned 身份和 experimental SHARED 连接；Pipedream 官方 Connect 文档证明项目与 external-user 作用域，但未证明组织共享/服务账号契约。Pipedream 默认保持个人授权，不能猜测支持企业共享。
7. **明确 RLS 缺口**：`CapabilityInstall` 不在 `ROW_SECURITY_MODELS` 中，也没有对应 RLS 迁移；不能宣称所有业务表已隔离。
8. **没有 V4 E2E**：现有连接与授权测试不能替代跨组织、跨成员、Grant 撤销、凭证轮换和 Worker 恢复的企业集成验收。

## 2. 证据口径：HEAD 与工作区

| 证据 | 状态 | 说明 |
|---|---|---|
| V3 表、迁移、RLS、Workspace/Auth Resolver | HEAD | 已提交，可复用 |
| `connectedConnections`、Registry Discovery/Dispatch、Run Assembly | HEAD | 已提交 |
| Tool Gate、Effect Claim、Worker 重装配 | HEAD + 工作区增强 | 基线已有；工作区新增事务内授权复核与审批 manifest 绑定 |
| Secret Broker handle、API、supervisor、CLI、migration | **仅工作区，未提交** | 路径为 `packages/adapters/src/secrets/broker/`、`apps/api/src/secrets/`、`infra/sandboxes/supervisor/src/secret-broker.ts`、`packages/db/prisma/migrations/20270101120000_secret_broker_handles/` |
| Organization Integration / Credential Binding / Integration Grant | 不存在 | 当前没有对应 Prisma model、Resolver、API 或 Runtime 执行检查 |
| V4 Enterprise Integration E2E | 不存在 | 需要新增，不能复用个人连接测试冒充 |

本审计不读取、不输出任何 `.env`、密文或真实凭证。

## 3. 现有模块与真实调用链

### 3.1 个人 Connection 生命周期

```text
apps/api/src/routes/connections.ts
  → apps/api/src/integrations/connection-flows.ts
    → ConnectorRegistry.managed(connectorId)
    → ManagedConnectorProvider.begin / complete / revoke
    → Connection(spaceId, userId, connectorId, provider, secretId?, providerRef?)
```

- API 的读取、同步与撤销使用 `spaceId + userId` 作为所有者边界。
- `packages/adapters/src/integrations/connection-context.ts` 的 `connectedContext()` 只序列化连接元数据，不授予权限。
- 同文件 `selectRunConnections()` 恢复个人连接状态；其中对特定 provider 的兼容分支属于现有个人连接逻辑，V4 不得把 provider id 扩散到共享业务代码。

### 3.2 Discovery 与 AdapterContext

```text
assembleRunTurn
  → loadRunRecords
  → connectRun
  → selectRunConnections / connectedContext
  → ConnectorRegistry.discoverTools(context)
  → 每个 provider.discoverTools(context)
  → selectRunTools
  → createRunContext
  → tool execution
```

真实文件：

- `packages/adapter-kit/src/types.ts`：`AdapterContext.connectedConnections`。
- `packages/adapters/src/runs/assembly/run-assembly.ts`
- `packages/adapters/src/runs/assembly/run-assembly-records.ts`
- `packages/adapters/src/runs/assembly/run-assembly-context.ts`
- `packages/adapters/src/runs/assembly/run-context.ts`
- `packages/adapters/src/integrations/connector-registry.ts`
- `packages/adapters/src/integrations/connection-context.ts`

**关键风险**：Registry 当前向所有 provider fan-out。仅过滤最终工具列表不能阻止 provider 在 Discovery 阶段发起网络请求。Grant 过滤必须发生在 Provider Discovery 之前。

Installed Connector 不走 `Connection` 行，需单独在 `packages/adapters/src/integrations/installed-connectors.ts` 的安装查询、`discoverInstall()` 和凭据加载前授权。

### 3.3 Tool Authorization 与 Effect Claim

```text
applyTool
  → resolveToolRequest / prepareToolRequest
  → gateToolCall
    → manifest / policy snapshot
    → authorizeToolCall
      → requirementsFor
      → resourceFor(connection)
      → current live authorization ∩ frozen Run ceiling
    → approval / review
    → effect key
    → recordEffect（创建 intended）
    → createToolCall
    → claimEffect（executing）
      → beforeClaim 事务内重校验（工作区增强）
  → connectorTool
  → ConnectorRegistry.execute
  → provider network call
```

真实文件：

- `packages/adapters/src/runs/tools/run-tools.ts`
- `packages/adapters/src/runs/tools/run-tools-integrations.ts`
- `packages/adapters/src/runs/tools/run-tool-request.ts`
- `packages/adapters/src/runs/tools/tool-authorization.ts`
- `packages/adapters/src/runs/tools/run-tool-gate.ts`
- `packages/adapters/src/runs/tools/run-tool-call.ts`
- `packages/adapters/src/runs/lifecycle/run-effects.ts`

Connection Resource Resolver 当前只执行：

```ts
db.connection.findFirst({ where: { spaceId: run.spaceId, id: target } })
```

V4 必须同时解析企业 Integration Resource、Credential Binding 和 Grant。解析不到资源时拒绝，不能回退到个人连接，也不能默认 Allow。

### 3.4 Routine 与 Worker

- `packages/adapters/src/routines/routine-watch.ts` 直接 Discovery 并执行只读工具，**不经过普通 Run Tool Gate/Effect Claim**。它仍会访问外部服务，必须增加 Discovery 过滤和执行前 Grant 检查。
- `packages/adapters/src/runs/executor/executor.ts` 通过 `assembleRunTurn` 重装配，Worker 没有另一条可绕过授权的集成执行入口。
- `apps/worker/src/index.ts` 恢复执行时必须重新校验组织、成员、Service Identity、资源状态和 Grant。

### 3.5 MCP、Secret 与 Broker

- MCP Runtime：`packages/adapters/src/mcp/mcp-connector.ts`、`remote-mcp.ts`、`mcp-oauth.ts`。
- MCP 管理/Probe：`apps/api/src/integrations/mcp-servers.ts`、`mcp-approval.ts`。
- Secret Store：`packages/adapters/src/secrets/secret-store-factory.ts`。
- Infisical adapter：`packages/adapters/src/providers/secret-store/infisical/infisical-secret-store.ts`。
- Worker 组合根：`apps/worker/src/index.ts`、`apps/worker/src/secret-store.ts`。
- Secret Broker：**仅工作区**，`packages/adapters/src/secrets/broker/`、`apps/api/src/secrets/`、supervisor 转发与 CLI。

Secret 值只能在 Provider/Secret Broker 的执行边界内解封；不得进入 Prompt、Model Message、Run Snapshot、Worker Payload、审计或 API 响应。

## 4. E0-01 — 所有权与关系

| 模型 | 当前所有者 | 共享语义 | V4 判断 |
|---|---|---|---|
| `Connection` | 必需 `spaceId + userId` | 无组织共享字段 | 保持个人语义，新增企业资源抽象 |
| `McpServer` | 必需 `spaceId + userId` | `allSpaces`、`allBots` 为个人范围 | 不复用为组织共享 Server |
| `BotMcpServer` | Bot/Server 分配关系 | `allowAllTools`、`allowedTools` | 保留为 Bot 绑定层，不承担组织所有权 |
| `CapabilityInstall` | 必需 `spaceId + userId` | `allSpaces` 为个人范围 | 保留个人安装；企业安装另建归属 |
| `Secret` | 必需 `userId`，`spaceId` 可空 | 空 Space 表示该用户跨 Space | 不能改成组织凭证或自动转换 |
| `McpOAuthSession` | `spaceId + userId + serverId` | 个人 OAuth 状态 | 企业 OAuth 需要独立主体与缓存键 |

`BotMcpServer` 的独立外键没有强制 Bot、Server、Space 同属一个组织。企业绑定必须增加同组织约束或在服务层以事务和复合外键保证，不能仅信任现有 ID。

## 5. E0-02 — Provider Capability 表

| 能力 | Composio | Pipedream | Ella 当前实现 |
|---|---|---|---|
| 个人/member connected account | 支持，按 `userID` 隔离 | 支持，按 `external_user_id` 隔离 | 支持 |
| workspace-owned 专用服务身份 | **官方支持**，例如 `org_42:integration`；不依赖真实成员 | 未获官方文档证实 | 未实现 |
| 跨用户共享 connected account | **支持，但 experimental SHARED**；必须显式 pin，默认拒绝，ACL Deny 优先 | 未获官方文档证实 | 未实现 |
| OAuth client / auth config 属于项目 | 支持 custom/programmatic auth config | OAuth client 属于 project/workspace | 当前只消费已有配置 |
| 组织级共享 ACL 由 Ella Grant 决定 | 应用仍须授权每个成员；Provider ACL 不能替代 Ella Grant | 不能假定存在该契约 | 缺失 |
| 生产默认策略 | workspace identity 可用；SHARED 需锁版本并验证 | 保持个人连接，除非后续取得明确证据 | — |

官方证据：

- Composio 明确区分 member-owned 与 workspace-owned，并要求应用负责成员授权。
- Composio SHARED 连接的 ACL 位于 `experimental` 字段；每个 toolkit 最多 pin 一个 SHARED 连接；Provider 文档要求 pin 并测试 SDK 版本后才能进入生产租户模型。
- Pipedream Connect 资源属于 project；用户以 `external_user_id` 标识。project/workspace OAuth client 不等于 workspace-owned end-user credential。
- Ella 当前 `ConnectionAuthProvider.describe()` 只声明通用 OAuth 能力，没有 ownership/service identity/sharing capability。V4 应新增 provider-neutral capability，不能在共享业务代码中按 provider id 分支。

**结论**：Composio 可进入 E4 的 workspace identity + 显式 connected account pinning 设计；SHARED 只能作为有 feature gate、版本锁定和离线 conformance 的可选路径。Pipedream 的企业共享标为 `DEFER / 未证实`。

## 6. E0-03 — MCP OAuth Session Cache

现有能力：

- PKCE、refresh locking/rotation、authorization generation、stale-write rejection。
- Remote session key 包含 scope、endpoint、private-endpoint policy、elicitation 和 credential-header digest。
- Local session key 包含 server/Space/User；revision、secret record 或 plaintext digest 变化时重连。
- Disconnect 删除 OAuth 状态并提升 generation。
- Probe 复用同 revision session；否则独立连接并关闭。

V4 session key 至少必须包含：

```text
organizationId
integrationResourceId
serverId / endpoint identity
transport + configRevision
credentialBindingId + credentialVersion/digest
principal type
serviceIdentityId OR userId
authorization/grant policy version
```

撤销、禁用、轮换、revision 变化和 grant/policy 变化必须使 session 失效。企业 OAuth state 不能继续写入个人 `spaceId + userId` 模型；共享 MCP 凭证也不能继续使用创建者的 `Secret.spaceId = null` 冒充组织凭证。

## 7. E0-04 — AdapterContext 传递

`AdapterContext` 是正确扩展点，保留 `connectedConnections` 的 provider-neutral 元数据，但需要明确的 organization/resource/credential version/binding 身份。Grant 过滤后的上下文才可传给 provider。

传播要求：

1. 先解析企业资源与 Grant，再构造 context。
2. 过滤 `connectedConnections` 后再调用 `ConnectorRegistry.discoverTools()`。
3. 执行时以服务端解析结果为准，不能信任模型提供的 resource id、credential id 或 owner。
4. Lazy `resolveCall` 可能触发 provider Discovery；必须无副作用或先完成授权。
5. 不给 context 添加明文 secret 字段。

## 8. E0-05 — Connection Resource Resolver

扩展 `tool-authorization.ts` 时必须同时处理：

- 个人 `Connection` 路线：维持当前 Space/User 隔离。
- 企业 connector 路线：解析 organization integration、credential binding、principal grant。
- Installed MCP 路线：`connectorId`/`resourceId` 指向 install 时，不能错误查询 `Connection`。
- 未知 ID、跨组织 ID、禁用资源、撤销 Grant：全部拒绝。
- 同一请求既命中个人又命中企业资源时，必须明确唯一资源，不能 fallback。

Grant 校验应成为 Authorization Requirement/Decision 的一部分，并复用 V3 的 deny reason 和审计路径。

## 9. E0-06 — Tool Gate 顺序

必须保持并验证：

```text
manifest + V3 authorization + Integration Grant
  → deny audit（若拒绝）
  → approval / review
  → ExternalEffect intended
  → transactional claim + beforeClaim revalidation
  → provider execution
  → completion / failure audit
```

- Authorization 与 Grant 数据库故障必须 fail closed。
- 审批等待期间撤销 Grant，恢复后必须拒绝，不能复用旧审批越过新权限。
- `recordEffect` 不是唯一边界；`claimEffect` 事务内重校验必须覆盖最新 Grant。
- Registry dispatch、Installed Connector 执行前、Routine Watch 执行前增加防御性检查。
- 审计记录 resource/grant/policy 版本与拒绝原因，不记录 token、Authorization Header 或敏感 body。

## 10. E0-07 — Secret Store / Infisical / Worker

当前 Secret Store 支持：

- `SECRET_STORE=infisical` 时 Postgres 保存 ciphertext/reference，值保存在 Infisical。
- 默认使用 AES-256-GCM 本地加密。
- Infisical 使用 record-bound key 和有界缓存。
- Worker 复用同一 store，并带 write-ahead/persistence wrapper。

工作区 broker 额外提供随机单次 handle、hash 存储、短 TTL、消费后解密、Run 网络策略复核等能力；**这些尚未提交**。

V4 需要独立的组织 Credential Binding 与 secret reference。个人 `Secret.userId` 不得被清空或复制为组织凭证。组织 secret 的读取必须由服务端完成，Worker 仅接收 resource/binding 标识，不接收 secret 值。

## 11. E0-08 — RLS、Audit 与 E2E

### RLS

已有：Organization、Member、Space、SpaceMember、Invitation、Authorization 表、Connection、McpServer、McpServerSpace、McpOAuthSession、BotMcpServer、CapabilityInstallSpace。

缺口：`CapabilityInstall` 没有注册到 `ROW_SECURITY_MODELS`，未发现对应 RLS 策略。V4 新表必须同时具备：

- `ENABLE ROW LEVEL SECURITY` 与 tenant policy。
- 组织、Space、资源之间的复合外键或等价数据库约束。
- 索引与迁移。
- 跨组织读取/写入/删除测试。
- 业务 Handler 禁止用 `runAsSystem` 绕过授权。

### Audit

已有 `recordAuditEvent()`、`recordAuditEventInTransaction()` 与 Tool Audit。V4 需新增资源创建/更新/禁用、Credential 绑定/轮换/撤销、Grant 变更、Discovery/Execution deny 事件；事件只含标识和版本，不含 secret。

### E2E

现有 `packages/testkit/src/product/connections.test.ts`、`journeys.test.ts`、`authorization.test.ts` 覆盖个人连接、撤销和基础跨 Space 隔离。缺少：

- 两成员同组织共享、跨组织拒绝。
- Role/Department/Member/Agent/Space/Service Identity Grant 矩阵。
- Deny 优先、审批中撤销、Claim 事务故障。
- 凭证轮换与 MCP session 失效。
- 员工离职/创建者删除后企业资源仍可用。
- Worker 恢复重新授权。
- Routine Watch 与 Installed Connector。
- Secret 不出现在 Prompt、Message、Snapshot、Job Payload、日志和 API。

## 12. E0-09 — Ownership ADR 与迁移方案

所有权的完整决策、备选方案、数据模型边界、迁移和回滚见 [04-organization-integration-ownership-adr.md](04-organization-integration-ownership-adr.md)。

建议摘要：

- **新增** `OrganizationIntegrationResource` 统一承载 MCP/OpenAPI/GraphQL/Managed Connector。
- **新增** Organization Credential Binding，不复用个人 Secret 所有权。
- **新增** Integration Grant，叠加在 V3 Authorization 之上。
- 个人 Connection/MCP/CapabilityInstall 保持原语义。
- 不批量把个人连接转成企业资源，不复制员工 OAuth Token。
- 迁移采用 additive schema → 显式管理员创建/重新授权 → 灰度 → 验证；回滚关闭企业入口，不删除个人数据。

## 13. E0 交付检查

| 要求 | 证据 | 状态 |
|---|---|---|
| E0-01 所有权关系 | 第 4 节、Prisma schema、API/context 路径 | 完成 |
| E0-02 Provider 支持 | 第 5 节、官方文档 | 完成；Pipedream 明确保留未知 |
| E0-03 MCP Session | 第 6 节、mcp-oauth/remote-mcp/mcp-connector | 完成 |
| E0-04 Context 传递 | 第 3.2、7 节 | 完成 |
| E0-05 Resolver | 第 3.3、8 节 | 完成 |
| E0-06 Gate 顺序 | 第 3.3、9 节 | 完成 |
| E0-07 Secret Store | 第 10 节 | 完成；区分未提交 broker |
| E0-08 RLS/Audit/E2E | 第 11 节 | 完成；记录 RLS 与测试缺口 |
| E0-09 ADR/迁移 | 第 12 节及 ADR | 完成 |

**E0 验收结论**：可以进入 E1 的 additive schema 设计；在 Grant 与企业 Credential Binding 完成前，不得启用任何企业连接执行路径。E0 本身未修改数据库或 Runtime。

## 参考资料

- [Composio B2B agents](https://docs.composio.dev/docs/b2b-agents.md)
- [Composio shared connections](https://docs.composio.dev/docs/extending-sessions/shared-connections.md)
- [Pipedream Connect API](https://pipedream.com/docs/connect/api/)
- [Pipedream Connect users](https://pipedream.com/docs/connect/managed-auth/users.md)
- [Pipedream projects](https://pipedream.com/docs/projects.md)

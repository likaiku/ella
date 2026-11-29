# 09 Connector Runtime（V4 E5）

> 类型：实施记录
>
> 基线 Commit：5db912319615cb5454504f5962982cac042e514b
>
> 范围：Run 上下文中的组织集成元数据、Connector 共享能力契约、Tool Gate 内的 Integration Grant 校验、Provider 中立拒绝、越权与撤销测试。

## Task ID

E5：Connector Runtime（E5-01 至 E5-08）

## 基线 Commit

`5db912319615cb5454504f5962982cac042e514b`。E1 的集成资源、E2 的企业凭证、E3 的 Grant 判定与 E4 的组织 MCP 共享均已在该提交链中独立完成。

## 目标

把组织共享连接接入既有 Tool Runtime，使每一次模型工具调用在任何外部副作用之前完成组织归属、连接状态与 Grant 判定，并保持 Provider 中立：

1. Run 的 Adapter 上下文携带本组织已连接集成的元数据，不含 Grant、工具清单或凭证。
2. Connector 通过能力契约声明是否支持执行组织连接；不支持的 Provider 明确拒绝，绝不静默降级为成员的个人连接。
3. Tool Gate 在 Approval、Policy 与 Effect Claim 之前按组织集成校验状态、能力与 Grant；撤销、过期或状态变化在下次调用即时生效。
4. MCP 仍是当前唯一支持组织共享的集成类型；Composio、Pipedream、OpenAPI、GraphQL、Managed 一律显式拒绝，等待各自的组织身份能力落地。

## 源码证据

- `packages/adapters/src/runs/tools/run-tool-gate.ts`：`authorizeToolCall()` 在 Approval/Policy 与 `claimEffect` 之前调用；既有测试断言“拒绝发生在上报 Effect 之前”。
- `packages/adapters/src/runs/tools/tool-authorization.ts`：`resourceFor()` 从数据库构造 Tool/Bot/Routine/Connection/Computer 的可信资源，V3 `evaluateAuthorization()` 在此收敛。
- `packages/adapters/src/runs/assembly/run-assembly-records.ts`：`connectRun()` 组装 `AdapterContext`（`connectedContext()`、`organizationIntegrations`、`connectedProviders`）。
- `packages/adapters/src/integrations/connection-context.ts`：`connectedContext()` 与 `selectRunConnections()` 的既有语义；组织元数据复用同一入口。
- `packages/adapters/src/integrations/connector-registry.ts`：`ConnectorRegistry` 的工具路由与 Provider 注册；能力读取复用 `describe()`。
- `packages/adapters/src/mcp/mcp-connector.ts`：E4 的 `organizationAccess()`、`mcpSessionKey()` 与企业凭证装载；本 Epic 补充 `organizationSharing: "supported"`。
- `packages/db/src/integrations/organization-integration-grants.ts`：E3 的 `resolveOrganizationIntegrationGrantForSubject()` 每次读 Grant，无缓存。
- `packages/core/src/integrations/organization-integration-grant-resolver.ts`：`resolveOrganizationIntegrationGrant()` 的 deny 优先、过期视为缺省、按 principal 合并语义。

## 现有模块与调用链

- 工具执行：模型 Tool Call → `run-tool-gate.ts` → `authorizeToolCall()`（V3 权限）→ Approval/Policy → Effect Claim → `ConnectorRegistry.execute()` → Provider。
- 工具发现：`connectRun()` → `ConnectorRegistry.discoverTools(context)` → `McpConnector.authorizedTools(context)`（E4 的分配 + Grant）→ catalog。
- 组织上下文：E4 的组织 Server 行、E3 的 Grant、E2 的 active 凭证均由数据库按 `organizationId + spaceId` 解析，模型参数不参与。
- 既有能力声明：`ConnectorCapabilities`（`discover`、`oauth`、`secretsBrokered`）由 `describe()` 返回，Registry 与设置界面读取同一契约。

## 改造策略

| 项目 | 策略 |
| --- | --- |
| E5-01 Adapter 上下文 | EXTEND：`AdapterContext.organizationIntegrations` 只携带 `integrationId/kind/catalogKey/providerIdentity` 元数据 |
| E5-02 Connector 解析 | EXTEND：`ConnectorRegistry.organizationSharing(connectorId)` 读取 Provider 声明的共享能力，缺省 `refused` |
| E5-03 `connection-context.ts` | EXTEND：新增 `organizationIntegrationContext()`，复用 `connectRun()` 的装配点 |
| E5-04 Resource Resolver | REUSE：组织集成按 `id + organizationId` 从数据库解析；V3 `resourceFor()` 不变 |
| E5-05 Grant 接入 Gate | EXTEND：`authorizeOrganizationIntegrationTool()` 在 V3 权限循环之前执行 |
| E5-06 先于 Effect Claim | REUSE：插入点位于 `run-tool-gate.ts` 的授权阶段，早于 Approval/Policy 与 `claimEffect` |
| E5-07 Provider 接入 | DEFER（显式拒绝）：MCP 支持；Composio、Pipedream、OpenAPI、GraphQL、Managed 未声明组织身份前一律 `provider_organization_unsupported` |
| E5-08 能力契约测试 | EXTEND：Registry 与运行时映射的单测，以及 Postgres 越权用例 |
| Console 与灰度 | DEFER：属于 E6 与 E7 |

## 真实文件路径

- `packages/adapter-kit/src/types.ts`：`AdapterContext.organizationIntegrations`、`OrganizationIntegrationContext`、`ConnectorCapabilities.organizationSharing`。
- `packages/adapters/src/integrations/organization-integration-runtime.ts`（新增）：`organizationIntegrationIdForTool()`、`organizationIntegrationToolName()`、`organizationSharingForKind()`、`authorizeOrganizationIntegrationTool()`。
- `packages/adapters/src/integrations/organization-integration-runtime.test.ts`（新增）。
- `packages/adapters/src/integrations/connector-registry.ts` 与 `.test.ts`：共享能力读取与默认拒绝。
- `packages/adapters/src/integrations/connection-context.ts`：`organizationIntegrationContext()`。
- `packages/adapters/src/runs/assembly/run-assembly-records.ts` 与 `.test.ts`：`connectRun()` 读取已连接集成并扩展上下文。
- `packages/adapters/src/runs/tools/tool-authorization.ts`：组织集成判定与新增拒绝码。
- `packages/adapters/src/mcp/mcp-connector.ts`：`organizationSharing: "supported"`。
- `packages/adapters/src/index.ts`：导出运行时模块。
- `apps/api/src/integrations/organization-integration-mcp-servers.postgres.test.ts`：运行时授权与能力拒绝用例。

## Schema / Migration

无数据结构变化。本 Epic 复用 E1–E4 的 `organization_integration_resources`、`organization_integration_credentials`、`organization_integration_grants`、`mcp_servers.integrationId` 与既有 RLS，不新增表、列或策略。

## API / RPC

无新增或修改 RPC。组织集成判定是运行时内部语义，管理入口继续由 E1–E4 的 `organizations.integrations.*` 提供。

## Runtime / Adapter

- 工具命名：组织 MCP Server 的 Agent 工具为 `mcp__org-<integrationId>__<tool>`（E4 的 slug `org-<integrationId>`）；`organizationIntegrationIdForTool()` 解析集成 ID，`organizationIntegrationToolName()` 还原 Server 自身的工具名。
- 判定顺序：`authorizeOrganizationIntegrationTool()` 依次校验集成属于当前组织且存在、状态为 `connected`、集成类型可共享（当前仅 `mcp`）、E3 Grant 允许该工具名。任一步不满足即拒绝，错误码为 `integration_unavailable`、`provider_organization_unsupported` 或 `integration_grant_denied`。
- Grant 语义：工具名以 Server 自身名称参与 Grant 的 allow/deny 匹配；空 `allowedTools` 允许全部，显式 deny 优先，过期视为缺省；每次调用重新读取，无进程内缓存。
- 非组织工具：不带 `mcp__org-` 前缀的工具直接放行，由既有 V3 授权继续处理；`authorizeOrganizationIntegrationTool()` 不触碰数据库。
- 上下文装配：`connectRun()` 以 `status = connected` 且组织拥有当前 Space 为条件读取集成元数据，经 `organizationIntegrationContext()` 写入 `AdapterContext`；Grant、工具清单与凭证不进入上下文。
- 能力契约：`ConnectorRegistry.organizationSharing()` 读取 Provider 的 `describe().capabilities.organizationSharing`，未声明视为 `refused`；`McpConnector` 声明 `supported`。
- 既有护栏：`McpConnector` 的 E4 发现与执行路径（`authorizedTools()`、`currentAssignment()`、`organizationAccess()`、企业凭证装载、`secrets.onChange` 驱逐）保持不变。

## Web / Mobile / Desktop

本 Epic 不新增界面。Web、移动端与桌面端继续通过同一 API 与 Runtime 运行；拒绝以既有工具错误路径返回，不新增用户可见文案。

## 授权与安全边界

- 组织集成判定位于 `authorizeToolCall()` 内、V3 权限循环之前，因此先于 Approval、Policy、Effect Claim 与任何外部副作用；拒绝的工具不会留下 Effect 记录。
- 所有组织属性来自数据库：集成归属按 `id + organizationId` 查询，工具名只用于定位集成，不信任模型参数中的组织、连接或 owner。
- 跨组织工具名在查询阶段即视为不存在（`integration_unavailable`），不泄露集成是否存在。
- Grant 在每次调用重新读取，撤销、过期、集成 disable 在下次调用即时生效；`organizationAccess()` 的 Run 内缓存只影响发现，不影响执行时的逐调用判定。
- Provider 不支持组织共享时显式拒绝（`provider_organization_unsupported`），不会回退到成员的个人连接或凭证。
- 判定读取沿用 `runAsSystem`（或既有事务内系统读取）并携带明确原因，业务 Handler 不自行绕过授权；读取失败按 `authorization_unavailable` 拒绝，不 fail-open。
- 企业凭证、Grant 列表与工具清单不进入 `organizationIntegrations` 元数据，也不进入 Prompt、Model Message、Run Snapshot 或 Worker Job Payload。

## 测试

- `packages/adapters/src/integrations/organization-integration-runtime.test.ts`（6 个用例通过）：集成 ID 与工具名解析、个人/内置工具不拦截、非组织工具零数据库读取、MCP 支持与非 MCP 拒绝、元数据序列化不含 Grant 与凭证。
- `packages/adapters/src/integrations/connector-registry.test.ts`（7 个用例通过）：声明 `supported` 的 Provider、未声明与未知 Provider 均返回 `refused`，既有路由与 manifest 用例不回归。
- `packages/adapters/src/runs/tools/tool-authorization.test.ts`（22 个用例通过）：既有 V3 授权、快照与 ceiling 语义不回归。
- `packages/adapters/src/runs/assembly/run-assembly-records.test.ts`（2 个用例通过）：上下文装配读取集成元数据，工具发现异常仍不产生未处理拒绝。
- `apps/api/src/integrations/organization-integration-mcp-servers.postgres.test.ts`（`VERIFY_DATABASE=1`，5 个用例通过）：
  - 运行时判定：pending 拒绝；连接后无 Grant 拒绝；成员 Grant 命中允许；Grant 未列出的工具拒绝；未授予成员与 owner 拒绝；跨组织 ID 视为不存在；个人 MCP 工具放行；删除 Grant 后下一次调用立即拒绝。
  - 能力拒绝：已连接的 OpenAPI 集成即使存在也不可执行，返回 `provider_organization_unsupported`。
  - E4 既有生命周期、分配与越权用例继续通过。
- 全仓 `pnpm checks`（171 项）通过；`turbo run check`（24 个任务）通过。

## 迁移 / 回滚

无迁移。回滚代码后组织工具名不再被识别为组织集成，`mcp__org-<id>__*` 只会因工具不存在而被拒绝，不会回退到个人连接；E1–E4 的数据与 RPC 不受影响。

## 验收

- E5-01：`AdapterContext` 携带组织集成元数据，装配点唯一，元数据不含 Grant、工具清单或凭证。
- E5-02：`ConnectorRegistry` 能读取每个 Provider 的共享能力，未声明即拒绝，MCP 声明支持。
- E5-03：`connection-context.ts` 提供元数据映射，`connectRun()` 只读取本组织且已连接的集成。
- E5-04：组织集成属性全部来自数据库；既有 `resourceFor()` 与 V3 授权继续覆盖 Tool/Bot/Routine/Connection/Computer。
- E5-05：Tool Gate 在 V3 权限、Approval 与 Policy 之前完成 Grant 判定。
- E5-06：拒绝发生在 Effect Claim 与外部副作用之前，既有 Gate 测试保持通过。
- E5-07：MCP 可执行；Composio、Pipedream、OpenAPI、GraphQL、Managed 显式拒绝，不静默降级。
- E5-08：能力契约与运行时映射均有单测，Postgres 用例覆盖允许、拒绝、撤销与跨组织。

## 遗留风险

- Composio、Pipedream、OpenAPI、GraphQL 的组织身份与共享授权尚未落地；在各自 Provider 声明能力并补齐凭证与 Grant 语义前，组织共享保持拒绝。
- `organizationAccess()` 的 Run 内缓存只用于发现；若某 Provider 将来在连接层复用该缓存做执行判定，需要改为逐调用读取，否则撤销不会即时生效。
- 工具名中的集成 ID 由 Server slug 派生，slug 生成规则变化会影响已发出的工具名；E6 展示与 E7 灰度需以同一派生函数为准。
- 控制台尚未展示共享能力与拒绝原因，E6 需要读取 `ConnectorRegistry.organizationSharing()` 与新增拒绝码。
- 跨 Space 的组织 MCP 可见性仍受 E4 的分配范围限制，属于 E6/E7 的治理范围。

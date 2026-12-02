# Enterprise Integrations V10 - Product Requirements Document

## Overview
- **Summary**: 在企业业务系统（Shopify / Amazon SP-API / OMS / WMS / ERP / CRM / 财务 / 工单 / 企业自有 API）之上建立统一、可扩展、安全的 Connector Framework：静态连接器定义、连接实例、稳定的操作名、provider-neutral 执行契约、统一错误模型、幂等与限流、按操作声明向 Agent 暴露能力、连接健康与同步、管理后台。
- **Purpose**: 让 Agent 与 Workflow 能在授权范围内查询和操作真实业务系统，而连接器可以低成本扩展且不会成为绕过 Runtime 与权限体系的后门。
- **Target Users**: 配置企业连接的管理员；需要授权批准写操作的审批人；通过连接器完成业务动作的业务 Agent；查看调用量与错误的运营人员。

## Goals
- 连接器可注册、授权、启用、禁用、健康检查、重新授权。
- 所有连接器调用经由现有 Tool / MCP / Plugin 调用链路，不新增绕过 Runtime 的执行入口。
- 凭证只经现有 Secret Broker / sealed `ciphertext` 使用，不落明文、不进日志。
- Agent 只看到明确声明并授权的操作；连接成功不等于开放全部 API。
- 写操作具备权限、审计与幂等；外部限流与失败不拖垮 Worker。
- 企业之间的连接与数据严格隔离（RLS）。
- 外部 API 错误结构化、可追踪、可诊断，且不把上游完整响应透给模型。

## Non-Goals
- 不新增第二套 Agent Runtime、Tool 权限体系、审批系统、队列、Worker 或凭证管理。
- 不新增与 `Connection` / `CapabilityInstall` / `McpServer` / `OrganizationIntegration*` 重复的连接模型。
- 不把所有厂商的数据模型压成一个过度简化的统一结构。
- 不实现模拟登录、非官方协议或绕过平台风控的接入。
- 不把敏感业务数据无条件复制进 Ella 数据库（默认按需读取）。
- 不在首期实现全部厂商；先 Shopify（只读）与 Amazon SP-API（只读），OMS/WMS/ERP/CRM 走通用 REST/Webhook Adapter。

## Background & Context（V10.0 现状审计结论）

审计对象：`packages/adapter-kit/src`、`packages/adapters/src/integrations`、`packages/adapters/src/providers/integration`、`packages/adapters/src/secrets`、`packages/adapters/src/mcp`、`packages/contracts/src/integrations`、`apps/api/src/routes/connections.ts`、`apps/api/src/routes/organization-integrations.ts`、`apps/api/src/integrations`、`apps/web/src/pages/plugins`、`packages/db/prisma/schema.prisma`。

结论：**V10 文档中约 70% 的框架已存在**。仓库已有 provider-neutral 的 `ConnectorProvider`、`ConnectorRegistry`、连接模型、企业级凭证与授权、OpenAPI/GraphQL/MCP 通用连接器、Secret Broker、MCP OAuth、Tool Gate 与 `ExternalEffect` 幂等。真正的缺口是「连接器定义目录、连接级健康、统一错误模型、连接级限流、**写操作可用性**、同步层、厂商 provider、调用量统计」。

### 已存在（复用，不重建）

| 文档概念 | 仓库现有实现 | 位置 |
|---|---|---|
| Connector Adapter 契约 | `ConnectorProvider`：`describe()` / `discoverTools()` / `resolveCall()` / `execute()` / `endRun()`；`ManagedConnectorProvider` 额外承载 catalog 与 OAuth 生命周期 | [interfaces.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/interfaces.ts#L313-L371) |
| Connector Registry | `ConnectorRegistry`：按 `route.connectorId` 路由、连接归属校验、`allowedTools` 强制、工具名去重 | [connector-registry.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/connector-registry.ts#L21-L154) |
| Connector Operation | `ConnectorTool`（`name`/`description`/`inputSchema`/`manifest`/`readOnly`/`batch`/`route`）+ `ConnectorCall` | [types.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/types.ts#L351-L430) |
| ConnectorConnection（个人/空间） | `Connection`：`spaceId`/`connectorId`/`provider`/`displayName`/`status`/`secretId`/`providerRef`/`allowedTools`/`metadata` | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2148-L2167) |
| ConnectorConnection（企业级） | `OrganizationIntegrationResource` + `OrganizationIntegrationCredential`（`ciphertext`/`expiresAt`/`rotatedAt`/`status`/`version`）+ `OrganizationIntegrationGrant`（`allowedTools`/`deniedTools`/`expiresAt`/`principalType`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2075-L2146) |
| 凭证 Broker | `secrets.ts`：scrypt 派生 key + AES-256-GCM sealed ciphertext；`secret-holder-columns.json` 登记 `checked` / `neverRemote` | [secrets.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/secrets/secrets.ts#L97-L149)、[secret-holder-columns.json](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/secrets/secret-holder-columns.json) |
| OAuth / 刷新 / 撤销 | MCP OAuth 材料与 session（`mcp_oauth_sessions.oauthCiphertext`）；`ConnectionAuthProvider.begin/complete/revoke`；`revokeConnection` 处理不确定的远端删除 | [mcp-oauth.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/mcp/mcp-oauth.ts#L61-L109)、[connection-flows.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/integrations/connection-flows.ts#L611-L749) |
| 通用 REST/GraphQL Adapter | `InstalledConnectorProvider` + OpenAPI import（`importOpenApiDocument`）+ GraphQL + MCP 三种执行路径 | [installed-connectors.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/installed-connectors.ts#L174-L500)、[graphql-connectors.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/graphql-connectors.ts) |
| 认证方式注入 | `AuthSchema`（`none`/`bearer`/`header`/`query`）、`applyCredential`、敏感 header / 传输级 header 拒绝 | [connector-http.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/connector-http.ts#L14-L103) |
| SSRF 防护 | `createSafeRemoteFetch` + `remote-mcp.ts` 的 DNS/重定向校验；`ConnectorRedirectError` | [installed-connectors.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/installed-connectors.ts#L1221-L1228)、[remote-mcp.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/mcp/remote-mcp.ts) |
| 错误脱敏 | `sanitizeConnectorError`（Bearer / `trg_*` / 注入凭证一律 redact）、`redactConnectorPayload` | [connector-safety.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/connector-safety.ts#L24-L50) |
| 工具风险与副作用 | `ToolManifest`（`risk` L0–L4、`effect` 15 种、`destinations`、`secretRequirements`、`sandboxRequirements`） | [tool-manifest.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/tool-manifest.ts#L91-L117) |
| 工具鉴权与审批 | `gateToolCall` → `evaluateToolPolicy` → `authorizeToolCall`；审批绑定 manifest digest / requestHash / destination | [run-tool-gate.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/tools/run-tool-gate.ts#L94-L283)、[tool-policy.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/tools/tool-policy.ts#L77-L125) |
| 幂等 | `ExternalEffect.idempotencyKey @unique` + 审批绑定字段 | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L1831-L1868) |
| 连接健康（MCP/企业级） | `McpServer.healthStatus`/`healthMessage`/`healthToolCount`/`healthCheckedAt`；`organizations.integrations.health` RPC；`mcpServerConnection()` 状态推导 | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2654-L2700)、[mcp.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/integrations/mcp.ts#L269-L326) |
| 连接管理 RPC | `connections.catalog/list/begin/complete/rename/revoke/tools/setAllowedTools`；`organizations.integrations.*`（含 credentials / grants / mcpServers） | [integrations-rpc.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/integrations/integrations-rpc.ts#L189-L259)、[organization-integrations.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/routes/organization-integrations.ts) |
| 管理 UI | `PluginsOverlay`、`connection-tools-dialog`、`use-plugin-connections`；移动端 `(settings)/integrations.tsx` | [PluginsOverlay](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/plugins/PluginsOverlay.tsx)、[connection-tools-dialog.tsx](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/plugins/connection-tools-dialog.tsx) |
| Mock Server / 契约回归 | `ThirdPartyConnectorEmulator`：确定性 HTTP/MCP 边界模拟（pipedream/catalog/mcp/openapi/graphql） | [third-party-connector-emulator.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/third-party-connector-emulator.ts) |
| 租户隔离 | `ROW_SECURITY_MODELS` 已含 `Connection`、`OrganizationIntegration{Resource,Credential,Grant}`、`McpServer`、`McpServerSpace`、`BotMcpServer`、`CapabilityInstallSpace` | [row-security.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/database/row-security.ts) |
| 重试原语 | `retry` / `retryAfterMs` / `parseRetryAfter` / `deadlineSignal`（`@ella/core`） | 各 provider（recall / cursor / infisical / boat）已使用 |

### 缺失（V10 必须实现）

- **G1 无 ConnectorDefinition 目录**：只有 `AdapterDescriptor{id, contractVersion, adapterVersion, capabilities}`；文档要求的 Name / Provider / Version / Supported Capabilities / Auth Type / Input-Output Schema / Risk Level / Required Permissions / Documentation 没有统一的目录 DTO 与管理面数据源。
- **G2 连接级健康检查缺失**：`Connection` 只有 `status`（pending/connected/revoked/error）与 `metadata Json`，没有 `healthStatus` / `healthMessage` / `healthCheckedAt`；`ConnectorProvider` 上没有 `validateConnection(connectionRef): ConnectionHealth`。MCP 与企业级集成有 health，**应用连接没有**。
- **G3 无统一错误模型**：没有 `ConnectorErrorCode`。`executeApiOperation` 把非 2xx 变成 `{ error: true, status, data }` 直接返回给模型，MCP 错误转成自由文本；缺少 `retryable` / `retryAfterMs` / `externalRequestId` 与稳定 `code`。`sanitizeConnectorError` 只做脱敏。
- **G4 无连接级限流 / 并发上限 / 熔断**：限流只存在于个别 provider（recall / cursor / infisical / boat），框架层没有按连接或按 provider 的窗口、退避、并发上限与熔断。
- **G5 写操作默认被硬拒绝（关键）**：`openapiToolManifest` / `graphqlToolManifest` / `integrationToolManifest` 对任何非 GET 或未声明只读的操作返回 `effect: "unknown"` + `risk: "L4"`（[connector-tool-manifest.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/tools/connector-tool-manifest.ts#L6-L71)），而 `evaluateToolPolicy` 对 `effect: "unknown"` 直接 `deny`（[tool-policy.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/tools/tool-policy.ts#L87-L102)）。因此**通用连接器的写操作当前完全无法执行**，V10 §7 的写操作 + 审批没有落点。
- **G6 无厂商 provider**：`packages/adapters/src/providers/integration/` 只有 `composio`；没有 Shopify Admin API 或 Amazon SP-API 的 `ConnectorProvider` 实现。
- **G7 无同步层**：无 cursor 持久化、无增量/全量同步状态、无 Webhook 增量更新、无差异检测、无「来源 + 更新时间」标注；`Connection` / `CapabilityInstall` 均无同步字段。
- **G8 无调用量与成本统计**：按连接/操作/企业的调用次数、失败率、耗时、错误分布无聚合；`UsageRecord` 只记模型用量。
- **G9 无框架级契约测试套件**：没有对所有 `ConnectorProvider` 统一执行的 Adapter Contract Test（discover/execute/error/idempotency/isolation），OAuth refresh/revocation 的框架级用例也散落在各 provider 测试里。

### 复用映射（文档对象 → 采用方案）

| 文档对象 | 采用方案 | 是否新增模型 |
|---|---|---|
| `ConnectorDefinition` | 新增静态 DTO `ConnectorDefinitionV1`，由 `ConnectorProvider.describe()` + 工具清单 + 声明元数据派生（不建注册表） | 否 |
| `ConnectorConnection` | 复用 `Connection`（空间级）与 `OrganizationIntegrationResource`（企业级）；`Connection` additive 补 `healthStatus`/`healthMessage`/`healthCheckedAt` | 否（仅加列） |
| `Connector Operation` | 复用 `ConnectorTool` + `ToolManifest`；新增「操作声明」——provider 在代码中精确声明，导入型连接器在安装配置中声明（strict schema 校验） | 否 |
| `ConnectorAdapter` 契约 | 复用 `ConnectorProvider`；additive 可选 `validateConnection()`（与 V8 `MessagingSurface.verifyConnection` 同义） | 否 |
| 认证方式 | 复用 Secret Broker + MCP OAuth + `OrganizationIntegrationCredential`（已有 `expiresAt`/`rotatedAt`/`status`） | 否 |
| 统一错误模型 | 新增 `ConnectorErrorCode` + `ConnectorFailure`（adapter-kit）；经 `ConnectorEvent` 的 error 变体 additive 携带；`sanitizeConnectorError` 继续脱敏 | 否 |
| 幂等与限流 | 复用 `ExternalEffect.idempotencyKey`、`withLease`、`retry`/`parseRetryAfter`；新增按连接/按 provider 的限流与并发上限 | 否 |
| 通用 REST/Webhook Adapter | 复用 `InstalledConnectorProvider`（OpenAPI import + GraphQL）；新增同步与字段/状态/外部 ID 映射配置 | 否 |
| 数据同步 | 新增 `ConnectorSyncState`（`spaceId`、`connectionId`、`operation`、`cursor`、`lastSyncedAt`、`status`）与同步 Job | **是** |
| Agent Tool 暴露 | 复用 `ToolGate` + `allowedTools` + `OrganizationIntegrationGrant`；新增每操作声明 | 否 |
| 管理后台 | 复用好 `apps/web/src/pages/plugins/*` 与移动端 `integrations.tsx` | 否 |
| 调用量统计 | 新增只读聚合 RPC，数据来自新增的 `ConnectorCallRecord`（或复用 `ExternalEffect` + 结构化日志，二选一按最小复杂度） | **待定** |

## Functional Requirements

- **FR-1 Connector Definition 目录**：新增 provider-neutral `ConnectorDefinitionV1`（`id`、`name`、`provider`、`version`、`supportedCapabilities`、`authType`、`operations[]`（含 `name`、`inputSchema`、`outputSchema`）、`riskLevel`、`requiredPermissions`、`documentationUrl`）。目录只从 provider 描述符与工具清单元数据派生，不新建注册表。
- **FR-2 Adapter 契约扩展**：`ConnectorProvider` additive 增加可选 `validateConnection(connectionRef, context): Promise<ConnectionHealth>`；未实现时返回 `unknown`，**不得返回 `healthy`**（复用 V8 `unknownConnectionHealth`）。
- **FR-3 连接健康检查与持久化**：`Connection` additive 增加 `healthStatus` / `healthMessage` / `healthCheckedAt`；新增 RPC 触发检查并持久化；失败返回 `unhealthy` + 原因码，不作为请求失败抛出。
- **FR-4 操作声明（关键）**：每个可暴露给 Agent 的操作必须有声明：`inputSchema`、`outputSchema`、`riskLevel`、`effect`、`requiredPermissions`、`sideEffects`、`approvalRequired`、`timeoutMs`、`rateLimit`。未声明的操作**不出现在工具清单里**（而不是出现后被拒）。provider-authored 工具在代码中精确声明 `ToolManifest`；导入型连接器在安装配置中声明，并由 strict schema 校验。
- **FR-5 统一错误模型**：新增 `ConnectorErrorCode`（`AUTH_EXPIRED` / `AUTH_REVOKED` / `PERMISSION_DENIED` / `RATE_LIMITED` / `RESOURCE_NOT_FOUND` / `VALIDATION_FAILED` / `CONFLICT` / `UPSTREAM_UNAVAILABLE` / `TIMEOUT` / `UNKNOWN`）与 `ConnectorFailure`（`code`、`retryable`、`retryAfterMs?`、`externalRequestId?`、脱敏后的 `message`）。上游完整响应体不进入模型上下文。
- **FR-6 幂等**：写操作必须有 idempotency key。上游支持幂等时透传；不支持时以 `ExternalEffect.idempotencyKey` 做本地去重，并在错误/日志中明确「无法完全消除重复副作用」的事实。
- **FR-7 限流 / 并发 / 熔断**：按连接或按 provider 限制窗口与并发；使用 `retry` + `parseRetryAfter` 退避；连续失败的连接进入熔断并在冷却后恢复。限流只约束该连接自身，不影响无关工作。
- **FR-8 首批厂商 provider**：Shopify 第一期为只读（商品查询/详情、订单查询、库存查询、客户查询）；Amazon SP-API 第一期为只读（Seller 授权、商品目录、订单查询、库存报告）。只使用官方 API，处理区域、限流与数据访问政策。厂商名只出现在 `packages/adapters/src/providers/integration/<id>/`。
- **FR-9 通用 OMS/WMS/ERP/CRM Adapter**：复用 OpenAPI import 与 GraphQL，支持 Base URL、认证方式、字段映射、分页、Webhook、状态映射、外部 ID 映射与同步策略；不强行压平厂商数据模型。
- **FR-10 数据同步**：支持按需读取、定时增量、Webhook 增量、全量初始化、失败重试、游标持久化、差异检测；同步数据必须带来源与更新时间；敏感数据默认按需读取，不无必要复制。
- **FR-11 Agent 工具暴露策略**：连接器操作经能力注册（真实来源是 provider 声明与安装配置）后才对 Agent 可见；只读与写操作严格区分；连接授权成功不自动开放全部 API；写操作按 `riskLevel` 与现有审批策略决定是否需审批。
- **FR-12 管理后台**：Connector Catalog、新建连接、OAuth 授权、健康检查、Scope 展示、操作能力列表、启用/禁用、重新授权、同步任务、错误记录、调用量与成本、审计日志；凭证不回显明文。
- **FR-13 测试**：Adapter Contract Test（对所有 provider 统一跑）、Mock Server、OAuth 流程、Token refresh、Token revocation、Rate limit、Timeout、Retry、Idempotency、Schema validation、Workspace isolation、Secret leakage、External API contract regression。

## Non-Functional Requirements
- **NFR-1 Reuse**：不新增第二套 Connection / Credential / Approval / Queue / Tool 权限体系；调用链仍为 `Agent → Tool Gate → ConnectorRegistry → ConnectorProvider → Secret Broker → External API`。
- **NFR-2 Isolation**：新增列/表显式含 `spaceId` 或 `organizationId` 并注册 RLS；跨 Space / 跨组织负向 PostgreSQL 测试。
- **NFR-3 Secrets**：Token / Secret / Authorization header 不落日志、不进模型上下文、不回显前端；新增 sealed 列名含 `cipher` 必须登记 `secret-holder-columns.json`。
- **NFR-4 Robustness**：外部限流与失败不拖垮 Worker（按连接限流 + 退避 + 熔断，不做全局闸门）。
- **NFR-5 Determinism**：错误码映射、限流判定、同步游标推进为纯函数或可复现逻辑，可用 fixture 断言。
- **NFR-6 Compatibility**：迁移 additive 且 previous-release-safe；删列首行 `-- deferred`；不新增命中 `no-hand-rolled-leases` 的 `lease`/`claim`/`attempt`/`fence` 列。
- **NFR-7 Vendor Neutrality**：厂商名只出现在 `providers/integration/<id>/`；共享契约、设置、DB 列、路由、UI、文案不出现厂商名（`no-vendor-names-outside-adapters`）。
- **NFR-8 No Polling**：客户端不轮询；写入提交后经现有 realtime fanout 发无内容窄信号。

## Constraints
- **Technical**：`pnpm checks` 必须通过（`import-boundaries`、`no-vendor-names-outside-adapters`、`no-hand-rolled-leases`、`folder-size`、`max-file-lines`、`no-rpc-error-in-catch`）；格式化用 Biome；JSON 列一律 `readJsonColumn`。
- **Dependencies**：写操作审批依赖 V9 的多级审批能力（若 V9 未落地则回退到现有单审批人 + `riskLevel` 判定）；业务侧消费连接器依赖 V9 的业务能力目录。
- **Working Tree**：不触碰未提交的 V7/V9 改动与无关 BEUI/UI 改动；不暂存无关文件；不提交。
- **Docs**：不编辑 `CHANGELOG.md`；不在 feature PR 里运行 `intl:extract`。

## Assumptions
- `ConnectorProvider` 已是正确的抽象边界，V10 只扩展不替换。
- 现有 OpenAPI import 生成的保守 manifest（`unknown`/`L4`）是**安全默认**，V10 通过「显式声明」把可暴露的写操作放出来，而不是放宽默认。
- Shopify 与 SP-API 的首期能力可用 `ThirdPartyConnectorEmulator` 在离线环境做契约与错误回归。
- 调用量统计优先复用 `ExternalEffect` 与结构化日志；只有在无法回答「按连接/按操作的调用量与失败率」时才新增最小记录表。

## Open Questions
- **OQ-1（影响 FR-8）**：Shopify 首期是否只做只读？默认是；写操作（商品更新、库存调整、订单标签、售后）放到第二阶段并与 V9 审批联合验收。
- **OQ-2（影响 FR-8）**：Amazon SP-API 首期是否包含 Seller 授权全流程（LWA + 区域端点 + 应用审核），还是先用已授权凭证接入只读接口？默认后者，授权流程单列。
- **OQ-3（影响 FR-7）**：限流与熔断的粒度默认按「连接」；是否需要同时支持按「provider + 企业」聚合的二级上限？
- **OQ-4（影响 FR-12）**：调用量与成本统计是否允许新增最小 `ConnectorCallRecord` 表，还是只从 `ExternalEffect` + 日志推导（后者无法给出被拒绝调用的统计）？

## Acceptance Criteria
- **AC-1 注册与生命周期**：连接器可以注册、授权、启用、禁用、健康检查、重新授权，状态可查询。
- **AC-2 凭证**：凭证只经现有 Secret Broker 使用；日志、模型上下文、前端响应与测试快照中无明文。
- **AC-3 最小暴露**：Agent 只能看到已声明并授权的操作；未声明操作不出现在工具清单；跨 Space/跨组织不可见。
- **AC-4 写操作**：写操作具备权限检查、审计与幂等策略；无幂等能力的上游显式说明残余风险。
- **AC-5 稳定性**：外部限流与失败按连接退避与熔断，不拖垮 Worker；错误结构化可诊断。
- **AC-6 隔离**：企业之间连接与数据严格隔离（RLS 负向测试）。
- **AC-7 无第二套体系**：不新增 Runtime、Tool 权限、审批、队列或凭证系统（以 `pnpm checks` 与代码审查为证）。

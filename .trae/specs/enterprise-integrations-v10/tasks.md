# Enterprise Integrations V10 - Implementation Plan

> 状态说明：V10.0 审计已完成（见 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/enterprise-integrations-v10/spec.md) 的 Background & Context）。审计结论：现有 `ConnectorProvider` / `ConnectorRegistry` / `Connection` / `OrganizationIntegration*` / Secret Broker / MCP OAuth / OpenAPI+GraphQL 通用连接器 / Tool Gate / `ExternalEffect` 已覆盖文档约 70%，V10 只补 9 个真实缺口（G1–G9），不重建连接器抽象。
> 未提交的 V7/V9 改动与无关 BEUI/UI 改动保持不动，不混入本次工作。

## Task 0: V10.0 Connection / Tool / MCP / Plugin 审计
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - 审计 `packages/adapter-kit/src/{interfaces,types,tool-manifest,connector-errors}.ts`、`packages/adapters/src/integrations/*`、`packages/adapters/src/providers/integration/*`、`packages/adapters/src/secrets/*`、`packages/adapters/src/mcp/*`、`packages/contracts/src/integrations/*`、`apps/api/src/routes/{connections,organization-integrations}.ts`、`apps/web/src/pages/plugins/*`、`packages/db/prisma/schema.prisma`、`packages/db/src/database/row-security.ts`。
  - 已存在能力（附文件与行号）与缺失缺口 G1–G9 已写入 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/enterprise-integrations-v10/spec.md)。
  - 关键结论：`ConnectorProvider` 已是 provider-neutral 契约；`Connection` / `OrganizationIntegration{Resource,Credential,Grant}` 承载个人与企业连接；Secret Broker 为 AES-256-GCM sealed；MCP 有 health，**应用连接没有**；通用 OpenAPI/GraphQL 连接器的 write 操作因 `effect: "unknown"` 被 `evaluateToolPolicy` 硬拒（G5）；`providers/integration/` 只有 composio（G6）。
- **Acceptance Criteria Addressed**: AC-7（现状确认部分）

## Task 1: V10.1 ConnectorDefinition 与 Adapter 契约扩展
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 新增 `packages/adapter-kit/src/connector-definition.ts`：`ConnectorDefinitionV1Schema`（strict）——`id`、`name`、`provider`、`version`、`supportedCapabilities[]`、`authType`（`none`/`bearer`/`header`/`query`/`oauth2`/`hmac`/`private_app`/`service_account`）、`operations[]`（`name`、`inputSchema`、`outputSchema`）、`riskLevel`、`requiredPermissions[]`、`documentationUrl`。
  - `ConnectorProvider` additive 增加可选 `validateConnection?(connectionRef, context): Promise<ConnectionHealth>`；未实现时调用方返回 `unknownConnectionHealth()`，**不得返回 `healthy`**。
  - 新增 `connectorDefinitionFor(provider, tools)` 纯函数：由 `describe()` + 工具清单派生目录项；不新增注册表。
- **Acceptance Criteria Addressed**: AC-1, AC-3
- **Test Requirements**:
  - `rule` TR-1.1: 目录派生对现有 provider 成立（composio / installed connectors），不产生网络调用。
  - `rule` TR-1.2: 未实现 `validateConnection` 的 provider 返回 `unknown`，断言不等于 `healthy`。
  - `rule` TR-1.3: strict schema 拒绝未知字段与非法 `authType`。
- **Notes**: TDD：先写失败测试观察 RED。

## Task 2: V10.2 连接健康检查与持久化（G2）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - `Connection` additive 增加 `healthStatus String @default("unknown")`、`healthMessage String?`、`healthCheckedAt DateTime?`，与 `McpServer` 的健康字段语义对齐。
  - 新增 RPC `connections.health`（触发检查并持久化）与 `connections.health.list`（批量读取）；检查失败返回 `unhealthy` + 原因码，不作为请求错误抛出。
  - 迁移 additive；`Connection` 已在 `ROW_SECURITY_MODELS`，无需新增 RLS 但需补负向测试。
- **Acceptance Criteria Addressed**: AC-1, AC-6
- **Test Requirements**:
  - `rule` TR-2.1: 健康检查结果持久化；失败不抛出到调用方。
  - `rule` TR-2.2: 跨 Space 触发/读取健康检查被拒（PostgreSQL 负向）。
  - `rule` TR-2.3: 响应不含 `secretId` 之外的任何凭证；`secretId` 不解析为明文。
  - `rule` TR-2.4: 迁移在全新库 `migrate deploy` 成功，旧版本代码忽略新列。
- **Notes**: 不新增健康探测常驻任务；检查由显式请求或既有启动路径触发。

## Task 3: V10.1/V10.4 操作声明与精确 ToolManifest（G5，关键）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 新增操作声明模型（不新建注册表）：provider-authored 工具在代码中直接产精确 `ToolManifest`；导入型连接器在安装配置中增加可选 `operations` 声明（`effect`、`risk`、`approvalRequired`、`timeoutMs`、`rateLimit`、`idempotency`），由 strict schema 校验。
  - 新增 `declaredToolManifest()`：把声明转成 `ToolManifest`；**未声明的操作不出现在工具清单**（`discoverTools` 过滤），而不是出现后被 `deny`。
  - 保持现有保守默认：`openapiToolManifest` / `graphqlToolManifest` / `integrationToolManifest` 对未声明方法继续返回 `unknown`/`L4`，且不再被暴露。
  - 写操作声明必须显式给出 `effect`（如 `external_write` / `state_change`），并因此进入现有 Tool Gate 的审批判定。
- **Acceptance Criteria Addressed**: AC-3, AC-4
- **Test Requirements**:
  - `rule` TR-3.1: 未声明的写操作不出现在 `discoverTools` 结果中（负向）。
  - `rule` TR-3.2: 已声明的写操作为 `external_write`/`state_change` 时经 `evaluateToolPolicy` 得到 `ask` 或 `allow`，不再是 `deny`。
  - `rule` TR-3.3: 声明为只读但实为 POST 的操作被 strict 校验拒绝（防止误声明）。
  - `rule` TR-3.4: 声明文件不含凭证形态键名（`apiKey`/`token`/`password`）。
- **Notes**: 这是 V10 §7/§10 的落点；不放宽默认，只放开显式声明。

## Task 4: V10.1 统一错误模型（G3）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 新增 `packages/adapter-kit/src/connector-failure.ts`：`ConnectorErrorCode`（`AUTH_EXPIRED`/`AUTH_REVOKED`/`PERMISSION_DENIED`/`RATE_LIMITED`/`RESOURCE_NOT_FOUND`/`VALIDATION_FAILED`/`CONFLICT`/`UPSTREAM_UNAVAILABLE`/`TIMEOUT`/`UNKNOWN`）+ `ConnectorFailure`（`code`、`retryable`、`retryAfterMs?`、`externalRequestId?`、`message`）。
  - `ConnectorEvent` 的 error 变体 additive 增加 `failure?: ConnectorFailure`；现有 `message` 字段保留兼容。
  - 新增 `connectorFailureFromStatus(status, headers, body)` 与 `connectorFailureFromError(error)` 纯函数：把 HTTP 状态与常见错误映射为 code，抽取 `Retry-After` 与外部 request id，正文只保留脱敏后的短消息。
  - `installed-connectors` 的 `{ error: true, status, data }` 改为返回 `ConnectorFailure`，不再把上游完整 body 交给模型。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-4.1: 401/403/404/409/429/5xx/超时分别映射到预期 code，用独立手写 fixture 断言。
  - `rule` TR-4.2: `Retry-After`（delta-seconds 与 HTTP date）都解析为 `retryAfterMs`。
  - `rule` TR-4.3: 上游 body 含凭证时输出中不出现明文（负向）。
  - `rule` TR-4.4: 未知错误映射为 `UNKNOWN` 且 `retryable: false`，不伪装可重试。
- **Notes**: 不把外部完整错误响应塞给模型。

## Task 5: V10.2 连接级限流、并发与熔断（G4）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 4
- **Description**:
  - 新增按「连接」维度的限流窗口与并发上限（内存 + 数据库最小状态），只约束该连接自身；不引入全局闸门。
  - 复用 `retry` / `parseRetryAfter` / `deadlineSignal`；`RATE_LIMITED` 按建议时间退避。
  - 连续失败进入熔断，冷却后放行一次探测；熔断状态纳入健康检查结果。
- **Acceptance Criteria Addressed**: AC-5, NFR-4
- **Test Requirements**:
  - `rule` TR-5.1: 超过窗口的调用被拒为 `RATE_LIMITED` 并带 `retryAfterMs`；其它连接不受影响。
  - `rule` TR-5.2: 熔断期间不发上游请求；冷却后探测一次。
  - `rule` TR-5.3: 并发上限不阻塞无关连接（负向）。
- **Notes**: OQ-3 决定是否需要 provider+企业二级上限。

## Task 6: V10.7 写操作、幂等与审批串联（G5 后半）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 3, Task 4
- **Description**:
  - 连接器写操作经现有 `gateToolCall`：`authorizeToolCall` → 审批判定 → `ExternalEffect`（`idempotencyKey`）。
  - 上游支持幂等键时透传；不支持时以 `ExternalEffect.idempotencyKey` 本地去重，并在结果中标注「上游不支持幂等，重复副作用无法完全消除」。
  - 审批绑定沿用 manifest digest + requestHash + destination；若 V9 多级审批已落地，则按 `riskLevel` 选择 SINGLE/DUAL，否则用现有单审批人 + `ActionApprovalRule`。
- **Acceptance Criteria Addressed**: AC-4
- **Test Requirements**:
  - `rule` TR-6.1: 同一 `idempotencyKey` 重试只产生一次外部副作用。
  - `rule` TR-6.2: 越权写操作被拒且不产生 `ExternalEffect`。
  - `rule` TR-6.3: 需审批的写操作在审批前不发起上游请求（负向）。
  - `rule` TR-6.4: 上游不支持幂等时结果显式标注残余风险。
- **Notes**: 不新增第二套审批或幂等机制。

## Task 7: V10.4 Shopify 首批只读能力（G6）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 1, Task 3, Task 4
- **Description**:
  - 新增 `packages/adapters/src/providers/integration/shopify/`：实现 `ConnectorProvider`（+ `validateConnection`），只读操作：`products.list`、`products.get`、`orders.list`、`inventory.get`、`customers.get`。
  - 精确声明每个操作的 `ToolManifest`（`external_read`、只读 destination、`secretRequirements`）。
  - 凭证经 Secret Broker；限流按 Shopify 官方额度退避；错误映射为 `ConnectorFailure`。
  - 厂商名只出现在该目录内。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-3
- **Test Requirements**:
  - `rule` TR-7.1: 契约测试用 `ThirdPartyConnectorEmulator` 覆盖成功与 401/404/429。
  - `rule` TR-7.2: 只读操作全部可被发现并执行；写操作不在清单中（负向）。
  - `rule` TR-7.3: 任何响应与日志不含 access token（负向）。
- **Notes**: OQ-1 决定写操作是否进入本期。

## Task 8: V10.5 Amazon SP-API 首批只读能力（G6）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 7
- **Description**:
  - 新增 `packages/adapters/src/providers/integration/<sp-api>/`：只读操作 `catalog.search`、`orders.list`、`inventory.report`；处理区域端点与 LWA token 刷新（复用 Secret Broker 的 `expiresAt`/`rotatedAt` 字段与刷新原语）。
  - Seller 授权流程若纳入首期，复用 `ConnectionAuthProvider.begin/complete/revoke`。
- **Acceptance Criteria Addressed**: AC-1, AC-2
- **Test Requirements**:
  - `rule` TR-8.1: token 过期触发刷新且不重复刷新（并发下只刷一次）。
  - `rule` TR-8.2: 刷新失败映射为 `AUTH_EXPIRED`，不重试无限次。
  - `rule` TR-8.3: 契约测试覆盖 429 与区域错误。
- **Notes**: OQ-2 决定授权流程是否首期。

## Task 9: V10.6 通用 OMS/WMS/ERP/CRM Adapter（G7 前半）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 3
- **Description**:
  - 复用 `InstalledConnectorProvider` 的 OpenAPI import 与 GraphQL 路径，补：字段映射、分页策略、状态映射、外部 ID 映射、Webhook 接收配置。
  - 映射配置为 strict schema，存储于安装配置；不新增平行连接器实现。
- **Acceptance Criteria Addressed**: AC-3
- **Test Requirements**:
  - `rule` TR-9.1: 字段映射与状态映射由 fixture 断言（不反向用实现生成期望值）。
  - `rule` TR-9.2: 分页游标在中断后可从持久游标继续。
  - `rule` TR-9.3: Webhook 载荷经校验后才进入同步，非法载荷被拒。
- **Notes**: 不把厂商数据模型强行压平。

## Task 10: V10.8 同步与游标持久化（G7 后半）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 9
- **Description**:
  - 新增 `ConnectorSyncState`（`id`、`spaceId`、`connectionId`、`operation`、`cursor`、`lastSyncedAt`、`status`、`errorCode`；`@@unique([connectionId, operation])`），注册 RLS。
  - 同步 Job 复用现有 BackgroundJob 机制；游标推进幂等；失败按 `retry`/`retryAfterMs` 退避。
  - 同步写入的数据标注来源与更新时间；敏感数据默认不复制。
- **Acceptance Criteria Addressed**: AC-6, NFR-4
- **Test Requirements**:
  - `rule` TR-10.1: 重复执行同一游标不重复写入（幂等）。
  - `rule` TR-10.2: 跨 Space 的同步状态不可读写（RLS 负向）。
  - `rule` TR-10.3: 同步记录带 `source` 与 `updatedAt`，缺失时校验失败。
- **Notes**: 不新增第二套队列；删除列/表用 `-- deferred`。

## Task 11: V10.8 调用量与错误统计（G8）
- **Status**: `pending`
- **Priority**: low
- **Depends On**: Task 6, Task 10
- **Description**:
  - 新增只读 RPC `connections.metrics`：按连接/操作聚合调用次数、失败率、错误码分布、耗时、审批等待时间。
  - 数据来源优先 `ExternalEffect` + 结构化日志；若无法覆盖被拒绝调用，则按 OQ-4 新增最小 `ConnectorCallRecord`（含 `spaceId`、`connectionId`、`operation`、`outcome`、`errorCode`、`durationMs`）。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-11.1: 指标可由独立构造的 fixture 手算核对。
  - `rule` TR-11.2: 跨 Space 不可见（RLS 负向）。
  - `rule` TR-11.3: 响应不含请求/响应正文与凭证。
- **Notes**: OQ-4 决定是否新增记录表。

## Task 12: V10.9 管理后台
- **Status**: `pending`
- **Priority**: low
- **Depends On**: Task 2, Task 3, Task 10, Task 11
- **Description**:
  - 扩展 `apps/web/src/pages/plugins/*`（`PluginsOverlay` / `connection-tools-dialog`）：Connector Catalog、健康检查、Scope 展示、操作能力列表（只读/写分组）、启用/禁用、重新授权、同步任务、错误记录、调用量。
  - 移动端扩展 `(settings)/integrations.tsx`。
  - 凭证只经受控操作界面管理，不回显明文；无裸 ID 上屏；复用 `SectionHeading` / `FieldGroup` / `OptionSelect`。
- **Acceptance Criteria Addressed**: 全部 UI 相关
- **Test Requirements**:
  - `rule` TR-12.1: 新增屏幕有 web 测试覆盖打开路径。
  - `rule` TR-12.2: 截图经 `ux-declutter` 复核。
  - `rule` TR-12.3: 页面渲染不含凭证字段（负向）。
- **Notes**: 每个 UI 改动需 CI E2E 截图。

## Task 13: V10.9 契约测试与安全测试（G9）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1, 4, 5, 6
- **Description**:
  - 新增统一 Adapter Contract Test 套件：对每个 `ConnectorProvider` 跑 discover / execute / error mapping / idempotency / isolation。
  - 覆盖 OAuth 流程、Token refresh、Token revocation、Rate limit、Timeout、Retry、Idempotency、Schema validation、Workspace isolation、Secret leakage、External API contract regression。
  - Mock Server 复用 `ThirdPartyConnectorEmulator`。
- **Acceptance Criteria Addressed**: AC-1 ~ AC-7
- **Test Requirements**:
  - `rule` TR-13.1: 新增 provider 未通过契约套件时测试失败（套件本身是门禁）。
  - `rule` TR-13.2: Secret leakage 用例扫描序列化后的日志、错误、工具结果与快照。
  - `rule` TR-13.3: 跨 Space / 跨组织负向用例全部被拒。
  - `rule` TR-13.4: `pnpm checks` 全绿（含 `no-vendor-names-outside-adapters`、`import-boundaries`、`no-hand-rolled-leases`）。
- **Notes**: e2e 交 CI；不跑桌面 e2e。

## 依赖与阻塞汇总
- **OQ-1** 影响 Task 7（Shopify 写操作是否本期）。
- **OQ-2** 影响 Task 8（SP-API 授权流程是否本期）。
- **OQ-3** 影响 Task 5（限流粒度）。
- **OQ-4** 影响 Task 11（是否新增 `ConnectorCallRecord`）。
- 主线：Task 1 → 3 → 4 → 6（框架可用）；Task 2/5 可与主线并行；Task 7/8 依赖 Task 3+4；Task 9/10/11/12 依次推进；Task 13 收尾。

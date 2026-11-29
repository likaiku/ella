# ADR：组织集成资源、企业凭证与 Grant 的所有权模型

- 状态：Accepted（V4 E0 定稿）；E1–E5 已按本 ADR 实施，符合性见第 13 节
- 日期：2026-11-29（初版 `9e753a0`）；2026-11-29 按 `ba99dd5b` 复核
- 基线：`ba99dd5b03a32d47bf74bc664263cdda6c5e9868`
- 初版基线：`9e753a085ea60779555b5d57fdccf6d332d67dd3`
- 关联：[03-integration-hub-current-code-audit.md](03-integration-hub-current-code-audit.md)
- 实施记录：[05](05-organization-integration-resource.md)、[06](06-organization-integration-credential.md)、[07](07-organization-integration-grant.md)、[08](08-mcp-enterprise-sharing.md)、[09](09-connector-runtime.md)
- 适用范围：E1–E7；不实现 V5–V10 业务工作流

## 1. 背景

当前 `Connection`、`McpServer`、`CapabilityInstall` 都要求 `spaceId + userId`，`Secret` 要求 `userId`。这些模型正确表达“某个用户在自己的 Space 中连接并拥有账号”。`allSpaces` 只表示该用户可以在自己的多个 Space 使用，不能表达组织资产。

直接把 `Connection.userId` 改成可空、增加 `organizationId`，或把 `Secret.spaceId = null` 解释为组织共享，会破坏个人凭证的隔离语义，并迫使所有业务路径处理“所有者到底是人还是组织”的 fallback。企业凭证若依赖创建者账号，员工离职或账号删除时也会失去访问能力。

V3 Authorization、Tool Gate、Connector Registry 与 MCP Runtime 已经存在。V4 的所有权模型必须复用这些能力，只增加组织资源、凭证绑定和 Grant 层。

## 2. 决策

### 2.1 新增统一的 Organization Integration Resource

新增 `OrganizationIntegrationResource`，由 Organization 拥有，统一表达：

- Managed Connector。
- Remote/Local MCP Server。
- OpenAPI。
- GraphQL。

不在 MCP、OpenAPI、GraphQL、Managed Connector 四条路径分别建立平行的企业所有权模型。资源保存稳定的 catalog/provider identity、配置 revision、状态、创建/更新审计字段和安全配置；不保存明文 secret。

资源 ID 是组织内稳定的业务标识。删除创建者成员关系不得级联删除资源。

### 2.2 企业凭证独立于个人 Secret

新增 Organization Credential Binding，关联：

```text
OrganizationIntegrationResource
  → CredentialBinding
    → Secret Store reference / provider connected-account identity
    → credentialVersion + digest
```

要求：

- 不复用个人 `Secret.userId` 作为组织所有者。
- 不把个人 OAuth Token 复制、导出或自动转换为企业凭证。
- 不在模型上下文、Run Snapshot、Worker Payload、日志或 API 响应中传递 secret 值。
- 企业凭证创建、轮换、撤销均由服务端授权并审计。
- Composio 使用 workspace-owned 专用 user identity；实际执行使用明确的 connected-account ID。
- Pipedream 在取得可验证的共享账号能力前，仅允许个人模式，不开放企业共享。

### 2.3 Integration Grant 叠加在 V3 Authorization 上

新增 Grant，主体类型为：

- Role。
- Department。
- Member。
- Agent。
- Space。
- Service Identity。

Grant 只回答“该主体是否可以使用这个组织集成资源以及哪些工具”。它不替代 V3 的 `connection:use`、`tool:use` / `tool:execute`、Approval 或 Effect Claim。

最终允许条件：

```text
当前 Workspace 是组织
AND Membership 有效
AND V3 connection:use 允许
AND 资源属于当前组织且状态为 connected
AND Integration Grant 匹配主体
AND 工具策略允许
AND V3 Tool Authorization 允许
AND 必要的 Approval 已满足
```

任何 Deny 优先于 Allow。未知主体、未知资源、缺失绑定、跨组织 ID 和授权数据库错误均拒绝。

### 2.4 个人资源保持原样

- `Connection(spaceId,userId)` 保持个人语义。
- `McpServer(spaceId,userId,allSpaces)` 保持个人语义。
- `CapabilityInstall(spaceId,userId,allSpaces)` 保持个人语义。
- `Secret.userId` 继续必填。
- 个人资源不得因为 Organization ID 存在而自动升级为企业资源。
- 个人与企业 credential binding 不得混用。

### 2.5 复用现有执行链路

不创建第二套 MCP Runtime、Connector Registry、Authorization Service、Secret Vault 或 Tool Gate。

企业资源通过 provider-neutral capability 和现有 Registry/Runtime 执行。Grant 检查放在：

1. Provider Discovery 前。
2. Tool Gate Authorization 中，审批与 Effect Claim 前。
3. `beforeClaim` 的事务内重校验。
4. Provider dispatch 前的防御性检查。
5. Routine Watch 与 Installed Connector 的独立执行路径。

## 3. 备选方案

| 方案 | 结论 | 原因 |
|---|---|---|
| 让 `Connection.userId` 可空并增加 `organizationId` | 拒绝 | 改变个人模型不变量；产生 owner fallback；旧代码容易把组织连接当个人连接 |
| 复用 `allSpaces` / `allBots` | 拒绝 | 语义是个人跨 Space，不是组织共享；无法表达 Role/Department/Grant |
| 把 null-Space `Secret` 当组织凭证 | 拒绝 | 仍由创建者 `userId` 拥有；违反个人/企业凭证隔离 |
| MCP/OpenAPI/GraphQL 各自新增企业模型 | 拒绝 | 重复所有权、授权、审计和迁移逻辑 |
| 新增统一组织资源 + Credential Binding + Grant | **接受** | 保持个人兼容，复用 V3/Runtime，明确组织所有权 |
| 把 Composio SHARED 作为默认企业模型 | 拒绝 | 官方标记 experimental；ACL 不能替代 Ella Grant；需要版本锁定和额外验证 |
| 假定 Pipedream 支持组织共享账号 | 拒绝 | 官方文档未证明；默认保持个人授权 |

## 4. Schema / Migration

E1 只新增 additive schema，不修改现有个人表的所有权字段。

建议模型边界（最终字段在 E1 的测试与迁移中确定）：

```text
OrganizationIntegrationResource
  id
  organizationId
  kind                    managed | mcp | openapi | graphql
  catalogKey / providerIdentity
  name
  status                  pending | connected | disabled | error
  configRevision
  safetyConfig
  createdBy / updatedBy   审计主体，不是所有者
  createdAt / updatedAt

OrganizationCredentialBinding
  id
  organizationId
  integrationResourceId
  kind                    secret_ref | oauth | provider_connected_account | service_identity
  secretRef / providerAccountRef
  credentialVersion
  credentialDigest
  status
  createdAt / updatedAt

IntegrationGrant
  id
  organizationId
  integrationResourceId
  subjectType             role | department | member | agent | space | service_identity
  subjectId
  effect                  allow | deny
  toolPolicy
  createdAt / createdBy / revokedAt
```

约束：

- 所有企业表包含 `organizationId`，并建立同组织复合外键。
- Grant 的 subject 必须属于同一组织；通过各主体表的外键或应用事务中的同组织校验保证。
- `(organizationId, integrationResourceId, subjectType, subjectId)` 索引。
- Credential Binding 对资源/version 建索引。
- 所有新表启用 PostgreSQL RLS，并注册到 `ROW_SECURITY_MODELS`。
- 个人表不做批量数据转换。
- E1 迁移可回滚：只删除新增表；不得删除或改动个人连接。

### 现有 RLS 缺口

`CapabilityInstall` 当前没有 RLS 注册和迁移。V4 不能把新表建立在“所有表都已隔离”的假设上。E1 应单独记录并在企业安装路径使用前修复；修复需添加 `ENABLE ROW LEVEL SECURITY`、tenant policy 和跨组织测试，不能只在应用层过滤。

## 5. API / RPC

新增组织级路由，全部要求 V3 管理权限与组织上下文：

- Integration Resource：list/create/update/disable/delete。
- Credential Binding：create/rotate/revoke；只返回元数据。
- Grant：list/create/revoke。
- 使用情况与健康：分页、过滤、只返回非敏感元数据。

约束：

- 所有读取按当前组织过滤。
- 管理操作记录 Audit Event。
-  secret value 永不出现在响应。
- 普通成员只能查看自己被授权且可发现的集成。
- 写操作使用现有 `ClientError` / RPC 错误转换，不在 catch 中构造 RPC 错误。
- 不在业务 Handler 使用 `runAsSystem` 绕过授权。

## 6. Runtime / Adapter

### AdapterContext

在现有 `connectedConnections` 元数据上增加组织资源身份、credential binding/version、principal 类型和授权上下文。传入 Provider 前完成 Grant 过滤。

不把 secret 值加入 context。Provider capability 必须声明其支持的 ownership/sharing 模式；共享业务代码不得按 provider id 分支。

### MCP Session

缓存键包含组织、资源、server/endpoint、transport/config revision、credential binding/version/digest、principal/service identity、Grant policy version。

以下事件必须失效：

- Credential rotate/revoke。
- Resource disable/delete。
- Config revision 改变。
- Grant/policy 改变。
- Membership/Service Identity 撤销。
- OAuth generation 改变。

### Provider

- Composio：优先 workspace-owned identity；执行时 pin connected account。SHARED 仅作为显式、版本锁定、带离线 conformance 的可选路径。
- Pipedream：企业共享标为未证实；在验证前不启用组织共享执行。
- MCP/OpenAPI/GraphQL：复用现有安全校验、SSRF/private endpoint 策略、工具 manifest 和 Runtime。

### Discovery 与执行顺序

```text
resolve organization + principal
  → validate V3 authorization
  → resolve resource + credential binding
  → evaluate Grant
  → construct filtered AdapterContext
  → provider discovery
  → tool manifest + V3 Tool Authorization + Grant
  → approval
  → effect intended
  → transactional claim + revalidation
  → provider execute
  → audit
```

Routine Watch 虽然只允许声明为只读的工具，仍访问外部服务，必须执行 Grant 检查。Worker 恢复必须重新走完整解析，不能信任旧 payload 中的权限结论。

## 7. Web / Mobile / Desktop

三端共享同一套组织集成契约：

- 管理端：资源、凭证元数据、Grant、健康、审计。
- 使用端：只显示当前主体可发现和可执行的集成。
- Desktop 不保存企业凭证副本；Electron 仅承载 Web/API 流程。
- Mobile 使用原生列表、表单、菜单和权限提示。
- 前端隐藏不是安全边界；所有入口必须由服务端再次授权。
- UI copy 保持最小，敏感操作明确说明作用于哪个组织资源。

## 8. 授权与安全边界

- V3 Authorization 与 Integration Grant 是交集，不是替代关系。
- Deny 优先。
- 授权查询故障 fail closed。
- 审批后、Claim 前权限变化必须重新校验。
- 伪造 tool call 即使不在可见工具列表中，也必须被服务端拒绝。
- MCP 描述、工具名和外部内容是不可信数据，不得改变权限。
- 不允许 Agent 绕过 Tool Gate 直接调用 Connector。
- Secret 不得进入 Prompt、Model Message、Run Snapshot、Worker Job Payload、日志、审计或 API。
- Audit 不记录 Authorization Header、token、完整敏感 body。
- 删除资源前检查 Grant、Binding、Session 与正在使用的 Run；保留审计，不把业务外键级联到审计历史。

## 9. 测试

### E1

- 组织资源 CRUD 与同组织约束。
- 跨组织读写拒绝。
- RLS 直接数据库访问测试。
- 个人连接保持原行为。
- 组织创建者被移除后资源仍存在。

### E2

- 凭证元数据 API 不含 secret。
- 个人 Secret 不能绑定到企业资源。
- rotate 增加 version/digest 并使 session 失效。
- Worker payload 不含 secret。
- 审计不含敏感值。

### E3

- Role/Department/Member/Agent/Space/Service Identity 矩阵。
- Allow/Deny 冲突。
- Grant 撤销。
- 无权 Discovery 不调用 provider。
- 无权执行在审批和 Effect Claim 前拒绝。
- Claim 事务内重校验。
- 授权数据库故障拒绝。

### E4/E5

- MCP session 隔离与失效。
- Composio workspace identity/account pinning。
- Pipedream 个人隔离不回归。
- Installed Connector 与 Routine Watch。
- Worker 恢复重新授权。
- 跨组织、跨 Space、跨成员 E2E。

## 10. 迁移 / 回滚

### 迁移策略

1. 添加企业表、索引、RLS 和 RLS 注册；不改个人表。
2. 添加 provider-neutral capability 与契约。
3. 管理员显式创建企业资源，并使用企业/服务账号重新完成授权。
4. 显式创建 Grant；不根据个人 `allSpaces` 自动生成企业 Grant。
5. 先开放管理 API 和只读 Discovery，再灰度开放执行。
6. 验证审计、健康、撤销和 Worker 恢复后扩大灰度。
7. 观察个人连接与企业连接隔离，再全面开放。

### 禁止的迁移

- 不把 `Connection.userId` 批量清空。
- 不把个人 `Secret` 的所有者改成组织。
- 不复制员工 OAuth Token 为共享凭证。
- 不把 `allSpaces` 自动转成组织 Grant。
- 不通过 `runAsSystem` 回填授权结论。

### 回滚

- 先关闭企业执行入口和灰度开关。
- 保留个人连接完全不变。
- 新增表可保留以便审计和再次发布；如需删除，仅在确认没有企业资源使用后执行单独的回滚迁移。
- 不删除审计记录。
- 回滚后已创建的企业 OAuth/Provider 资源需按 Provider 生命周期显式撤销，不能假设删除本地行即可撤销远端授权。

## 11. 验收与遗留风险

### 验收标准

- [x] 企业资源归组织所有，不依赖创建者成员身份。（资源与 Grant 成立；MCP Server 行仍挂创建者空间，见遗留风险）
- [x] 个人与企业凭证完全隔离。
- [ ] Discovery、Execution、Claim、Routine、Worker 全部执行 Grant。（Discovery 与 Execution 已具备；事务内 Claim 复核未提交；Routine Watch 无独立 Gate）
- [x] Deny 优先，授权故障拒绝。
- [x] 所有新表具备 RLS、索引、复合约束和回滚。
- [x] Secret 不出现在模型、快照、payload、日志、审计和 API。
- [ ] Provider capability 与真实支持一致。（当前只有 kind 级门禁）
- [ ] 三端管理/使用路径可用。（Web / Mobile / Desktop UI 均未实现）
- [ ] E2E 覆盖跨组织、撤销、轮换、离职和恢复。（仅有 Postgres 级隔离测试）

### 遗留风险

- Composio / Pipedream 仍只有个人连接路径。共享能力既没有 Provider 描述符声明，也没有真实验证；当前只能靠 `kind` 门禁拒绝，属已知边界而非已完成能力。
- `CapabilityInstall` 现有 RLS 缺口仍未修复。
- 工作区 Secret Broker（`packages/adapters/src/secrets/broker/`、`apps/api/src/secrets/`、迁移 `20270101120000`）尚未提交，E2 之后的凭证使用不能把它当作 HEAD 已有能力。
- 组织删除当前会拒绝存在其他非 guest 成员的组织；E6 的“删除有内容的组织”需要单独的保留/删除策略，不能通过级联删除绕过审计和凭证撤销。
- 旧 Run 的授权快照不包含企业 Grant；恢复时必须读取当前 Grant，不能从旧快照推断允许。
- 组织 MCP Server 行仍挂在创建者的 `spaceId` / `userId` 上且级联删除，创建者的 Space 或用户被删除会连带删除企业 Server 行；E6 前需改为组织归属或禁止该删除路径。
- 凭证撤销不删除 Secret Store 记录、不提升 Server revision，已建立的 MCP Session 不会立即断开；需要补失效通道。
- 凭证过期在运行期不生效：`connectSession()` 按 `status = "active"` 装载，不比较 `expiresAt`，需要补过期拒绝或后台降级任务。
- 企业 `oauth` 类型没有 OAuth 授权流程，只是管理员粘贴 token；需要真正的授权 URL / 回调 / state / refresh 才能宣称企业 OAuth。
- `integration:*` / `integration_tool:*` 权限尚未参与任何授权判定，目前只是目录与文案。

## 12. 实施顺序

```text
E0 审计 + ADR（本文件）                     完成（9e753a0 → 本文按 ba99dd5b 复核）
  → E1 Organization Integration Resource + RLS   完成（ab0898894）
  → E2 Enterprise Credential Binding            完成（0647f2edc）
  → E3 Integration Grant                        完成（26a2dfec0）
  → E4 MCP Enterprise Sharing                   完成（5db912319）
  → E5 Connector Runtime                        完成（ba99dd5b）
  → E6 Enterprise Console                       未开始
  → E7 Gray Release                             未开始
```

E4/E5 只有在资源、凭证、Grant 接口稳定且企业连接执行前授权已经存在后才能并行。每个 Epic 独立测试、独立更新文档、独立提交。

## 13. 实施符合性（E1–E5，基线 `ba99dd5b`）

| ADR 决策 | 实际实现 | 结论 |
|---|---|---|
| 2.1 统一 Organization Integration Resource | `organization_integration_resources` + `kind`（managed / mcp / openapi / graphql）+ `configRevision` + `safetyConfig` | 符合 |
| 2.2 企业凭证独立于个人 Secret | `organization_integration_credentials.ciphertext`，独立版本与状态机，不复用 `Secret.userId` | 符合 |
| 2.3 Grant 叠加在 V3 之上 | `organization_integration_grants` + `resolveOrganizationIntegrationGrant()`，Deny 优先、跨组织不匹配、过期视为不存在 | 符合（Grant 与 V3 是交集，但尚未进入 V3 权限判定） |
| 2.4 个人资源保持原样 | `Connection` / `McpServer` / `CapabilityInstall` / `Secret` 所有权字段零改动 | 符合 |
| 2.5 复用执行链路 | 仍为 `gateToolCall → authorizeToolCall → approval → recordEffect → claimEffect → provider` | 符合；事务内 `beforeClaim` 复核在工作区未提交 |
| §4 同组织复合外键 | 三表均以 `(id, organizationId)` / `(organizationId, userId)` 建立复合外键；`createdBy` 为 `ON DELETE RESTRICT` | 符合 |
| §4 新表 RLS | 三个迁移均 `ENABLE ROW LEVEL SECURITY`，并注册进 `ROW_SECURITY_MODELS` | 符合 |
| §5 只返回凭证元数据 | `OrganizationIntegrationCredential` DTO 无 `ciphertext` 字段 | 符合 |
| §6 Discovery 前完成 Grant 过滤 | `McpConnector.authorizedTools()` 先 `organizationAccess()` 再发现 | 符合（个人 connector 路径不涉及组织资源） |
| §6 Session Key 含凭证版本 | Key 仅含 `server.id / integrationId / spaceId / userId`，凭证变化靠 digest 复核 | **偏差**：轮换可失效，撤销不失效 |
| §6 企业 OAuth 生命周期 | `credentialType` 有 `oauth`，但 `complete` / `rotate` 只收一个 `secret` 字符串；无授权 URL、回调、state、refresh | **偏差**：实际为管理员粘贴 token |
| §7.4 过期即失效 | 过期只在 DTO 读成 `expired`；运行期按 `status = "active"` 装载，不比较 `expiresAt` | **偏差**：过期凭证仍可用 |
| §6 Provider capability 由描述符声明 | 能力由 `organizationSharingForKind(kind)` 判定，`describe()` 无 ownership/sharing 字段 | **偏差**：kind 级门禁 |
| §8 不按 provider id 分支 | 共享代码无 provider id 分支 | 符合 |
| §10 迁移纯 additive | 迁移 `20270101150000`–`180000` 只建新表、新索引与 `mcp_servers.integrationId` | 符合 |
| §10 不批量转换个人数据 | 无数据回填脚本 | 符合 |

未按本 ADR 落地的部分：E6（管理后台）、E7（灰度与安全发布）、Provider 级能力契约、组织级 `McpServer` 所有权、凭证撤销的会话失效通道、企业集成产品 E2E。这些在 [03](03-integration-hub-current-code-audit.md) 第 3–10 节逐项标注为 PARTIAL / MISSING。

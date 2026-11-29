# Ella V4 E6 — 企业集成管理后台

> 类型：实现记录（E6-01 至 E6-09）
>
> 基线 Commit：`ba99dd5b03a32d47bf74bc664263cdda6c5e9868`（E5 完成时的 HEAD）加上本 Epic 的改动
>
> 前置：[03 现状审计](03-integration-hub-current-code-audit.md)、[04 所有权 ADR](04-organization-integration-ownership-adr.md)、[05](05-organization-integration-resource.md)–[09](09-connector-runtime.md)
>
> 约束：复用 V3 授权、Tool Gate、Connector Registry 与 MCP Runtime；不新建第二套 Authorization / Secret Vault / MCP Runtime；不新增表、不新增迁移。

## 0. 交付摘要

E6 把 E1–E5 已经落地的组织集成数据变成管理员可用的后台，并补上四处只有数据、没有入口的缺口：

1. **发布语义**：`status` 之前只能由管理员手动改成 `connected`，不校验凭证或 Server。现在新增 `publish`：只有启用的共享 MCP Server 与未过期 active 凭证同时存在时才允许，并写审计。
2. **读面**：新增 detail / overview / health / usage / audit 五个只读 RPC，全部按 `organization:manage` 授权，全部只回非敏感元数据。
3. **探测**：新增 `probe`，调用现有 `mcp.probe`，失败写成 health 而非请求失败。
4. **三端入口**：Web 企业控制台（列表、详情、凭证、Grant、Agent、健康、用量、审计）、Mobile 只读页、Web E2E。

复用而非另建：

| 能力 | 复用 |
|---|---|
| 管理授权 | `requireOrganizationIntegrationManager`（`organization:manage` + `kind = enterprise`） |
| Secret 存储 | `secrets.put`，只把 store 引用写进 `ciphertext` |
| MCP 连接与探测 | `McpConnector` 与 `deps.mcp.probe`，不新增客户端 |
| 审计 | `audit_events`，不新增审计表 |
| 前端查询/保存 | `useSave`、`useScreenQuery`、`targetRpcQuery` |

新增/修改的真实文件：

```text
packages/contracts/src/integrations/organization-integration-console.ts     新增契约
packages/contracts/src/index.ts                                             导出
packages/contracts/src/spaces/spaces-rpc.ts                                 get/overview/health/probe/usage/audit/publish
packages/core/src/integrations/organization-integration-tools.ts            工具名前缀的唯一来源
packages/core/src/integrations/organization-integration-state.ts            执行能力判定
packages/db/src/integrations/organization-integration-console.ts            读面与 publish
packages/db/src/integrations/organization-integration-console.postgres.test.ts
packages/db/src/index.ts                                                    导出
packages/db/src/integrations/organization-integration-credentials.ts        审计 metadata 增加 integrationId
packages/adapters/src/integrations/organization-integration-runtime.ts      复用 core 的工具名与能力判定
apps/api/src/routes/organization-integrations.ts                            七个新 handler
apps/web/src/lib/integrations/organization-integrations.ts                  查询
apps/web/src/components/integrations/EnterpriseIntegrationsSettings.tsx     列表与新增
apps/web/src/components/integrations/EnterpriseIntegrationDetail.tsx        详情、凭证、Server
apps/web/src/components/integrations/EnterpriseIntegrationAccess.tsx        Grant / Agent / 健康 / 活动
apps/web/src/components/integrations/EnterpriseIntegrationsSettings.test.tsx
apps/web/src/pages/settings/OrganizationSettingsPanel.tsx                   入口
apps/web/e2e/settings/enterprise-integrations.spec.ts
apps/mobile/app/(settings)/organization-integrations.tsx                    只读
apps/mobile/app/(settings)/organization.tsx                                 入口
apps/mobile/app/(settings)/_layout.tsx                                      路由标题
```

## 1. E6-01 Integration Overview

```text
Task ID: E6-01
基线 Commit: ba99dd5b
目标: 组织级总览：安装数、发布数、待发布、停用、异常、受影响 Agent、Grant 数、24 小时调用量与错误、即将过期凭证、最近轮换
源码证据: packages/db/src/integrations/organization-integration-console.ts 的 organizationIntegrationOverview()
现有模块与调用链: routes/organization-integrations.ts → organizations.integrations.overview → organizationIntegrationOverview → requireOrganizationIntegrationManager → auditEvent 窗口聚合
改造策略: ADD（只读聚合，不新增表）
真实文件路径: packages/contracts/src/integrations/organization-integration-console.ts；packages/db/src/integrations/organization-integration-console.ts；apps/web/src/components/integrations/EnterpriseIntegrationsSettings.tsx
Schema / Migration: 无
API / RPC: organizations.integrations.overview({ organizationId, hours })
Runtime / Adapter: 无
Web / Mobile / Desktop: Web 列表页顶部的计数摘要；Desktop 托管 Web，无独立实现；Mobile 不显示组织级总览
授权与安全边界: organization:manage；计数来自本组织行；调用量来自 audit_events
测试: organization-integration-console.postgres.test.ts（计数、窗口、过期凭证、最近轮换）
迁移 / 回滚: 无 schema 变更
验收: 总览数字与列表一致；空组织显示 0 且不报错
遗留风险: 审批等待数无法给出——审批请求存在线程消息里，没有可聚合表，因此总览不显示该数字而不是编造
```

## 2. E6-02 Catalog / Installed Integration

```text
Task ID: E6-02
基线 Commit: ba99dd5b
目标: 列出已安装的组织集成并新增一个可运行的共享 MCP Server
源码证据: listOrganizationIntegrations()（E1）；configureOrganizationIntegrationMcpServer()（E4）
现有模块与调用链: settings → Organization → Integrations → 列表 → 新增对话框 → integrations.create + mcpServers.configure
改造策略: REUSE（两个既有写接口）+ ADD（Web 页面）
真实文件路径: apps/web/src/components/integrations/EnterpriseIntegrationsSettings.tsx；apps/web/src/lib/integrations/organization-integrations.ts；apps/web/src/pages/settings/OrganizationSettingsPanel.tsx
Schema / Migration: 无
API / RPC: organizations.integrations.list / create / mcpServers.configure
Runtime / Adapter: 无（新增不发起连接）
Web / Mobile / Desktop: Web 列表 + 新增；Mobile 只读列表；Desktop 承载 Web
授权与安全边界: organization:manage；endpoint 仍经 assertMcpRemoteEndpoint（SSRF、私有地址、URL 内凭证）
测试: EnterpriseIntegrationsSettings.test.tsx（列表与状态、进入详情）；e2e 新增全流程
迁移 / 回滚: 无
验收: 只填名称与 URL 就能得到可继续配置的集成；空状态给出下一动作
遗留风险: 创建对话框只提供 MCP，因为当前只有 MCP 可以执行；其他 kind 仍可经 RPC 创建但无法发布
```

## 3. E6-03 Connection Detail

```text
Task ID: E6-03
基线 Commit: ba99dd5b
目标: 单个集成的详情：状态、凭证、Server URL、工具数、最近使用、创建人、启停、移除、修改 endpoint
源码证据: getOrganizationIntegrationDetail()、publishOrganizationIntegration()、updateOrganizationIntegration()；McpServer.healthToolCount
现有模块与调用链: 列表行 → organizations.integrations.get → 详情查询（credentials / grants / mcpServer / member 名称 / 最近工具审计）；菜单 → disable / update(status pending) / remove
改造策略: ADD（读面）+ REUSE（写接口）
真实文件路径: apps/web/src/components/integrations/EnterpriseIntegrationDetail.tsx；packages/db/src/integrations/organization-integration-console.ts
Schema / Migration: 无
API / RPC: organizations.integrations.get / publish / disable / update / remove / mcpServers.update
Runtime / Adapter: publish 复用 canTransitionOrganizationIntegration 与 effectiveOrganizationIntegrationCredentialStatus
Web / Mobile / Desktop: Web 完整详情；Mobile 只读详情（状态、Server、凭证数、工具数、最近使用、24 小时计数、Agent 数）
授权与安全边界: organization:manage；跨组织 id 返回 NOT_FOUND；响应不含 secret
测试: postgres 详情用例（凭证、Server、Grant、创建人，断言响应不含密文）；组件测试（Publish 只在有 active 凭证时出现）
迁移 / 回滚: 无
验收: 详情能回答“能不能给 Agent 用、为什么不能”
遗留风险: 企业 oauth 仍只是粘贴 token，详情里不提供 OAuth 授权入口，因为还没有授权流程
```

## 4. E6-04 Credential Status / Rotate UI

```text
Task ID: E6-04
基线 Commit: ba99dd5b
目标: 显示凭证状态与到期，支持新增、轮换、撤销
源码证据: beginOrganizationIntegrationCredential / complete / rotate / revoke（E2）
现有模块与调用链: 详情凭证区 → credentials.begin → credentials.complete（新）/ credentials.rotate（轮换）/ credentials.revoke（撤销）
改造策略: REUSE（E2 写接口）+ ADD（Web 与文案）
真实文件路径: apps/web/src/components/integrations/EnterpriseIntegrationDetail.tsx；packages/db/src/integrations/organization-integration-credentials.ts
Schema / Migration: 无
API / RPC: organizations.integrations.credentials.begin / complete / rotate / revoke
Runtime / Adapter: 轮换后 revision/digest 变化，已在 E2 使 Session 失效
Web / Mobile / Desktop: Web 可写；Mobile 只显示数量，不提供写入口
授权与安全边界: 密钥只以密文进入 Secret Store；界面不回显；撤销走状态机
测试: 组件测试（撤销后不显示 Publish）；e2e 新增 key → Ready → 发布
迁移 / 回滚: 无
验收: 没有 active 凭证时界面上不存在发布动作
遗留风险: 撤销仍不删除 Secret Store 记录、不提升 revision，活着的会话不会立刻断开；这是 E2 记录的缺口，E6 未扩大
```

## 5. E6-05 Access Grant 管理

```text
Task ID: E6-05
基线 Commit: ba99dd5b
目标: 在详情里查看、新增、删除 Grant，主体覆盖成员 / 角色 / 部门 / Space / Agent，支持 allow / deny 与工具列表
源码证据: create / remove OrganizationIntegrationGrant（E3）
现有模块与调用链: 详情 Access 区 → grants.create / grants.remove；主体下拉来自授权目录与当前 Space 的 Agent 列表
改造策略: REUSE（E3 写接口）+ ADD（界面与主体名称解析）
真实文件路径: apps/web/src/components/integrations/EnterpriseIntegrationAccess.tsx
Schema / Migration: 无
API / RPC: organizations.integrations.grants.create / remove
Runtime / Adapter: 判定仍在 McpConnector.authorizedTools 与 Tool Gate，界面不参与授权
授权与安全边界: organization:manage；界面隐藏不是边界，执行期仍由 Grant Resolver 与 Tool Gate 判定
测试: 组件测试（成员 + allow + 空工具列表提交的入参）；postgres 用例（Grant 出现在详情）
迁移 / 回滚: 无
验收: 新增 Grant 后详情立即出现主体名称；删除后消失
遗留风险: 主体下拉的 Agent 只是当前 Space 的 Bot（后端 assign/grant 同组织校验之外的既有边界），跨 Space 选择留待后续
```

## 6. E6-06 Agent Assignment

```text
Task ID: E6-06
基线 Commit: ba99dd5b
目标: 把共享 MCP Server 分配给 Agent，选择全部工具或指定工具，并取消分配
源码证据: assign / unassign OrganizationIntegrationMcpBot（E4）；BotMcpServer
现有模块与调用链: 详情 Agents 区 → mcpServers.assign / unassign → BotMcpServer
改造策略: REUSE（E4 写接口）+ ADD（界面）
真实文件路径: apps/web/src/components/integrations/EnterpriseIntegrationAccess.tsx
Schema / Migration: 无
API / RPC: organizations.integrations.mcpServers.assign / unassign
Runtime / Adapter: 执行期仍由 McpConnector 的 BotMcpServer 解析与 Tool Gate 校验
Web / Mobile / Desktop: Web 可写；Mobile 只显示已分配的 Agent 数量
授权与安全边界: organization:manage；分配不授予工具，仍需 Grant 与工具策略
测试: 组件测试覆盖列表与取消分配路径；e2e 覆盖发布
迁移 / 回滚: 无
验收: 分配后显示“All tools”或工具数；取消后从列表消失
遗留风险: Agent 列表来自当前 Space；跨 Space 的 Agent 管理仍未在界面提供
```

## 7. E6-07 Health / Usage

```text
Task ID: E6-07
基线 Commit: ba99dd5b
目标: 每个集成的健康（Server 探测结果、最后探测时间、工具数）与 24 小时用量（调用、成功、失败、拒绝、P50/P95、按集成/工具/Agent、失败原因）
源码证据: listOrganizationIntegrationHealth()、getOrganizationIntegrationHealth()、organizationIntegrationUsage()；mcp.probe
现有模块与调用链: 详情 Health 区 → integrations.health（读）/ probe（写 health）→ 现有 McpConnector.probe；用量来自 audit_events 的 tool.completed / tool.failed / tool.denied
改造策略: ADD（读面与探测入口）
真实文件路径: packages/db/src/integrations/organization-integration-console.ts；apps/api/src/routes/organization-integrations.ts；apps/web/src/components/integrations/EnterpriseIntegrationAccess.tsx
Schema / Migration: 无
API / RPC: organizations.integrations.health / probe / usage
Runtime / Adapter: probe 复用 deps.mcp.probe 与 recordMcpServerHealth；失败按 bestEffort 记录为 health
Web / Mobile / Desktop: Web 显示 Server 状态、24 小时计数与 P95，可手动探测；Mobile 只显示 24 小时计数
授权与安全边界: organization:manage；只读非敏感元数据；失败原因取 Tool Gate 记录的 reason，不含 Provider 原始响应
测试: postgres 用量用例（按集成/工具/Agent 归因、拒绝与失败区分、P95）；overview 窗口用例
迁移 / 回滚: 无
验收: 探测失败后详情显示“Not reachable”与原因，不影响其他请求
遗留风险:
  - 用量归因依赖工具名前缀 mcp__org-<integrationId>__；非 MCP 工具计入 unattributed，不猜测归属。
  - 单次窗口最多聚合 5,000 条事件，超出时 sampled = true；控制台是运营视图，不是计费口径。
  - 审批等待数不提供（见 E6-01）。
```

## 8. E6-08 Audit

```text
Task ID: E6-08
基线 Commit: ba99dd5b
目标: 详情内展示该集成自己的审计切片：创建/更新/发布、凭证、Server、Grant、工具调用
源码证据: organizationIntegrationAudit()；audit_events；recordAuditEventInTransaction
现有模块与调用链: 详情 Activity 区 → integrations.audit → 按 targetId、工具名前缀、metadata.integrationId 三路并集分页
改造策略: EXTEND（凭证审计 metadata 补 integrationId，使切片完整）
真实文件路径: packages/db/src/integrations/organization-integration-console.ts；packages/db/src/integrations/organization-integration-credentials.ts；apps/web/src/components/integrations/EnterpriseIntegrationAccess.tsx
Schema / Migration: 无（复用 audit_events）
API / RPC: organizations.integrations.audit({ organizationId, integrationId, cursor, limit })
Runtime / Adapter: publish 写 organization.integration.published
Web / Mobile / Desktop: Web 最近 10 条；Mobile 不展示审计
授权与安全边界: organization:manage；只读；metadata 已在写审计时脱敏
测试: postgres 审计用例（包含 created / credential.activated / mcp.configured / published，时间倒序，且不含其他集成事件）
迁移 / 回滚: 无
验收: 发布后立刻能在对账切片里看到 published
遗留风险: 审计切片按对象 id 并集，Grant 与 Server 事件依赖 metadata.integrationId；新增写审计时必须带上该字段
```

## 9. E6-09 Web / Mobile E2E

```text
Task ID: E6-09
基线 Commit: ba99dd5b
目标: 用真实后端跑通“新增 → 加 key → 发布 → 授权”，并让手机端能只读查看
源码证据: apps/web/e2e/settings/enterprise-integrations.spec.ts；apps/mobile/app/(settings)/organization-integrations.tsx
现有模块与调用链: signup → completeOnboarding → organizations/create → 选中 Space → Settings → Organization → Integrations
改造策略: ADD
真实文件路径: apps/web/e2e/settings/enterprise-integrations.spec.ts；apps/mobile/app/(settings)/organization-integrations.tsx；apps/mobile/app/(settings)/organization.tsx；apps/mobile/app/(settings)/_layout.tsx
Schema / Migration: 无
API / RPC: 见 E6-01 至 E6-08
Runtime / Adapter: 无
Web / Mobile / Desktop: Web E2E 覆盖全流程并截图；Mobile 只读列表与详情；Desktop 承载 Web
授权与安全边界: E2E 使用真实 enterprise 组织；Mobile 不提供写入口
测试: pnpm --filter @ella/desktop 不跑；Web E2E 由 CI 运行；组件测试与 Postgres 测试本地已跑
迁移 / 回滚: 无
验收: E2E 在 CI 通过；截图进入 PR 描述
遗留风险: Mobile 只有只读页且没有自动化 UI 测试；该屏幕较小，未加入 iOS 截图目录
```

## 10. 验证记录

| 验证 | 结果 |
|---|---|
| `pnpm --filter @ella/contracts run check` | 通过 |
| `pnpm --filter @ella/core run check` | 通过 |
| `pnpm --filter @ella/adapters run check` | 通过 |
| `pnpm --filter @ella/db run check` | 通过 |
| `pnpm --filter @ella/api run check` | 通过 |
| `pnpm --filter @ella/web run check` | 通过（含 e2e tsconfig） |
| `pnpm --filter @ella/mobile exec tsc --noEmit` | 本 Epic 文件无错误（仓库已有 voice 测试的既有错误） |
| `vitest run apps/web/src/components/integrations/...` | 4 个用例通过 |
| Postgres：`organization-integration-console.postgres.test.ts` | 7 个用例通过（`VERIFY_DATABASE=1`） |
| `node --test scripts/checks/*`（控制高度、目录大小、import 边界、secret 列、原生 select、RPC 错误） | 通过 |

## 11. 与 ADR 验收标准的差异

- “三端管理/使用路径可用”已由 Web 管理、Mobile 只读达成；Desktop 仍承载 Web，符合 ADR 第 7 节。
- “Grant 在 Claim 事务内复核”仍属工作区未提交改动，不在本 Epic。
- “Provider capability 与真实支持一致”未改变：仍只有 MCP 可以执行，`publish` 对非 MCP 明确拒绝。

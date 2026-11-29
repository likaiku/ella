# Ella V4 E7 — 灰度与安全发布

> 类型：实现记录（E7-01 至 E7-07）
>
> 基线 Commit：`ba99dd5b03a32d47bf74bc664263cdda6c5e9868`（E5）＋ E6 `4b8546963`
>
> 前置：[04 所有权 ADR](04-organization-integration-ownership-adr.md)、[10 企业控制台](10-enterprise-console.md)
>
> 约束：服务端唯一开关，默认关闭；不新建 MCP Runtime / Authorization；不改表、不写迁移；影子模式只记录，不改变用户可见行为。

## 0. 开关模型

```text
INTEGRATION_HUB_MODE = off | shadow | enforce | gray     （默认 off，未知值按 off）
INTEGRATION_HUB_GRAY_ORGS = <organizationId>,<organizationId>
```

| 模式 | Discovery | 执行 | 说明 |
|---|---|---|---|
| `off`（默认） | 组织 Server 的工具不出现 | 拒绝 `integration_hub_off` | 自托管、CI 与应急禁用都停在这里；控制台仍可读写配置 |
| `shadow` | 出现 | 允许，仅受 V3 约束 | 计算并记录“开启后会允许/拒绝及原因”，不改变用户可见行为；**只用于迁移观察期** |
| `enforce` | 出现 | 按 E5 的状态 + Grant + 工具策略 | 正式执行 |
| `gray` | 仅名单内组织出现 | 仅名单内组织执行 | 名单外等价于 `off` |

判定只有一处：

```text
packages/core/src/integrations/organization-integration-release.ts
  organizationIntegrationReleaseFromSource(source)   读环境，未知值 → off
  organizationIntegrationModeFor(release, orgId)     off | shadow | enforce
```

接入点：

```text
packages/adapters/src/runs/assembly/run-runtime.ts      读一次，放进 RunRuntimeEnv
  → packages/adapters/src/runs/executor/executor-deps.ts  deps.integrationHub
  → packages/adapters/src/runs/tools/tool-authorization.ts  authorizeOrganizationIntegrationTool({ release })
  → packages/adapters/src/integrations/organization-integration-runtime.ts  唯一判定
packages/adapters/src/mcp/mcp-connector.ts               organizationAccess() 先看模式再解析 Grant
apps/api/src/env.ts                                      AppEnv.integrationHub（诊断与透传）
```

## 1. E7-01 功能开关（默认关闭）

```text
Task ID: E7-01
基线 Commit: ba99dd5b + 4b8546963
目标: 用服务端开关决定发现与执行，默认关闭；未知值不得打开
源码证据: packages/core/src/integrations/organization-integration-release.ts；organization-integration-runtime.ts
现有模块与调用链: runRuntimeEnvFromProcess → createRunExecutor(deps.integrationHub) → authorizeToolCall → authorizeOrganizationIntegrationTool
改造策略: ADD（单一开关，无第二套执行路径）
真实文件路径: 上述两文件；apps/api/src/env.ts；run-runtime.ts；executor-deps.ts；tool-authorization.ts；mcp-connector.ts；.env.example
Schema / Migration: 无
API / RPC: 无新增；控制台读接口不受开关影响（管理员仍可准备配置）
Runtime / Adapter: off 时在读取 Integration 之前返回 integration_hub_off，不产生数据库读
Web / Mobile / Desktop: 无 UI 开关，避免把安全决定放进前端；Console 只显示状态
授权与安全边界: fail closed；off 不读取任何集成数据；值拼写错误回落 off
测试: packages/core/.../organization-integration-release.test.ts（默认、大小写、未知值）；adapters release 测试（off 不读库）
迁移 / 回滚: 改环境变量并重启即可；无数据变更
验收: 未设置时组织集成不可发现、不可执行；已发布配置保持可读
遗留风险: 开关是进程级读取，改值需要重启 API 与 worker；灰度名单是 id 列表，不是组织属性
```

## 2. E7-02 只读影子决策

```text
Task ID: E7-02
基线 Commit: ba99dd5b + 4b8546963
目标: 在真实流量上记录“若开启会允许还是拒绝”，同时不改变用户可见行为
源码证据: authorizeOrganizationIntegrationTool 的 shadow 分支；getLogger().info("organization integration shadow decision")
现有模块与调用链: 同一个判定函数；shadow 分支额外调用完整判定（状态、kind、Grant）再返回 allowed
改造策略: ADD
真实文件路径: packages/adapters/src/integrations/organization-integration-runtime.ts
Schema / Migration: 无
API / RPC: 无
Runtime / Adapter: 日志字段 organizationId / spaceId / integrationId / toolName / wouldAllow / reasonCode，不含 secret 与工具参数
Web / Mobile / Desktop: 无展示；由部署日志与监控消费
授权与安全边界:
  - shadow 只记录，最终结果由 V3 决定，等价于 V4 之前的执行路径；
  - 这意味着 shadow 期间不执行 Grant 拒绝，禁止在有真实企业集成的生产环境长期停留；
  - 日志不含凭证、参数与外部响应。
测试: adapters release 测试（shadow 下 grant 拒绝仍返回 allowed，且记录 wouldAllow=false）；非 org 工具不记录
迁移 / 回滚: 改回 enforce 或 off 即可
验收: 日志可按 integrationId 聚合出“开启后的拒绝率”
遗留风险: 影子日志是进程日志，不是审计表；若需要长期留存需由部署的日志管道收集
```

## 3. E7-03 个人连接回归

```text
Task ID: E7-03
基线 Commit: ba99dd5b + 4b8546963
目标: 证明开关与判定不会触碰个人连接、个人 MCP、个人工具
源码证据: authorizeOrganizationIntegrationTool 第一行按工具名早退；McpConnector.organizationAccess 先要求 server.integrationId
现有模块与调用链: 工具名不含 mcp__org-<id>__ 时不读组织数据；个人 MCP Server 的 integrationId 为空时直接返回 false（沿用原语义）
改造策略: REUSE（保持早退顺序），补充回归测试
真实文件路径: packages/adapters/src/integrations/organization-integration-runtime.ts；organization-integration-runtime.test.ts；organization-integration-release.test.ts；packages/db/.../organization-integration-release.postgres.test.ts
Schema / Migration: 无
API / RPC: 无
Runtime / Adapter: 个人工具、内置工具、个人 MCP 全部走原路径
Web / Mobile / Desktop: 个人 Integrations 设置页未改动
授权与安全边界: 组织判定只在工具名指向组织集成时发生；个人行不被改写
测试:
  - runtime.test.ts：mcp__mail__search / read_file 在 Proxy 下通过，且不读数据库；
  - release.test.ts：shadow 下个人工具不产生影子日志；
  - postgres release 演练：个人 McpServer 在 hub 操作后仍可见且 integrationId 为空。
迁移 / 回滚: 无
验收: 个人连接相关既有测试无需修改即通过
遗留风险: 个人 Connector 与组织 Connector 共享 ConnectorRegistry，若未来 Provider 增加共享账号，需要重新审视该边界
```

## 4. E7-04 企业连接灰度

```text
Task ID: E7-04
基线 Commit: ba99dd5b + 4b8546963
目标: 先对少量组织 enforce，其余保持 off，并可随时扩大或收缩
源码证据: organizationIntegrationModeFor 的 gray 分支
现有模块与调用链: 同一判定函数；gray 名单命中 → enforce，未命中 → off
改造策略: ADD（名单，不含组织属性）
真实文件路径: packages/core/src/integrations/organization-integration-release.ts；.env.example
Schema / Migration: 无（不改组织表，不新增列）
API / RPC: 无
Runtime / Adapter: 名单外的组织在 Discovery 上就看不到组织工具
Web / Mobile / Desktop: 名单外组织管理员仍可进入控制台准备配置
授权与安全边界: 名单是精确匹配的 id，不做前缀匹配；空名单的 gray 等价于 off
测试: core 测试（命中、未命中、前缀不匹配、空白与逗号处理）；adapters 测试（未命名组织 off，命名组织 enforce）
迁移 / 回滚: 修改名单并重启；回滚 = 清空名单或改回 off
验收: 同一部署内两类组织行为不同，且日志能按组织区分
遗留风险: 名单是静态配置；按域名或成员属性灰度需要另建配置面，本 Epic 不做
```

## 5. E7-05 Provider 撤销与凭证轮换演练

```text
Task ID: E7-05
基线 Commit: ba99dd5b + 4b8546963
目标: 验证轮换、撤销、过期三条路径在生产同构数据上的表现
源码证据: packages/db/.../organization-integration-release.postgres.test.ts
现有模块与调用链: rotate / revoke / publish 读取 effectiveOrganizationIntegrationCredentialStatus
改造策略: ADD（演练测试，不改实现）
真实文件路径: packages/db/src/integrations/organization-integration-release.postgres.test.ts
Schema / Migration: 无
API / RPC: 无
Runtime / Adapter: 轮换提升 version 并替换密文引用；撤销把 status 置 revoked 且 ciphertext 清空；过期在运行期被判为 expired
Web / Mobile / Desktop: 控制台显示版本与状态（E6-04）
授权与安全边界: 撤销后不可再发布；过期凭证不能发布；密文引用不进入 DTO
测试:
  - 轮换：version + 1、状态仍 active、密文引用已替换，随后可发布；
  - 撤销：status=revoked、ciphertext 为空、发布被拒绝；
  - 过期：status 仍 active 但 expiresAt 已过，发布被拒绝。
迁移 / 回滚: 无
验收: 三条演练全部通过
遗留风险:
  - 撤销不会删除 Secret Store 记录、不提升 Server revision，已建立的 MCP Session 不会立刻断开（E2 记录的缺口）；
  - Provider 侧撤销（远端 token 失效）依赖下一次连接；本轮不新增远端撤销调用。
```

## 6. E7-06 跨组织访问攻击测试

```text
Task ID: E7-06
基线 Commit: ba99dd5b + 4b8546963
目标: 伪造跨组织 integrationId、跨组织主体与跨组织读取都不能成功
源码证据: adapters release 测试的“other organization's integration”；postgres 演练的跨组织 Grant；E1 的 RLS 测试
现有模块与调用链: 所有组织查询都带 organizationId；Grant Resolver 以调用者组织为边界；控制台读面使用 actor.organizationId
改造策略: REUSE（既有边界），补充攻击用例
真实文件路径: packages/adapters/src/integrations/organization-integration-release.test.ts；packages/db/src/integrations/organization-integration-release.postgres.test.ts；apps/web/src/components/integrations/EnterpriseIntegrationsSettings.test.tsx
Schema / Migration: 无
API / RPC: 无
Runtime / Adapter: 工具名指向他组织集成 → integration_unavailable；他组织 Grant 查询 → allowed=false
Web / Mobile / Desktop: 控制台跨组织 id 返回 NOT_FOUND（E6 测试）
授权与安全边界: 任何未知、跨组织或解析失败的组合都拒绝；不因为工具名格式合法而放行
测试:
  - 伪造 mcp__org-<他组织 id>__tool：查找带调用者 organizationId，返回 integration_unavailable；
  - 组织 A 的成员在组织 B 上下文解析 Grant：allowed=false；
  - 控制台 detail/audit 跨组织：Integration not found。
迁移 / 回滚: 无
验收: 三类攻击用例全部拒绝，且不产生越权日志字段
遗留风险: 事务内 Claim 复核（beforeClaim）仍是工作区未提交改动，本 Epic 未扩大其范围
```

## 7. E7-07 监控与应急禁用演练

```text
Task ID: E7-07
基线 Commit: ba99dd5b + 4b8546963
目标: 明确看什么、怎么在故障时立即停掉企业执行
源码证据: shadow 日志事件名；integration_hub_off 拒绝码；tool.denied 审计
现有模块与调用链: 工具拒绝会写 tool.denied 审计（E5），控制台 Activity 可读；shadow 日志走进程日志
改造策略: DOC + 复用既有信号
真实文件路径: 本文件；docs/enterprise/10-enterprise-console.md；packages/adapters/src/integrations/organization-integration-runtime.ts
Schema / Migration: 无
API / RPC: 无（禁用不新增 RPC，避免多一个可被误用的入口）
Runtime / Adapter: 应急禁用 = 重启并设置 INTEGRATION_HUB_MODE=off（或删除该变量）
Web / Mobile / Desktop: 控制台继续可读，用于确认哪些集成受影响
授权与安全边界: 停用是部署行为，不需要组织管理员配合；恢复同样靠环境变量
监控信号:
  - 拒绝率：audit_events 中 action=tool.denied 且 metadata.reason=integration_hub_off / integration_grant_denied；
  - 影子对比：日志 "organization integration shadow decision" 的 wouldAllow；
  - 健康：控制台 Health 的 Server 状态与 24 小时 failed；
  - 凭证：overview.attention.expiringCredentials。
演练步骤（可在预发重复执行）:
  1. enforce 下发布一个集成并调用一次工具，确认成功；
  2. 改为 off 并重启，确认工具不再出现，直接调用得到 integration_hub_off；
  3. 改回 enforce，确认恢复；
  4. 撤销凭证，确认下一次调用被拒且控制台显示 revoked。
测试: 开关与拒绝码由 core / adapters 测试覆盖；演练本身是人工检查清单
迁移 / 回滚: 无
验收: 从决定停用到全部实例生效只依赖一次滚动重启；控制台读面不受影响
遗留风险: 没有“按集成一键暂停执行”的运维接口；当前粒度为部署级与集成级 disable，后者需管理员先操作
```

## 8. 灰度发布顺序

```text
1. off（默认）        合并后自托管与 CI 不受影响；控制台可先准备配置
2. shadow            内部组织观察 1–3 天，收集 wouldAllow / reasonCode
3. gray              名单内 1–2 个客户组织 enforce，核对审计与健康
4. enforce           全量；保留 off 作为应急开关
```

每一阶段只看三件事：`tool.denied` 的原因分布、`Health` 的失败率、`attention.expiringCredentials`。任一异常回到上一阶段即可，不需要数据迁移。

## 9. 验证记录

| 验证 | 结果 |
|---|---|
| `pnpm --filter @ella/core run check` | 通过 |
| `pnpm --filter @ella/adapters run check` | 通过 |
| `pnpm --filter @ella/api run check` | 通过 |
| `pnpm --filter @ella/web run check` | 通过 |
| `pnpm --filter @ella/db run check` | 通过 |
| core release 测试（5 个） | 通过 |
| adapters release 测试（7 个） | 通过 |
| adapters runtime 测试（6 个） | 通过 |
| run-runtime 环境测试（5 个） | 通过 |
| Postgres 演练（5 个，`VERIFY_DATABASE=1`） | 通过 |
| E6 Postgres 控制台测试（7 个） | 通过 |
| Web 控制台组件测试（4 个） | 通过 |

## 10. 未覆盖与后续

- `beforeClaim` 事务内二次授权复核仍为工作区改动，未纳入本 Epic 的开关与测试。
- 撤销不删除 Secret Store 记录、不断开活会话；Provider 侧远端撤销未实现。
- RLS 缺口 `CapabilityInstall` 未被本 Epic 修复，仍按 E0 记录处理。
- 没有按集成粒度的“暂停执行”接口；当前应急手段是部署开关与集成 disable。
- Mobile 只读页无自动化 UI 测试；桌面沿用 Web。

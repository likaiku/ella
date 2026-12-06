# Plugin Center 代码审计

- 阶段：Phase 0
- 基线：`34abd2f09`
- 工作区：审计时约 88 个未提交路径。结论以读到的源码为准，不把未提交改动当成已发布能力。
- 范围：插件、市场、安装、ToolManifest、Skill、Connection、授权、Workspace / Space、Agent Runtime、Worker、审计、迁移、前端。
- 本文件只记录已实现事实。差异见 [gap-analysis.md](./gap-analysis.md)，决策见 [architecture-decisions.md](./architecture-decisions.md)。

## 1. 结论

Ella 已经有一套插件分发路径：公开 Git 清单、预览、digest 固定、安装为技能和远程 MCP。插件**不执行包内代码**。

Agent 执行、工具门禁、技能加载、连接密钥、组织和 Space、审计、队列都已存在。Plugin Center 规格里的第二套 Runtime、Tool Registry、Skill Runtime、权限引擎、租户模型和事件总线，当前代码里没有，也不应该补成平行系统。

规格中的 `ella.plugin.yaml`、`backend/index.js`、独立 Installation 状态机、插件 UI iframe SDK、五个官方业务插件，在当前 HEAD **没有对应实现**。已有市场 ADR（发布者、签名、私有市场、静态扫描）状态是 Proposed，数据模型未落地。

## 2. 插件是什么

现行规范（`docs/plugin-development.zh-CN.md`、`docs/build-a-plugin.md`）：

- 包是 `plugin.json`、可选 `mcp.json`、`skills/<name>/SKILL.md`，以及会安装成技能的 `commands/`、`agents/`。
- 兼容 Agent Plugins、`.cursor-plugin/plugin.json`、`.grok-plugin/plugin.json`。
- 服务端只读取这些文件，不执行仓库里的脚本。
- 来源是可公开访问的 GitHub 仓库。私有仓库、本地目录、localhost、内网地址不支持。
- MCP 必须是公网 HTTPS（`streamable-http` 或 `sse`）。`stdio`、技能脚本、二进制、符号链接、hooks 会被跳过或拒绝。
- 清单里出现密钥、令牌、带凭据的 URL 或 `${VAR}` 会被拒绝，不会展开。
- 示例：`examples/plugins/hello-world/plugin.json`、`examples/plugins/mcp-server/plugin.json`。

解析与分类在 `packages/adapters/src/integrations/plugin-connectors.ts`、`plugin-preview.ts`、`plugin-skill-resources.ts`。目录分类在 `packages/core/src/integrations/plugin-catalog.ts`。

## 3. 注册与市场

| 能力 | 状态 | 证据 |
| --- | --- | --- |
| 外部索引发现 | 已实现。索引不是安装授权 | `packages/adapters/src/integrations/plugin-marketplace.ts` 注释与 `parsePluginMarketplace` |
| 索引来源 | Cursor 与 xAI 两个公开 GitHub marketplace.json | 同文件 `REGISTRIES` |
| 部署自有插件 | 管理员登记 GitHub 来源，不在保存时抓包 | `apps/api/src/deployment-plugins.ts`、`docs/plugin-development.zh-CN.md` §7 |
| 投稿与审核 | `PluginSubmission`：pending / approved / rejected。管理员 RPC | `schema.prisma` `PluginSubmission`；`integrationsRpc.marketplace.submissions/review` |
| 声明式市场清单 | `MarketplaceManifestV1`：名称、版本、描述、包类型、能力声明。解析不授权 | `packages/contracts/src/marketplace/marketplace-manifest.ts` |
| Publisher 实体 | 不存在 | `docs/architecture/adr-marketplace-publisher-and-index.md` |
| 包签名 / 静态扫描 | 不存在。ADR 为 Proposed | `docs/architecture/adr-marketplace-supply-chain.md` |
| 企业私有市场策略 | 不存在。ADR 为 Proposed | 同上 publisher ADR |

安装前会重新拉取并比对 digest，不能只凭索引里的名字或版本号安装（`apps/api/src/integrations/plugin-installs.ts` 的 `loadPlugin`）。

## 4. 安装

数据模型是 `CapabilityInstall`，不是独立的 `Plugin` / `PluginVersion` / `PluginInstallation`。

```text
CapabilityInstall
  spaceId, userId, kind, name, source, version, digest, secretId, config
  allSpaces, availableIn → CapabilityInstallSpace
  agentSkills, mcpServers
```

`kind` 合约：`skill | plugin | mcp | api | graphql | connection`（`packages/contracts/src/integrations/plugins.ts`）。

插件安装（`installPlugin`）实际行为：

1. 拒绝在安装请求里带 credential 或 config。密钥必须装好后再按 MCP server 配置。
2. 必须带预览 digest；内容变化则 `CONFLICT`。
3. 同一用户、同一 `source` 只能有一条 `kind=plugin` 记录。
4. 新安装写入 `allSpaces: true`，也就是该用户之后的 Space 都可见。
5. `version` 存的是解析到的 git SHA，不是 SemVer。SemVer 只留在预览元数据里。
6. 技能写成 `AgentSkill`，`source: "plugin"`，`installId` 指向这条安装。
7. MCP 写成 `McpServer`，静态 header 进 SecretStore，不进 config。
8. 去掉全部 part 后由调用方删除安装。删除技能会级联；规范写明卸载不等于删除业务数据，但当前插件本身也不持有 Project/CRM 这类业务表。

没有 `ENABLED` / `DISABLED` / `INSTALLING` / `QUARANTINED` 列。没有升级事务、回滚、依赖图、健康检查记录。更新方式是删掉再从新 commit 安装（开发规范 §6）。

`CapabilityInstall` 与 `AgentSkill`、`CapabilityInstallSpace`、`McpServer`、`Connection` 一样登记了行级安全。策略与技能相同：当前 Space 的安装、安装者自己的 `allSpaces` 或额外 Space、以及系统旁路。安装查询仍用 `availableInSpace(actor)`，跨 Space 查重仍用 `runAsSystemInTransaction`。负向测试在 `row-security.postgres.test.ts`。同一 Space 里，数据库不按用户再切一刀，这一点和技能表一致；应用查询始终带 `userId`。

## 5. 工具

`ToolManifest` 已在 `packages/adapter-kit/src/tool-manifest.ts`：

- `manifestVersion: 1`
- provenance：`builtin | mcp | openapi | graphql | integration | skill | catalog`
- `risk`: L0–L4
- `effect`: 含 `read`、`external_write`、`message_send`、`payment`、`secret_access`、`computer_control`、`system_config` 等
- destinations、secretRequirements、sandboxRequirements

没有 provenance 取值 `plugin`。插件带来的工具是它安装的远程 MCP，运行时走 MCP provenance。

执行链：

```text
Agent Runtime（Run → Attempt）
  → run-tool-selection
  → ToolManifest
  → authorizeToolCall（tool-authorization.ts）
  → gateToolCall（run-tool-gate.ts）
  → ExternalEffect（写操作与幂等）
  → handler（builtin / connector / MCP）
```

工具定义仍在 `*.tool-definition.ts`。连接器、OpenAPI、GraphQL 在安装配置上生成 manifest（`installed-connectors.ts`）。业务风险由 manifest 推导（`packages/adapters/src/business/business-risk.ts`），不另建能力注册表。

客户端不能把 Bot ID 或 Workspace ID 当成执行身份。Run 上下文来自服务端装配（`run-assembly-context.ts`、`run-model-turn.ts`）。

## 6. 技能

`AgentSkill`：`spaceId`、`userId`、`name`、`description`、`content`、`files`、`source`（`user | builtin | plugin`）、`installId`、`allSpaces`、`availableIn`。

加载：

- 解析 SKILL.md frontmatter：`packages/core/src/skills/agent-skill.ts`
- 插件技能只读：`isSkillReadOnly`
- Run 提示里放目录行，不是全文：`formatSkillsCatalogInstruction`，装配在 `run-assembly-context.ts`
- 非所有者对话只用内置技能
- 点名后再读内容（progressive disclosure 的现有形态）
- 技能工具：`packages/adapters/src/tools/skill-tools.ts`
- 插件技能引用文件：`plugin-skill-resources.ts`，不安装脚本和二进制

技能文本提到某个工具，不会给 Bot 授权。工具仍过 Tool Gate。没有单独的 SkillGrant、Skill 版本表或 Skill 启用开关。禁用插件技能的现有办法是卸掉 skills part。

## 7. 连接与密钥

两层都已存在，插件不另存 secret：

| 层 | 模型 | 用途 |
| --- | --- | --- |
| Space 用户连接 | `Connection`（`secretId`、`allowedTools`） | 用户自己的外部账号 |
| 组织集成 | `OrganizationIntegrationResource` / `Credential`（`ciphertext`）/ `Grant` | 组织资源、成员授权、工具允许列表 |

MCP 安装凭证走 SecretStore（`capabilities.install`）。`installPlugin` 明确拒绝把 credential 写入插件 config。Secret Broker、OAuth、脱敏审计沿用现有实现。没有插件 UI SDK，因此也不存在把 secret 交给 iframe 的路径。

本地任意地址访问被插件来源规则和 web SSRF 限制挡住。插件不能声明“访问本机端口”。

## 8. 身份、授权、审计、队列

- Organization、Member、AuthorizationRole、Department、Permission 已在 schema，并登记 RLS。
- Space 是工作区。安装记录挂在 `spaceId + userId`，不是 Organization 级安装，也没有“安装到某个 Space 但不给安装者的其他 Space”的插件状态机。
- 工具授权是 Tool Gate + Workspace policy + Integration Grant + Connection.allowedTools，不是插件 manifest 里的 `permissions.required`。
- `AuditEvent` 有 organization、space、actor、action、target、run、thread、metadata。插件安装、变更部件和卸载写入 `plugin.installed`、`plugin.parts_changed`、`plugin.uninstalled`，不另建 `PluginLifecycleEvent` 表。metadata 只有安装 id、版本、摘要和部件名。
- Run / Attempt / Routine / Task 是执行与定时的记录。Graphile Worker 是现有队列。没有 `workers/plugin-lifecycle`。
- 外部副作用与审批：`ExternalEffect`、`ExternalEffectApproval`、`ActionApprovalRule`。

## 9. API 与前端

现有 RPC 在 `integrationsRpc`（`packages/contracts/src/integrations/integrations-rpc.ts`）：

- `marketplace.catalog | submissions | review`
- `capabilities.list | install | pluginPreview | pluginParts | remove | businessCatalog`
- `mcp.servers.*` 含按 Bot 分配
- 连接目录搜索与连接管理在同一 integrations 合约中

没有规格列出的 `/api/v1/plugin-installations/:id/enable|disable|rollback`。Ella 的产品 API 是 oRPC，不是新开一套 REST 资源。

前端：

- Web：`apps/web/src/pages/plugins/`（`plugin-browse.tsx`、`PluginsOverlay.tsx`、投稿面板）、`components/integrations/plugin-marketplace.tsx`
- 管理：`AdminPluginsPage.tsx`
- Mobile：`apps/mobile/app/(settings)/plugin.tsx`、`components/integrations/integration-plugins.tsx`
- E2E：`apps/web/e2e/settings/plugin-marketplace.spec.ts`、`plugin-submissions.spec.ts`

界面是 Integrations 里的浏览、预览、安装和 part 选择。没有独立 Plugin Center 信息架构，没有安装确认里的权限分级表，没有健康、执行历史、回滚页。

## 10. 测试（存在，本阶段未重跑）

| 区域 | 测试文件 |
| --- | --- |
| 安装 | `apps/api/src/integrations/plugin-installs.test.ts`、`plugin-installs.postgres.test.ts` |
| 市场解析 | `packages/adapters/src/integrations/plugin-marketplace.test.ts` |
| 连接器清单 | `plugin-connectors.test.ts` |
| 技能资源 | `plugin-skill-resources.test.ts` |
| 投稿 | `plugin-submissions.test.ts` |
| 目录 | `packages/core/src/integrations/plugin-catalog.test.ts` |
| ToolManifest | `packages/adapter-kit/src/tool-manifest.test.ts` |
| 市场清单 | `packages/contracts/src/marketplace/marketplace-manifest.test.ts` |
| Web / Mobile UI | `plugin-marketplace.test.tsx`、`PluginsOverlay.test.tsx`、`plugin-screen.test.tsx` |

本阶段 **NOT RUN**。文件存在不等于用例覆盖了规格里的跨组织插件隔离。

## 11. 与规格冲突的已落地边界

这些是当前产品规则，不是待补的空缺：

1. 插件包不携带、服务端也不执行 `backend/index.js`。
2. 第三方工具通过远程 MCP 进入现有 Tool Registry，不注册私有工具表。
3. 安装不授予运行时权限。
4. 一个用户对一个插件源只有一条安装，且默认 `allSpaces: true`。规格里的 Personal / Space / Organization 三套安装实例，与这条规则不一致。
5. 官方业务能力（若要做 Project、CRM）应按现有工具与领域模块接入，而不是作为可执行插件包。仓库里还没有这些领域插件。

# Plugin Center 架构决策

- 状态：Phase 0 决策，供后续阶段遵守
- 基线：`34abd2f09`
- 前提：审计见 [audit-report.md](./audit-report.md)，差距见 [gap-analysis.md](./gap-analysis.md)

这些决策覆盖规格里和现有系统冲突的部分。规格里“复用现有 Runtime / Tool / Skill / 授权 / 连接 / 审计 / 队列”的原则保留。规格里要求新建平行模块的步骤，按下面的决策裁剪。

## D1. 插件是分发包，不是应用运行时

插件包只包含声明和技能文本：`plugin.json`、`mcp.json`、`SKILL.md` 及允许的引用文件。

服务端可以解析、校验、固定 digest、写入 `AgentSkill` 和 `McpServer`。服务端不加载包内 JavaScript，不提供 `runtime.entrypoint`，不把社区包打进 API 进程或 Web 主包。

第三方工具的执行点是远程 HTTPS MCP，或已经存在的连接器。需要壳层执行的代码继续走现有 sandbox / computer，并且仍然经过 Tool Gate。

## D2. 安装记录就是 CapabilityInstall

不新增 `Plugin`、`PluginVersion`、`PluginInstallation`、`PluginConfig`、`PluginPermissionGrant`、`PluginLifecycleEvent`、`PluginExecutionReference`。

对应关系：

| 规格概念 | 落点 |
| --- | --- |
| 插件身份 | 清单 `name` + 规范化 git source |
| 已发布内容 | 安装时的 git SHA（`version`）和 `digest` |
| 安装实例 | `CapabilityInstall`，`kind = plugin` |
| 配置 | `config` JSON，只存预览元数据和 part 列表 |
| 技能 | `AgentSkill.installId` |
| 工具来源 | 该安装创建的 `McpServer` |
| 执行记录 | 现有 Run、Attempt、工具调用轨迹 |
| 生命周期审计 | `AuditEvent` |

V12 的 `Publisher`、`MarketplacePackageVersion`、签名列仍以 `docs/architecture/adr-marketplace-publisher-and-index.md` 与 `adr-marketplace-supply-chain.md` 为准，状态是 Proposed。Plugin Center 不提前建一套同义表。

## D3. 工具与技能不另建注册表

插件不向 Runtime 注册私有工具。MCP 工具使用现有 provenance `mcp`。第一方业务工具写在 `*.tool-definition.ts`，带 `ToolManifest`。

技能内容进入 `AgentSkill`，`source = plugin`。发现、匹配、按需加载保持 `run-assembly-context.ts` 与 `agent-skill.ts` 的路径。技能正文里的工具名不产生授权。

Bot 能否使用某个 MCP，继续用 `mcp.servers.agents`。不另做 Plugin Tool Grant。

## D4. 授权仍在执行时计算

清单里的权限声明以后如果要加，只用于安装前展示。确认动作可以写 `AuditEvent`。它不是访问凭证。

每次工具调用仍走 `authorizeToolCall` 与 `gateToolCall`。组织集成走 `OrganizationIntegrationGrant`。用户连接走 `Connection`。高风险副作用走 `ExternalEffect` 与现有审批。

不继承组织管理员、安装者、Bot 创建者或群聊发起人的全部权限。这条沿用现有工具策略，不在插件层再解释一遍。

## D5. 密钥只走现有保管

插件 config、技能正文、工具输出、审计 metadata、市场事件都不得保存 secret。`installPlugin` 已经拒绝安装时提交 credential，这个行为保持。

短时凭证只在服务端适配器里使用，不返回给浏览器。不增加 `getSecret`、原始 SQL 或任意 `fetch` 的插件 SDK。

## D6. 安装范围：先补隔离，再谈三种 scope

当前事实是一条用户级安装，并且 `allSpaces: true`。这和规格的 Personal / Space / Organization 实例隔离不是同一模型。

`CapabilityInstall` 已按 `AgentSkill` 启用行级安全（`20270102310000_capability_install_rls`）。跨 Space、跨用户和另一 Organization 的负向测试在 `row-security.postgres.test.ts`。

后续如果产品要 Space 独立安装，只允许这些改动：

1. 唯一约束从“用户 + source”改为“用户 + source + 范围”，范围使用现有 Space，不发明 tenant 空值。
2. 默认不再把新安装标成所有 Space 可见，除非用户明确这样选。
3. Organization 级“分发到哪些 Space”复用组织成员与 Space 成员关系，不建第二套租户。

在这些改动之前，不实现组织级插件安装。

启用和禁用如果要做，优先表示“这条安装的技能和 MCP 是否参与装配”，数据仍留在原行。禁用不是删除。卸载继续删除技能和 MCP 注册，不删除无关业务表。

升级如果要做，是在同一安装上更换已校验的 SHA 和 digest，失败时不覆盖旧 SHA。不做第二套版本状态机服务。回滚不重复外部副作用，因为副作用记在 `ExternalEffect`。

## D7. API 与界面沿用现有入口

新能力加在 `integrationsRpc.capabilities` 与现有 Integrations 页面。不新增 `/api/v1/plugin-installations` 资源树。

界面继续放在插件浏览、预览和已安装列表。安装确认必须展示将添加的技能、MCP、以及“安装不授予数据权限”。不提供一键授予全部权限。

声明式入口（侧栏、命令面板）只有在不执行插件脚本时才可以加。隔离 iframe SDK 不在第一版。第三方 UI 不编译进主应用。

## D8. 官方业务插件不是插件包

Project、CRM、Data BI、Automation、Developer 若要做，是 Ella 第一方领域能力：

- 工具定义和 manifest 在仓库内，经 Tool Gate。
- 技能是内置或可安装的 SKILL.md，不是带 `backend/index.js` 的包。
- Automation 只封装现有 Workflow。
- Developer 的命令执行只走现有 sandbox。
- Data BI 的只读查询若要做，是第一方工具里的约束，不是插件自带数据库驱动。
- 连接使用 `Connection` 或组织集成，secret 不进插件 config。

在安装范围改成按 Space 隔离之前，不实现这五个插件。

## D9. 队列、审计、观测

生命周期中需要 durable 的步骤，使用现有“事务内登记 backup job，提交后直接执行”的方式。不新增 plugin worker 进程。

安装、变更部件和卸载写入 `AuditEvent`（`plugin.installed`、`plugin.parts_changed`、`plugin.uninstalled`），带 Space、actor 和 installation id。payload 不含 secret、权限说明或清单配置。

Trace 继续挂 Run、Attempt、Tool。安装 id 作为属性即可，不建 `PluginExecutionReference`。

## D10. 展示字段

`plugin.json` 的 `license` 和 `permissionNote` 只出现在安装预览里。`permissionNote` 不写入安装请求，也不参与 Tool Gate。名为 `permissions` 的授权形状仍然是未知字段，安装时忽略。

不允许接着新建 Registry 表、插件进程、iframe SDK 和五个业务插件。

## 最终边界

Ella 保持一套 Agent Runtime、一套 ToolManifest 执行链、一套 AgentSkill 加载、一套授权、一套 Connection / Secret Broker、一套 Space / Organization、一套 AuditEvent、一套 Worker。

插件数量增加时，增加的是清单、远程 MCP 和第一方工具定义，不是一套新的平台核心。

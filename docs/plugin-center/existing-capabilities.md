# Plugin Center 已有能力对照

基线 `34abd2f09`。处理方式以 [architecture-decisions.md](./architecture-decisions.md) 为准。

| 能力 | 已有实现 | 可复用模块 | 缺失部分 | 处理方式 |
| --- | --- | --- | --- | --- |
| 插件身份与清单 | `plugin.json` / `mcp.json` / SKILL.md；`license` 与 `permissionNote` 只用于展示 | `plugin-connectors.ts`、`plugin-preview.ts`、`MarketplaceManifestV1Schema` | `ella.plugin.yaml`、插件 ID `com.ella.*`、SemVer 兼容范围、依赖、生命周期 hook、UI placement | 不并行第二份清单。说明文本不授权 |
| 官方 / 部署目录 | 管理员登记公开 GitHub 源；关闭后市场隐藏、已装保留 | `deployment-plugins.ts`、`AdminPluginsPage` | Publisher、不可变 PluginVersion、签名 | 沿用 V12 ADR，批准前不建表 |
| 社区发现 | 外部 marketplace.json，只发现 | `plugin-marketplace.ts` | 私有 registry、Git 之外的上传包、审核扫描 | 索引继续不作安装授权 |
| 投稿审核 | `PluginSubmission` + admin review RPC | `plugin-submissions.ts` | 包扫描、许可证机器判定、风险 L0–L4 综合裁决 | 审核继续是人读投稿；扫描留在 Proposed ADR |
| 安装记录 | `CapabilityInstall`（kind、source、version=SHA、digest、config） | `plugin-installs.ts` | 状态机、Organization 安装、按 Space 独立实例 | 扩展安装记录，不新建 PluginInstallation |
| Digest | 预览 digest 与安装时重算必须一致 | `loadPlugin` | 独立 manifest digest、依赖 digest、签名 | 保持现有门闩；签名不在本阶段实现 |
| 技能安装 | `AgentSkill.source=plugin`，随 install 删除 | `addSkills`、`agent-skill.ts` | Skill 授权开关、版本表、评估记录 | 技能仍由现有 Runtime 加载 |
| 工具安装 | 远程 MCP → `McpServer` → ToolManifest provenance `mcp` | `addServers`、`tool-manifest.ts`、`authorizeToolCall`、`gateToolCall` | 插件包内 Tool JSON 直接注册 | 工具只能经 MCP 或第一方 `*.tool-definition.ts` |
| 技能匹配 | 目录进提示，点名再读正文 | `run-assembly-context.ts`、`formatSkillsCatalogInstruction` | 独立 Skill Runtime | 不新建 |
| 单聊 / 群聊 / 子代理 | Run 装配区分所有者与非所有者；子代理走 `run_subagent` | Agent Runtime、Attempt | 插件自建 Run | 调用必须留在现有 Run |
| 定时 / Workflow | Routine、Task、现有 Workflow | 对应模块 | automation.* 插件工具 | 有产品需求时加第一方工具，不建第二套引擎 |
| 授权 | Tool Gate、Integration Grant、Connection.allowedTools、组织角色 | `tool-authorization.ts`、authorization 表 | 插件 manifest 权限变成授权凭证 | Manifest 只展示；执行时重查 |
| 连接密钥 | SecretStore、Connection.secretId、组织 credential ciphertext | Secret Broker | 插件 config 存 secret、UI getSecret | 保持安装期拒绝 credential |
| 多租户 | Space + Organization RLS 覆盖技能、MCP、连接、安装、审计 | `row-security.ts`、`20270102310000_capability_install_rls`、`availableInSpace` | 同一 Space 内数据库不按用户拆开安装行，和应用层的 `userId` 条件一起用 | 组织级分发前保持现有策略，不新建安装表 |
| 审计 | `AuditEvent` | `plugin.installed` / `plugin.parts_changed` / `plugin.uninstalled` | 插件生命周期专用事件表 | 继续写 AuditEvent，不另建表 |
| 队列 | Graphile Worker，事务后直接做、失败有 backup job | `@ella/db` lease、现有 worker | plugin-lifecycle / health / scan worker | 不新建队列 |
| 幂等副作用 | `ExternalEffect` | executor effect 测试 | 插件自定义 idempotency 公式 | 写操作继续用 ExternalEffect |
| 前端 | Integrations 浏览、预览、安装、part、投稿、移动端插件页 | `apps/web/src/pages/plugins`、mobile plugin screen | 独立 Plugin Center、iframe SDK、执行历史页 | 先扩展现有页面 |
| 第一方业务插件 | 无 Project / CRM / BI / Automation / Developer 插件包 | 业务风险目录从 manifest 派生 | 规格 §22 的工具与技能 | 做成第一方领域工具，不做成可执行插件 |
| 隔离运行 | 插件代码不进 API 进程；MCP 在连接器边界 | 现有 sandbox / computer 只服务 Agent 工具 | isolated 进程、出口白名单、插件 CPU 配额 | 第三方继续远程 MCP。需要执行代码时用现有 sandbox |

# Plugin Center 差异分析

对照规格 V1.0 与基线 `34abd2f09`。只列规格要求与代码的差距。已有能力的证据在 [audit-report.md](./audit-report.md)。

## 1. 不能当作缺口去补的条目

这些若按规格原文新建，会变成第二套平台：

| 规格要求 | 为何不做 |
| --- | --- |
| 新 Agent Runtime、Tool Registry、Skill Runtime | 已有 Run / Attempt、ToolManifest、AgentSkill |
| 新 RBAC / ABAC 引擎 | 已有组织角色、Tool Gate、Integration Grant |
| 新 Workspace / User 身份 | Space、Organization、User 已是范围 |
| 插件脚本在 API 进程执行 | 现行规范禁止执行包内代码 |
| 独立事件总线、独立队列、独立审计库 | AuditEvent 与 Graphile Worker 已在 |
| `packages/plugin-contracts` 等平行包 | 合约已在 `@ella/contracts`，适配已在 `@ella/adapters` |
| REST `/api/v1/plugin-installations` | 产品 API 是 oRPC `integrations.capabilities` |

## 2. 规格与现行模型的真实差距

### 2.1 清单

| 规格 | 现在 | 差距性质 |
| --- | --- | --- |
| `ella.plugin.yaml`，`schemaVersion`，`plugin.id` | `plugin.json`，`$schema`，`name` | 格式不同。应扩展 JSON，不引入第二主文件 |
| 多语言 `displayName` | 单字符串 `name` / 市场 `displayName` | 部分。市场条目有 displayName，包清单没有 locale map |
| `type`: first_party / organization_private / community / integration / capability | 无类型字段。部署插件与投稿靠来源区分 | 缺失。类型只能影响审核与展示，不能当权限 |
| `compatibility.ellaApi/pluginApi/toolApi/skillApi` | 无 | 缺失 |
| `runtime.entrypoint`、`healthCheck` | 无运行时入口 | **拒绝实现为进程内入口**。见架构决策 |
| `ui.placements` | 无 | 缺失。第一期不应做任意 JS UI |
| `capabilities.tools[]` 字符串 | 工具来自 MCP 发现或第一方定义 | 清单里的工具名今天不注册 |
| `permissions.required/optional` | `permissionNote` 只用于安装前展示。`permissions` 对象仍被忽略 | 没有授权求值。说明文本不产生权限 |
| `connections[].provider` | `mcp.json` 端点；用户事后连接 | 部分。没有“声明连接类型再绑定 Connection”的插件字段 |
| `dependencies.plugins` | 无 | 缺失 |
| 未知字段拒绝 | 连接器解析会拒绝不支持的 MCP 字段 | 部分。不是完整 JSON Schema 白名单 |
| 路径穿越、包内完整性 | 抓取有数量和大小上限；拒绝链接与脚本 | 部分。没有签名后的包清单 |

### 2.2 注册与版本

| 规格 | 现在 | 差距 |
| --- | --- | --- |
| Plugin + 不可变 PluginVersion | 安装行上的 git SHA + digest | 没有版本表。同一版本不能覆盖不同内容，目前靠 digest 冲突，不靠版本行 |
| Package digest 与 manifest digest 分开 | 一个 `sha256:` digest | 部分 |
| 签名、审核状态、扫描结果 | 无 | 缺失，且 ADR 仍是 Proposed |
| 本地上传、私有 Git、管理员私有 Registry | 仅公开 GitHub + 两个外部索引 + 部署登记 | 缺失 |
| 依赖循环检查 | 无依赖 | 缺失 |

### 2.3 安装范围

这是最大的产品差距。

| 规格 | 现在 |
| --- | --- |
| Personal、Space、Organization 三种安装，实例互相隔离 | 一条用户级安装，`allSpaces: true` |
| 同一插件可装到多个 Space，配置独立 | 同一用户同一 source 冲突，不能装第二次 |
| 安装不把能力自动给所有成员 | 安装归属 `userId`。其他成员不会得到这条 install。但安装者自己的全部 Space 都会看到 |
| 启用 / 禁用且保留配置 | 只能增删 connector 与 skills 两部分，或整包删除 |
| 升级、失败保留旧版、回滚 | 无。规范要求删除后重装 |
| 卸载前检查 Workflow、Routine、Bot 引用 | 无这种引用保护 |
| 依赖未满足则不能启用 | 无依赖 |

### 2.4 工具与技能

| 规格 | 现在 |
| --- | --- |
| 插件 Tool JSON 注册进 Registry | 不读 `tools/*.json` |
| 按 Bot 分配插件工具 | MCP server 可以按 Bot 分配。插件技能没有 Bot 级开关 |
| 禁用后工具立即不可调用 | 卸掉 connector 会删 MCP server。没有“禁用但保留注册” |
| Skill 默认待授权，再按 Space / Bot / 成员打开 | 装上即可进入该用户的技能目录 |
| Skill 版本与评估 | 无 |
| 群聊可见消息不等于数据权限 | 运行时授权已按身份检查。插件没有自己的业务资源，所以这条还没有插件数据可测 |

### 2.5 UI、可观测、官方插件

| 规格 | 现在 |
| --- | --- |
| Plugin Center 信息架构（Discover / Installed / Manage / Developer） | Integrations 浏览与管理页 |
| 声明式 UI contribution | 无 |
| iframe SDK、CSP、短期 UI session | 无。不应把第三方 UI 打进主包 |
| 执行历史、健康、错误日志页 | 无插件维度页面。Run / Attempt 有自己的记录 |
| 指标：安装成功率、工具耗时等 | 无插件专用指标。可观测沿用现有 trace |
| Project、CRM、Data BI、Automation、Developer 五个插件 | 仓库中不存在 |

### 2.6 安全测试

规格 §23.3 的 15 条里，和现有代码相关、但**没有以插件安装为对象完整落地**的是：

- 用户 A 读用户 B 的个人插件安装（安装查询走 actor，需用 postgres 测试确认，不能只看单测 mock）
- Space A 读 Space B 的安装（当前模型是用户跨自己的 Space 共享，和规格的 Space 隔离不是同一件事）
- 伪造 workspace / bot id（工具路径已不信任客户端身份；插件包没有服务端执行体）
- 升级时悄悄加权限（没有升级流程）
- 恶意包在 API 进程执行（现行解析会拒绝脚本；没有隔离进程可测）

`CapabilityInstall` 已列入 RLS，策略与 `AgentSkill` 相同，并有跨 Space、跨用户、另一 Organization 的负向测试。同一 Space 内其他成员若只靠数据库、不带 `userId` 条件，仍能读到放在该 Space 的安装，这和技能表相同。

## 3. 建议的实施顺序（仍不在本阶段写代码）

1. 先把架构决策固定：插件继续是清单 + 远程 MCP + 技能，第一方业务是工具定义。
2. 若要做 Space 级安装，先给 `CapabilityInstall` 补 RLS 和跨组织负向测试，再改 `allSpaces: true` 的默认，而不是新建安装表。
3. Manifest 工作只加校验和展示字段，不加载 `backend/index.js`。
4. Publisher、签名、私有市场继续等 V12 ADR 批准。
5. 五个官方插件不进入插件包格式。要做时各自成为第一方工具和技能内容，并复用 Tool Gate。

在这些决策被接受之前，按规格 Phase 1 新建 Registry、PluginVersion、Publisher 会和已有 `CapabilityInstall` 重复。

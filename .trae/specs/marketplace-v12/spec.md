# Agent / Skill / Plugin Marketplace V12 - Product Requirements Document

## Overview
- **Summary**: 建立能力分发与生态平台：统一 Package Manifest、不可变版本与内容 Digest、发布与审核、市场搜索与详情、依赖解析与安装、更新与卸载、企业私有市场策略、供应链安全、评价与举报。
- **Purpose**: 让用户与企业可以安全地发现、审核、安装和升级 Agent / Skill / Plugin，同时保证安装不会自动授予超范围权限，Marketplace 不成为第二个执行引擎。
- **Target Users**: 发布者；安装能力的个人与企业管理员；审核与安全响应人员。

## Goals
- Package 发布版本不可变，内容变化必须产生新版本并重算 Digest。
- 安装前展示依赖与权限清单；安装与启用分离；安装不自动授予超范围权限。
- 企业管理员可以限制外部 Package、发布者、权限类别与自动更新策略。
- 版本升级可以展示权限变化并要求确认。
- 恶意或存在严重漏洞的 Package 可以下架并阻断新安装。
- Marketplace 只负责发现、分发、审核、安装，不另建 Agent Runtime、Tool 权限或执行系统。

## Non-Goals
- 不新建 Agent Runtime、Tool 权限体系、审批系统或执行引擎。
- 不把固定字符串版本号当作内容 Digest。
- 不凭包名与版本号判断内容未变化。
- 不自动授予 Manifest 声明的权限。
- 不在首期实现跨企业的公开评分治理体系与完整漏洞数据库。

## Background & Context（V12.0 现状审计结论）

审计对象：`packages/db/prisma/schema.prisma`、`packages/contracts/src/integrations/{plugins,integrations-rpc,agent-import-setup}.ts`、`packages/adapters/src/integrations/{plugin-marketplace,plugin-connectors,plugin-preview}.ts`、`apps/api/src/{routes/capabilities,integrations/plugin-installs,integrations/plugin-submissions}.ts`、`apps/api/src/bots/agent-import.ts`、`apps/web/src/pages/plugins/*`、`apps/mobile/app/(settings)/plugin.tsx`。

结论：**V12 文档中约 55% 已存在**。插件目录、提交与审核、内容 Digest 校验、能力安装、Agent 导入、技能存储与浏览 UI 都已落地。真正缺口是「统一 Manifest、不可变包版本、依赖模型与解析、发布者身份、企业私有市场策略、评价与举报、供应链扫描」。

### 已存在（复用，不重建）

| 文档概念 | 仓库现有实现 | 位置 |
|---|---|---|
| 插件目录条目 | `PluginMarketplaceEntrySchema`（name/description/keywords/category/homepage/domains/source）；`source` 支持 URL / local / 带 `sha`+`path` 的 source 对象 | [plugin-marketplace.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/plugin-marketplace.ts#L30-L47) |
| 目录解析与去重 | 解析 `source` → `installSource` / `installedSource` / `id`；过滤重复与不支持的来源；公开索引仅作发现，不是安装授权 | [plugin-marketplace.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/integrations/plugin-marketplace.ts#L49-L120) |
| 内容 Digest 安装保护 | `previewPluginInstall` 返回 `digest`；安装时 `plugin.digest !== digest` 即拒绝，防止内容变化后按旧预览安装 | [plugin-installs.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/integrations/plugin-installs.ts#L53-L71) |
| 安装记录 | `CapabilityInstall`（`kind`/`source`/`version`/`digest`/`secretId`/`config`/`allSpaces`）+ `CapabilityInstallSpace` 可见性 | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2169-L2189) |
| 技能存储 | `AgentSkill`（`spaceId`/`userId`/`allSpaces`/`source`/`installId`）+ `AgentSkillSpace`；安装技能时写 `source: "plugin"` 与 `installId` | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2047-L2065)、[plugin-installs.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/integrations/plugin-installs.ts#L122-L178) |
| 提交与审核 | `PluginSubmission`（email/name/website/source/description/testing/status/reviewedAt/pinnedSource/hasConnector/skillCount）+ `marketplace.submissions` / `marketplace.review`（`ADMIN_PERMISSIONS.PLUGINS_MANAGE`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L609-L635)、[capabilities.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/routes/capabilities.ts#L76-L102) |
| 提交来源规范化 | 必须 GitHub 仓库，规范化为 `gitUrl@ref#subdir`；提交频率限制；claim 邮件确认；管理员通知 | [plugin-submissions.ts](file:///Users/likai/Desktop/Ella/ella/apps/api/src/integrations/plugin-submissions.ts#L103-L215) |
| 市场 RPC | `marketplace.catalog` / `submissions` / `review`、`capabilities.list` / `catalogSearch` / `install` / `pluginParts` / `pluginPreview` / `remove` | [integrations-rpc.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/integrations/integrations-rpc.ts#L57-L113) |
| 市场契约 | `PluginMarketplaceEntrySchema` / `PluginMarketplaceCatalogSchema` / `PluginSubmissionInputSchema` / `PluginSubmissionReviewSchema` | [plugins.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/integrations/plugins.ts#L71-L170) |
| 浏览 UI | `PluginBrowse` + `useCatalogBrowse`（查询/分类/分页/精选）；`PluginsOverlay`；移动端 `plugin.tsx` | [plugin-browse.tsx](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/plugins/plugin-browse.tsx#L29-L46)、[use-catalog-browse.ts](file:///Users/likai/Desktop/Ella/ella/apps/web/src/pages/plugins/use-catalog-browse.ts#L24-L48) |
| Agent 导入 | `AgentImport`（`status`/`needs_review`/`unsupported`）+ `agent-import.ts`；导入状态 `ready` / `needs_setup` / `needs_review` / `unsupported` | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2027-L2045)、[agent-import-setup.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/integrations/agent-import-setup.ts#L24-L32) |
| Agent 模板 | `BotTemplate`（strict，安装为暂停）+ `BOT_TEMPLATES` | [bot-template.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/bot-template.ts#L19-L54) |
| 租户隔离 | `CapabilityInstallSpace`、`AgentSkillSpace` 等已注册 `ROW_SECURITY_MODELS` | [row-security.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/database/row-security.ts) |

### 缺失（V12 必须实现）

- **G1 无统一 Package Manifest**：插件只有目录条目（name/description/category/source），Agent 只有文件式导入；没有 `MarketplaceManifestV1`（`packageType` / `publisherId` / `license` / `compatibility` / `dependencies` / `requestedCapabilities`）。
- **G2 无 Package / Version / Release 模型**：`PluginSubmission` 是提交表单，不是带不可变版本的包记录；没有 Package 生命周期（草稿 / 审核中 / 已发布 / 已下架 / 已废弃）。
- **G3 无版本不可变性保证**：只有安装时的 digest 比对，没有 DB 层不可变触发器；也没有「版本内容变化必须新建版本」的强制路径。
- **G4 无依赖模型与解析**：无 `dependencies`、无 semver 范围解析、无冲突/缺失/已下架依赖检测、无锁定版本。
- **G5 无发布者身份与可信发布**：`PluginSubmission` 只有 `email`/`name`/`website`；没有验证过的 publisher 实体，也没有版本签名或可信发布证明。
- **G6 无企业私有市场策略**：无按组织的 Package 白名单/黑名单、发布者策略、权限类别策略、是否允许外部市场、是否强制内部审核、自动更新与版本锁定；组织 `safetyConfig` 针对集成而非包。
- **G7 无评价与举报**：无评分、评论、安装量统计、漏洞上报、举报处理状态与审计。
- **G8 无兼容性校验**：无 `minEllaVersion` / `maxEllaVersion` 校验。
- **G9 无卸载依赖保护**：卸载不检查 Agent 引用、Workflow 引用、运行中任务或其它包依赖。
- **G10 无供应链扫描**：无恶意文件检测、无代码型 Skill/Plugin 静态扫描、无权限清单审查流程。

### 复用映射（文档对象 → 采用方案）

| 文档对象 | 采用方案 | 是否新增模型 |
|---|---|---|
| `MarketplaceManifestV1` | 新增严格 Schema（contracts），三种 `packageType` 共用基础字段 + 类型专属段 | 否 |
| `MarketplacePackage` | 新增（`publisherId`、`packageType`、`visibility`、`organizationId?`、`status`） | **是** |
| `MarketplacePackageVersion` | 新增（不可变、`version`、`manifest Json`、`contentDigest`、`status`） | **是** |
| `MarketplaceRelease` | 并入 `MarketplacePackageVersion.status` + `publishedAt`，不额外建表（避免双源） | 否 |
| `MarketplaceReview` | 复用 `PluginSubmission` 作为提交入口；新增审核记录绑定到 Package 版本 | **是**（最小） |
| `MarketplaceInstallation` | 复用 `CapabilityInstall` + `AgentSkill` + `AgentImport`；仅在需要「包→安装」可追溯时新增最小链接列 | 否 |
| 企业私有市场 | 新增 `OrganizationMarketplacePolicy` | **是** |
| 评价与举报 | 新增 `MarketplaceRating` + `MarketplaceReport` | **是** |
| 供应链安全 | 新增 Manifest 校验、内容 Digest、锁文件、扫描器（provider-neutral，动态 `import()`） | 否 |

## Functional Requirements

- **FR-1 Manifest Schema**：`MarketplaceManifestV1`（strict）：`schemaVersion: 1`、`packageId`、`packageType`（`AGENT`/`SKILL`/`PLUGIN`）、`name`、`description`、`version`（semver）、`publisherId`、`license?`、`compatibility`（`minEllaVersion?`/`maxEllaVersion?`）、`dependencies[]`（`packageId` + `versionRange`）、`requestedCapabilities[]`（`capabilityId`/`reason`/`required`）。Schema 校验失败即拒绝；Manifest 声明不授予任何权限。
- **FR-2 Package 与 Version 管理**：Package 有 `visibility`（`PUBLIC` / `ORGANIZATION` / `PRIVATE_DRAFT`）与生命周期状态（`DRAFT` / `IN_REVIEW` / `PUBLISHED` / `DELISTED` / `DEPRECATED`）。Version 发布后不可变（DB 触发器 + 应用层双保险）；内容变化必须新建 Version 并重算 `contentDigest`。
- **FR-3 发布、审核与 Digest**：发布流程为 Manifest 校验 → 包结构校验 → 依赖检查 → 安全扫描 → 兼容性检查 → 提交审核 → 审核 → 发布不可变版本 → 上架。`contentDigest` 由包内容（文件清单 + 内容哈希）稳定计算，**不得**使用版本号代替。
- **FR-4 市场搜索与详情**：搜索、分类、推荐、热门、最新、企业私有市场入口；详情展示介绍、文档、发布者、版本、兼容性、依赖、权限清单、风险提示、更新日志、评价。
- **FR-5 依赖解析与安装**：支持精确版本、兼容范围、依赖冲突、缺失依赖、Ella 版本不兼容、已下架依赖、高风险依赖。生产默认锁定版本；浮动版本升级必须由用户或管理员确认。安装与启用分离；安装前展示 `requestedCapabilities`；实际权限由 Workspace 当前策略决定。
- **FR-6 更新、卸载与版本锁定**：更新检查新版本 → 计算依赖变化 → 展示权限变化 → 兼容性检查 → 用户/管理员确认 → 安装 → 验证 → 切换启用版本。卸载前检查 Agent 引用、Workflow 引用、运行中任务与其它包依赖；不得静默破坏在用流程。
- **FR-7 企业私有市场**：管理员可配置允许的发布者、允许/禁止的 Package、允许的权限类别、是否允许外部市场、是否必须内部审核、自动更新策略、版本锁定策略。企业策略优先于个人 Agent 设置。
- **FR-8 评价与举报**：安装量（由安装记录派生，不用独立计数器）、评分、评论、版本反馈、漏洞报告、举报、发布者回复。评分需防刷（每用户每包一条 + 频率限制）；安全举报必须有独立处理状态与审计记录。
- **FR-9 供应链安全**：Manifest Schema 校验、Package Digest、文件完整性校验、依赖锁定、恶意文件检测、代码型 Skill/Plugin 静态扫描（provider-neutral、可选依赖、动态 `import()`）、权限清单审查、发布者身份验证、版本签名或可信发布证明、漏洞下架机制。
- **FR-10 API**：Package 搜索、详情、版本列表、发布、提交审核、审核操作、发布版本、安装、卸载、更新、依赖解析、企业市场策略、举报与下架。
- **FR-11 前端**：市场首页、Package 详情、发布者中心（我的 Package / 版本管理 / 发布审核 / 安装统计 / 漏洞反馈）、企业市场管理（私有市场 / 白名单 / 发布者策略 / 权限策略 / 版本策略 / 审核记录）。
- **FR-12 不建第二套执行**：Agent / Skill / Plugin 的实际运行仍走现有 Bot、`AgentSkill`、Plugin / Capability 系统与 Tool Gate。

## Non-Functional Requirements
- **NFR-1 Immutability**：已发布版本不可修改（DB 触发器 + 应用层校验）。
- **NFR-2 Integrity**：Digest 覆盖内容而非版本号；安装时校验 digest 一致。
- **NFR-3 Isolation**：企业私有市场的 Package 与审核记录显式含 `organizationId`/`spaceId` 并注册 RLS；跨企业不可见。
- **NFR-4 Idempotency**：安装、更新、卸载、审核操作幂等；重复提交不产生重复版本。
- **NFR-5 Least Privilege**：安装不自动授予 Manifest 声明的能力；启用仍受当前策略约束。
- **NFR-6 Compatibility**：迁移 additive 且 previous-release-safe；删列首行 `-- deferred`。
- **NFR-7 Determinism**：Digest 与依赖解析为纯函数，可用独立手算 fixture 断言。

## Constraints
- **Technical**：`pnpm checks` 必须通过（`import-boundaries`、`no-vendor-names-outside-adapters`、`no-hand-rolled-leases`、`folder-size`、`max-file-lines`）；格式化用 Biome；JSON 列 `readJsonColumn`。
- **Dependencies**：Agent Package 的 Workflow 引用依赖 V6；Plugin 的企业级审批可复用 V9/V11 的角色与审批能力。
- **Working Tree**：不触碰未提交的 V7/V9/V10/V11 改动与无关 BEUI/UI 改动；不提交。
- **Docs**：不编辑 `CHANGELOG.md`；不在 feature PR 里运行 `intl:extract`。

## Assumptions
- `CapabilityInstall` 已能承载安装记录，`MarketplacePackageVersion` 只需与它建立可追溯引用，不替换它。
- 现有 `PluginSubmission` 继续作为对外提交入口，审核结果落到新的 Package / Version 记录。
- 安全扫描器为可选依赖，缺失时显式标注「未扫描」而不是默认通过。

## Open Questions
- **OQ-1（影响 FR-9）**：发布者身份是否引入独立的 `MarketplacePublisher` 实体（需人工验证），还是复用用户账号 + 已验证邮箱？默认独立实体，便于下架与追责。
- **OQ-2（影响 FR-4）**：公共市场索引继续用现有外部索引（`plugin-marketplace` 拉取），还是迁到 Ella 自建的 Package 表？默认保留外部索引做发现、自建表做版本与安装的权威来源。
- **OQ-3（影响 FR-9）**：代码型 Skill/Plugin 静态扫描是否引入扫描器依赖，还是首期只做 advisory（OSV/GitHub Advisory）查询？默认 advisory 查询 + 未扫描显式标注。
- **OQ-4（影响 FR-7）**：企业私有市场是否允许企业自建 Package 发布，还是只允许白名单公共 Package？默认两者都支持，自建包必须先内部审核。
- **OQ-5（影响 FR-9）**：版本签名/可信发布证明是否首期强制？默认可选（记录签名但未签名不阻断），下架机制不依赖签名。

## Acceptance Criteria
- **AC-1** Package 发布版本不可变（DB 层 UPDATE 被拒的负向测试）。
- **AC-2** 安装前展示依赖与权限清单。
- **AC-3** 安装不自动授予超范围权限（越权安装负向测试）。
- **AC-4** 企业管理员可以限制外部 Package（私有市场隔离测试）。
- **AC-5** 版本升级能发现并展示权限变化。
- **AC-6** 恶意或严重漏洞 Package 可下架并阻断新安装。
- **AC-7** Marketplace 不创建第二套执行引擎（以 `pnpm checks` 与代码审查为证）。

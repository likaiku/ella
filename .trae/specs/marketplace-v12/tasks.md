# Agent / Skill / Plugin Marketplace V12 - Implementation Plan

> 状态说明：V12.0 审计已完成（见 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/marketplace-v12/spec.md) 的 Background & Context）。审计结论：`CapabilityInstall`、`AgentSkill`、`PluginSubmission`、`mechanics`（digest 比对、市场解析、安装）已存在，V12 补 9 个缺口 G1–G9，不新建执行引擎或第二套包发布路径。
> 本文件同时是五个未决问题的决策记录。问题未定时，对应任务保持 `blocked`，不进入实现。

## 一、五个决策项

### D1 Publisher 发布者实体

- **已有实现**：`PluginSubmission` 只有 `email/name/website/source/status`；无独立发布者表。`source` 被规范化为 `gitUrl@ref#subdir`（`plugin-submissions.ts:103-133`）。
- **架构依赖**：`User`（全局账号）、`Organization`（企业）、`Member`（企业成员）、`CapabilityInstall`（安装记录）。
- **可选方案**：A. 发布者 = `User`；B. 发布者 = `Organization`；C. 新建 `MarketplacePublisher` 并可选关联 `User` 或 `Organization`。
- **推荐**：C。个人可用 `User` 归属，企业交易与责任主体需要稳定实体；A/B 都无法同时表达「个人发布、企业背书」。
- **数据模型影响**：新增 `MarketplacePublisher`（`id`、`displayName`、`ownerUserId?`、`organizationId?`、`verificationStatus`、`createdAt`），`MarketplacePackage` 外键指向它。纯增量。
- **API 影响**：`marketplace.publishers.{get,update}`、审核用 `marketplace.publishers.verify`。
- **安全影响**：发布者身份与登录身份分离，审核只由平台管理员执行；发布者不能自证。
- **迁移影响**：additive；现存 `PluginSubmission` 不回填，作为历史线索保留。
- **测试要求**：发布者与用户/企业的唯一归属；未验证发布者不能发布。
- **阻塞**：Task 2、Task 3、Task 9。

### D2 Marketplace 公共索引

- **已有实现**：`plugin-marketplace.ts` 解析外部公开索引，明确「索引只是发现入口，不是安装授权」（`plugin-marketplace.ts:49-120`）。
- **架构依赖**：索引条目 → 安装时的实际包内容与 `digest` 比对（`plugin-installs.ts:53-71`）。
- **可选方案**：A. 完全依赖外部公共索引；B. 平台自建索引，外部源仅作导入；C. 双源：自建索引为权威，外部索引只作发现。
- **推荐**：C。既保留生态发现能力，又保证权威来源与可下架。
- **数据模型影响**：`MarketplacePackage` + `MarketplacePackageVersion`（含 `digest`、`sourceRef`、`publishedAt`、`status`）。
- **API 影响**：`marketplace.catalog.search`、`marketplace.packages.{get,versions}`。
- **安全影响**：外部索引条目在安装前必须重新计算并比对 digest，禁止信任索引里的版本号或哈希。
- **迁移影响**：additive。
- **测试要求**：索引内容与包内容不一致时安装被拒。
- **阻塞**：Task 4。

### D3 Skill / Plugin / Agent 静态安全扫描

- **已有实现**：插件解析会拒绝 `stdio`、未知 transport、未知字段与凭据字段（`plugin-connectors.ts:641-708`）；无恶意文件或代码扫描。
- **架构依赖**：安装前校验、`digest`、可选依赖的动态 `import()` 约定。
- **可选方案**：A. 仅结构校验；B. 结构校验 + 依赖/漏洞扫描；C. 再加代码静态扫描（代码型包）。
- **推荐**：B 为首期，C 按包类型启用。扫描必须离线可测，不能作为唯一门禁。
- **数据模型影响**：`MarketplaceReview` 增加 `scanStatus`、`findings`（脱敏）。
- **API 影响**：`marketplace.reviews.scan`（内部）。
- **安全影响**：扫描失败即拒绝发布；扫描器属可选依赖，动态 `import()`，缺失时显式降级为「未扫描」而非「通过」。
- **迁移影响**：additive。
- **测试要求**：恶意样本被拒；扫描器缺失时不返回通过。
- **阻塞**：Task 3、Task 8。

### D4 企业私有市场

- **已有实现**：无。权限体系已有 `ADMIN_PERMISSIONS.PLUGINS_MANAGE` 与组织级自定义角色。
- **架构依赖**：`Organization`、`AuthorizationRole`、`CapabilityInstall` 的 Space 作用域。
- **可选方案**：A. 复用组织策略字段；B. 新增 `MarketplaceEnterprisePolicy`；C. 白名单 + 禁用列表两张表。
- **推荐**：B（单表承载允许发布者、允许/禁止包、允许权限类别、是否允许外部市场、是否强制内部审核、自动更新与版本锁定策略）。
- **数据模型影响**：`MarketplaceEnterprisePolicy`（`organizationId` 唯一、策略 JSON、版本号）。
- **API 影响**：`marketplace.policy.{get,update}`，仅组织管理员；安装时读取同一策略判定。
- **安全影响**：企业策略优先于个人设置，个人 Agent 不能覆盖；跨组织不可见，纳入 RLS。
- **迁移影响**：additive + RLS 注册。
- **测试要求**：跨组织负向；策略禁止的包无法安装，即使个人已启用。
- **阻塞**：Task 7。

### D5 发布版本签名与 Digest 校验

- **已有实现**：安装前比对 `plugin.digest`，不一致即拒绝（`plugin-installs.ts:53-71`）；`CapabilityInstall` 保存 `version` 与来源。
- **架构依赖**：包内容 → digest 计算 → 版本不可变。
- **可选方案**：A. 仅内容 digest；B. digest + 平台签名；C. digest + 发布者密钥签名 + 透明日志。
- **推荐**：B 首期（平台对已审核版本签名），C 作为后续。A 无法证明「审核的就是发布的内容」。
- **数据模型影响**：`MarketplacePackageVersion` 增加 `contentDigest`、`signedAt`、`signature`。
- **API 影响**：`marketplace.packages.versions.verify`。
- **安全影响**：固定字符串版本号不能当 digest；签名密钥属平台密钥，走现有 Secret 管理。
- **迁移影响**：additive。
- **测试要求**：篡改内容后 digest 与签名均失败；版本不可变（UPDATE 被拒）。
- **阻塞**：Task 3、Task 6。

## 二、任务

### Task 0: V12.0 审计
- **Status**: `completed`
- **Acceptance**: AC-1 ~ AC-7 现状确认；G1–G9 已写入 spec。
- **Security boundary**: 只读审计，未改代码。

### Task 1: Manifest Schema
- **Status**: `pending`｜**Depends**: Task 0
- **Acceptance**: `MarketplaceManifestV1` strict schema；非法 Manifest 在提交前失败。
- **Tests**: `rule` T-1.1 未知字段被拒；`rule` T-1.2 缺失必填字段报字段路径；`rule` T-1.3 声明 capability 不等于授权（断言无副作用）。
- **Security**: Manifest 不携带任何凭据；能力声明只作为展示与审核输入。

### Task 2: Package / Version 管理
- **Status**: `blocked`（D1）｜**Depends**: Task 1
- **Acceptance**: `MarketplacePackage`、`MarketplacePackageVersion` 落库；版本不可变。
- **Tests**: `rule` T-2.1 版本 UPDATE 被拒；`rule` T-2.2 同版本重复发布冲突；`rule` T-2.3 `spaceId`/`organizationId` 隔离（RLS 负向）。
- **Security**: 发布者只能改自己的包；跨组织不可见。

### Task 3: 发布、审核与 Digest
- **Status**: `blocked`（D1/D3/D5）｜**Depends**: Task 2
- **Acceptance**: 提交 → 校验 → 依赖检查 → 扫描 → 审核 → 发布不可变版本；内容变化必须新版本。
- **Tests**: `rule` T-3.1 内容变化后旧 digest 失效；`rule` T-3.2 版本号不变但内容变化被拒；`rule` T-3.3 审核未通过不可发布。
- **Security**: 扫描器缺失时标「未扫描」而非通过；审核权限与其他管理员权限一致。

### Task 4: 市场搜索与详情
- **Status**: `blocked`（D2）｜**Depends**: Task 2
- **Acceptance**: 搜索、分类、详情、版本列表、依赖与权限清单展示。
- **Tests**: `rule` T-4.1 搜索不返回未发布版本；`rule` T-4.2 详情不泄露内部字段。
- **Security**: 公共索引内容视为不可信数据，不参与授权判断。

### Task 5: 依赖解析与安装
- **Status**: `pending`｜**Depends**: Task 2, Task 4
- **Acceptance**: 精确版本与兼容范围、冲突/缺失/下架检测；安装与启用分离；安装前展示权限。
- **Tests**: `rule` T-5.1 冲突依赖被拒并列出原因；`rule` T-5.2 安装不授予超出当前策略的权限；`rule` T-5.3 重复安装幂等。
- **Security**: 安装不产生 Tool/MCP/Computer 访问权；权限仍由 Workspace 策略判定。

### Task 6: 更新、卸载与版本锁定
- **Status**: `blocked`（D5）｜**Depends**: Task 5
- **Acceptance**: 更新展示权限变化；卸载前检查 Agent/Workflow/运行中任务引用。
- **Tests**: `rule` T-6.1 新版本新增权限时要求确认；`rule` T-6.2 被引用时卸载被拒；`rule` T-6.3 锁定版本后浮动升级被拒。
- **Security**: 不得静默破坏正在使用的业务流程。

### Task 7: 企业私有市场
- **Status**: `blocked`（D4）｜**Depends**: Task 2, Task 5
- **Acceptance**: 企业策略决定可用包、发布者与权限类别；策略优先于个人设置。
- **Tests**: `rule` T-7.1 策略禁止的包无法安装；`rule` T-7.2 跨组织策略不可见（RLS 负向）。
- **Security**: 企业管理员不能通过市场策略绕过平台安全策略。

### Task 8: 供应链安全与举报
- **Status**: `blocked`（D3）｜**Depends**: Task 3
- **Acceptance**: 漏洞报告独立状态与审计；下架立即阻断新安装，不静默删除已安装。
- **Tests**: `rule` T-8.1 下架后新安装被拒、已安装可查原因；`rule` T-8.2 举报状态迁移受服务端控制。
- **Security**: 下架不等于撤销已授予权限，需显式提示。

### Task 9: 评价、统计与发布者中心
- **Status**: `blocked`（D1）｜**Depends**: Task 4
- **Acceptance**: 安装量、评分、评论、发布者回复；评分需防刷。
- **Tests**: `rule` T-9.1 同一用户重复评分只计一次；`rule` T-9.2 统计不含未发布版本。
- **Security**: 评分数据不作为权限或排名授权的依据。

## 三、依赖图

```
Task 0 (已完成) → Task 1
                    ├─→ Task 2 ──[D1]───→ Task 3 ──[D3,D5]──→ Task 8
                    │        └─→ Task 4 ──[D2]──→ Task 5 → Task 6 ──[D5]
                    │                              └─→ Task 7 ──[D4]
                    └────────────────────────────────→ Task 9 ──[D1]
```

## 四、安全边界（全任务适用）

1. Marketplace 只负责发现、分发、审核与安装，不承担执行。
2. 安装与启用分离；安装不授予任何 Tool / MCP / Computer / 业务系统访问权。
3. 权限始终由 Workspace 当前策略与 `ToolManifest` 风险等级在运行时判定。
4. 版本不可变；内容变化必须新版本并重算 digest。
5. 固定版本号不得当 digest 使用。
6. 与 V12 复用同一 Package 发布机制，不新建第二条发布路径。

## 五、未提交说明

五个决策项（D1–D5）未确认前，Task 2/3/4/6/7/8/9 保持 `blocked`，不进入实现；Task 1 与 Task 5 可在确认后先行。本文档提交即视为「计划完整」，但不代表任何任务已完成。

## 六、决策记录（ADR）

- D1 Publisher、D2 公共索引、D4 企业私有市场：[adr-marketplace-publisher-and-index.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-marketplace-publisher-and-index.md)
- D3 静态安全扫描、D5 版本签名与 Digest：[adr-marketplace-supply-chain.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-marketplace-supply-chain.md)

本节与第一部分内容冲突时，以 ADR 为准。

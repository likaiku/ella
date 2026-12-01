# Enterprise Business Agent V9 - Product Requirements Document

## Overview
- **Summary**: 把现有通用 Agent 能力变成可服务企业具体岗位与业务流程的 Business Agent：业务档案（Business Profile）、业务能力目录与风险分级、业务模板、Workflow 编排、知识与连接器接入、多级人工审批、业务评估与运营指标。
- **Purpose**: 让「销售 / 客服 / 运营 / 财务 / 采购 / HR / 数据分析」这类岗位 Agent 以**受控、可审计、可评估**的方式落地，而不是给每个部门再写一套 Agent 系统或把全部配置塞进一个 JSON 字段。
- **Target Users**: 在 Space 内创建业务 Agent 的业务负责人；审批高风险操作的审批人；查看运行质量与运营指标的管理员。

## Goals
- 不新建第二套 Agent Runtime / Builder / Compiler / Release / Evaluation / Tool 权限体系：全部复用 V7 的 `BotDraft` / `BotRevision` / `preflightBotRevision` / publish-rollback 与现有 Tool Gate。
- Business Profile 是一等、版本化、严格校验的结构化对象，**不写进** `AgentBehaviorConfigV1` 的任意 JSON 字段。
- 业务风险等级由能力描述符（`ToolManifest.risk` + `effect`）确定性推导，**Agent 不能自行决定**。
- 复杂业务流程交给 V6 Workflow 执行；Agent 只负责理解、推理与建议。
- 高风险、财务与不可逆操作具备绑定「操作摘要 + 目标对象」的多级审批；创建者不能成为唯一审批人。
- 至少一个业务 Agent（客服）在真实业务入口完成可闭环：接收任务 → 访问授权知识与数据 → 经流程执行 → 写操作前鉴权 → 高风险审批 → 失败可追踪可恢复 → 结果可评估。
- 业务运营指标来自真实系统数据（`Run` / `UsageRecord` / `ExternalEffect` / `Ticket` / `ExternalConversation`），不以模型自评充当业务质量。

## Non-Goals
- 不重写 Pi Agent Runtime，不新增第二套 Agent Runtime、Job Queue、Authorization Engine、Tool Gate、Secret Broker 或 Approval 系统。
- 不新增第二套业务能力注册表：能力目录从现有 `ToolManifest`、`AgentSkill`、`McpServer` 描述符派生。
- 不在 Prompt 中放置长期有效的数据库凭证；不允许 Agent 直连生产数据库。
- 不把补偿描述成真正回滚外部系统已发生的事实。
- 不在 V9 内实现 V6 Workflow 执行器本身（属 V6 Task 3+），也不重开 V8 的人工接管（属 V8 Task 7）。
- 不在单个 PR 内同时铺开全部七个业务方向；首个闭环只做一个。

## Background & Context（V9.0 现状审计结论）

审计对象：`packages/db/prisma/schema.prisma`、`packages/contracts/src/bots`、`packages/contracts/src/skills`、`packages/adapter-kit/src/tool-manifest.ts`、`packages/adapters/src/runs/tools`、`packages/db/src/bots`、`packages/core/src/bots`、`apps/api/src/bots`、`packages/testkit/src/evals`、`docs/self-host-observability.md`。

结论：**V9 文档中约 65% 的组成部件已存在**，可直接复用；真正的缺口是「业务档案、业务风险目录、业务模板、策略引用落地、多级审批、业务指标聚合」。逐条重建会与 V7/V6/V8 重复。

### 已存在（复用，不重建）

| 文档概念 | 仓库现有实现 | 位置 |
|---|---|---|
| Bot Identity | `Bot`（`publishedRevisionId`/`publishedAt`、skills/mcp/memory/ticket 关系） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L1181-L1256) |
| Agent Revision | `BotRevision`（`revisionNumber`、`config Json`、`configDigest`、`status PUBLISHED/RETIRED`、`dependencyDigest`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L1282-L1307) |
| Draft / 发布状态 | `BotDraft`（`baseRevisionId`、`revisionCounter`、`compatibilityReport`、`status ACTIVE/CONFLICTED/ARCHIVED`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L1258-L1280) |
| 版本操作幂等 | `BotRevisionOperation`（`actorUserId`/`action`/`idempotencyKey`/`requestHash`/`result` + 复合唯一键） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L1309-L1324) |
| 配置 Schema（严格） | `AgentBehaviorConfigV1Schema`：metadata / instructions / model / capabilities / memory / knowledge / interaction / advanced / safety | [agent-behavior-config.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/agent-behavior-config.ts#L178-L189) |
| 角色 / 边界 / 任务规则 | `instructions.role`、`boundaries[]`、`taskRules[]`、`style` | [agent-behavior-config.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/agent-behavior-config.ts#L26-L33) |
| Knowledge References | `knowledge.spaceId` / `ragConfigId` / `contextStrategy`；`MemoryDocument`、`SpaceMemoryConfig` | [agent-behavior-config.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/agent-behavior-config.ts#L148-L152)、[schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2193-L2225) |
| Skill References | `capabilities.skills[]`（`skillId`/`version`/`source`/`enabled`）；`AgentSkill` + catalog DTO | [agent-behavior-config.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/agent-behavior-config.ts#L92-L127)、[agent-skills.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/skills/agent-skills.ts#L20-L42) |
| Tool / MCP References | `capabilities.builtinTools[]`、`capabilities.mcpServers[]`（含 `allowedTools` allowlist）；`McpServer` / `BotMcpServer` | [agent-behavior-config.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/agent-behavior-config.ts#L88-L141)、[schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2654) |
| 工具风险 / 副作用描述符 | `ToolManifest`：`risk` L0–L4、`effect`（15 种，含 `payment`/`message_send`/`external_write`）、`destinations`、`secretRequirements` | [tool-manifest.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapter-kit/src/tool-manifest.ts#L91-L117) |
| 工具授权门禁 | `gateToolCall` → `evaluateToolPolicy` → `authorizeToolCall`；审批绑定 manifest digest / requestHash / destination | [run-tool-gate.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/tools/run-tool-gate.ts#L94-L283)、[tool-policy.ts](file:///Users/likai/Desktop/Ella/ella/packages/adapters/src/runs/tools/tool-policy.ts#L77-L125) |
| 审批规则 | `ActionApprovalRule`（`effect`/`matchKind`/`matchValue`）、`UserActionApprovalRule`、`ActionAutoReviewPreference` | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L638-L667) |
| 审批记录 | `ExternalEffect`（`status`、`approvedByUserId`、`expiresAt`、`approvalManifestDigest`、`approvalRequestHash`、`approvalDestination`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L1831-L1868) |
| 编译 / 依赖检查 | `preflightBotRevision`：解析 skill/mcp/computer/space 引用，无网络调用；产出 `compatibilityReport` | [bot-revision-preflight.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/bots/bot-revision-preflight.ts#L73-L110) |
| 发布 / 回滚契约 | `BotDraftUpdateInput`、`BotPublishInput`、`BotRollbackInput`、`BotPublishResult` | [bot-revisions.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/bot-revisions.ts#L47-L92) |
| 业务模板机制 | `BotTemplate`（strict；metadata/instructions/skills/routines/apps；安装后暂停）与 `BOT_TEMPLATES` 目录 | [bot-template.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/bot-template.ts#L19-L54)、[bot-templates.ts](file:///Users/likai/Desktop/Ella/ella/packages/core/src/bots/bot-templates.ts#L9) |
| 工单（客服场景） | `Ticket` / `TicketComment`（`assigneeBotId`、`createdByBotId`、`status`、`number`、`boardId`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L3090-L3135) |
| 外部渠道会话 | `ExternalConversation` / `ExternalMessage` / `MessagingInstallation` / `MessagingOutbound` | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2844-L3048) |
| Workflow 持久层 | `WorkflowDefinition`/`WorkflowVersion`/`WorkflowExecution`/`WorkflowNodeExecution`/`WorkflowNodeAttempt`/`WorkflowApproval`/`WorkflowExecutionEvent`（V6 Task 1–2 已落地；执行器与 API 未实现） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L3609-L3785)、[workflow-definition.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/workflows/workflow-definition.ts) |
| 评估 harness | `TrialResult`、`report`、`dashboard`、`judge`（reviewed rubric，非关键词评分） | `packages/testkit/src/evals/{report,dashboard,judge,grading}.ts` |
| 成本 / 用量 | `UsageRecord`（`runId`、`botId`、`inputTokens`/`outputTokens`/`cache*`/`costUsd`） | [schema.prisma](file:///Users/likai/Desktop/Ella/ella/packages/db/prisma/schema.prisma#L2563-L2595) |
| 指标来源清单 | 质量 / 成本 / 延迟 / 失败 / 审批字段来源表 | [self-host-observability.md](file:///Users/likai/Desktop/Ella/ella/docs/self-host-observability.md#L133-L153) |
| 租户隔离 | `ROW_SECURITY_MODELS` | [row-security.ts](file:///Users/likai/Desktop/Ella/ella/packages/db/src/database/row-security.ts) |

### 缺失（V9 必须实现）

- **G1 业务档案无版本化模型**：业务角色目前只能塞进 `instructions.role` 自由文本；没有结构化的 `objectives` / `responsibilities` / `constraints` / `escalationRules` / `responsePolicy`，也没有不可变版本与 digest。
- **G2 无业务能力目录与业务风险等级**：`ToolManifest.risk` 是技术分级（L0–L4），文档要求的 `READ_ONLY` / `LOW_RISK_WRITE` / `HIGH_RISK_WRITE` / `FINANCIAL` / `EXTERNAL_COMMUNICATION` 无确定性映射，也没有「按 Workspace 范围内的能力清单」查询。
- **G3 无业务模板**：`BOT_TEMPLATES` 现有条目都是通用助理，没有 `businessDomain`、受控动作列表、高风险动作列表、默认审批策略与渠道入口。
- **G4 Workflow 不可触发**：V6 只完成了 Definition Schema 与持久层，没有执行器与 API（V6 Task 3+ 因 OQ-1 未批准而阻塞），因此业务 Agent 无法把复杂流程交给 Workflow 执行。
- **G5 Policy References 是空壳**：`preflightBotRevision` 对 `approvalProfile` / `networkProfile` / `memoryPolicy` / `ragConfig` / `voice` 恒返回 `null`，而 `validateAgentBehaviorConfigResources` 把 `null` 判为 `blocked`（[agent-behavior-config.ts](file:///Users/likai/Desktop/Ella/ella/packages/contracts/src/bots/agent-behavior-config.ts#L828-L835)）。**任何设置这些引用的 Bot 目前都无法发布**。
- **G6 只有单审批人**：`ExternalEffect` 无 `requiredApprovals`、无多审批人记录表，无法表达文档 §8 的「双人/分级审批」，也无法强制「创建者不能作为唯一审批者」。
- **G7 业务运营指标无聚合**：`UsageRecord` 有每 Run 成本/Token，但没有任务完成率、人工接管率、审批等待时长、首次响应时间的查询能力；也没有业务 Agent 的质量评估配置。
- **G8 无业务场景测试集**：错误输入、不完整信息、越权访问、Prompt Injection、工具参数篡改、重复提交、外部系统失败、审批绕过、人工接管、业务数据不一致均无对应用例。

### 复用映射（文档对象 → 采用方案）

| 文档对象 | 采用方案 | 是否新增模型 |
|---|---|---|
| Bot Identity | `Bot` | 否 |
| Agent Revision | `BotDraft` / `BotRevision`（复用 V7 Builder / Compiler / Publish / Rollback） | 否 |
| Business Profile | 新增 `BusinessProfile` + `BusinessProfileVersion`（不可变、digest、严格 Schema）；**不写入** `AgentBehaviorConfigV1` | **是** |
| Knowledge References | `AgentBehaviorConfigV1.knowledge`（`spaceId` / `contextStrategy`） | 否 |
| Skill References | `capabilities.skills[]` | 否 |
| Tool / MCP References | `capabilities.builtinTools[]` + `capabilities.mcpServers[]` | 否 |
| Workflow References | 新增 `BusinessAgentWorkflow`（引用已发布 `WorkflowVersion`） | **是** |
| Policy References | `safety.approvalProfileRef` → 新增 `BusinessApprovalPolicy`；动作级继续用 `ActionApprovalRule` | **是** |
| Evaluation Profile | 新增 `BusinessEvaluationProfile`（引用 eval suite + rubric 版本，复用 testkit） | **是** |
| Business Capability Catalog | 不建注册表：从 `ToolManifest` + `AgentSkill` + `McpServer` 描述符派生，风险由纯函数映射 | 否 |
| Business Process Integration | V6 Workflow（依赖 V6 Task 3+） | 否 |
| Human-in-the-loop | 扩展 `ExternalEffect` + 新增 `ExternalEffectApproval`（多审批人） | **是** |
| 运营指标 | 只读聚合 `Run` / `UsageRecord` / `ExternalEffect` / `Ticket` / `ExternalConversation` | 否 |

## Functional Requirements

- **FR-1 Business Profile Schema**：在 `packages/contracts` 定义 `BusinessProfileV1`（strict）：`schemaVersion: 1`、`businessDomain`、`role`、`objectives[]`、`responsibilities[]`、`constraints[]`、`escalationRules[]`（`condition` + `target: HUMAN | WORKFLOW | SUPERVISOR`）、`responsePolicy`（`language?` / `tone?` / `requireSources?`）。解析函数拒绝未知字段、拒绝含凭证形态键名的内容、限制条数与长度。
- **FR-2 Business Profile 版本化持久化**：`BusinessProfile`（每个 Bot 至多一个）+ `BusinessProfileVersion`（不可变、`versionNumber`、`profile Json`、`digest`、`status`）。JSON 列读写经 `readJsonColumn`，关键值 `reject`。所有表含 `spaceId` 并注册 RLS。
- **FR-3 Business Profile 渲染**：纯函数（`*.prompt.ts`）把已发布 profile 渲染为确定性的指令片段，供 Run 构建时注入；渲染结果只含 profile 字段，不含 Secret。
- **FR-4 Business Capability Catalog**：新增纯函数 `businessRiskFor(manifest)`，按 `effect` + `risk` 确定性映射为 `READ_ONLY` / `LOW_RISK_WRITE` / `HIGH_RISK_WRITE` / `FINANCIAL` / `EXTERNAL_COMMUNICATION`；`effect: "unknown"` 必须 fail closed 为 `HIGH_RISK_WRITE`。新增查询 RPC 返回当前 Space 可用能力的名称、领域、输入/输出 Schema 引用、风险等级、所需权限、是否有副作用、是否需审批、可用 Workspace 范围。风险来源只能是描述符。
- **FR-5 业务模板**：在 `packages/core/src/business/` 新增业务域目录与业务模板（首个：客服）。模板在 `BotTemplate` 上 additive 扩展可选 `business` 段（`businessDomain`、`profile` 默认值、`controlledActions[]`、`highRiskActions[]`、`approvalPolicy`、`workflowKeys[]`）。模板创建产生 Bot + 草稿 + Business Profile 草稿，**不自动发布**；发布仍走 V7。
- **FR-6 Workflow References**：新增 `BusinessAgentWorkflow`（`spaceId`、`botId`、`workflowDefinitionId`、`workflowVersionId`、`enabled`）；只允许引用已发布 `WorkflowVersion`。业务 Agent 触发流程视为一次能力调用，其风险取该已发布 Definition 中 TOOL 节点的最高业务风险（确定性计算，非 Agent 决定）。
- **FR-7 编译与依赖检查**：`preflightBotRevision` 增加业务检查：Business Profile 存在且可解析、引用的 `BusinessProfileVersion` 属于同一 Space、Workflow 引用指向已发布版本、`approvalProfileRef` 可解析。任一不满足即 `blocked`，不允许发布。
- **FR-8 Policy References 落地**：新增 `BusinessApprovalPolicy`（`spaceId` 唯一 + `version` + 严格 Schema 的 `approvalModes`：每个业务风险等级映射 `AUTO | SINGLE | DUAL`）。`preflightBotRevision` 解析 `approvalProfile` 引用到该表，消除 G5 中该引用的恒 `blocked`。
- **FR-9 多级审批**：`ExternalEffect` additive 增加 `requiredApprovals Int @default(1)` 与 `approvalSummary String?`（人类可读操作摘要）；新增 `ExternalEffectApproval`（`spaceId`、`effectId`、`approverUserId`、`decision APPROVE|REJECT`、`comment`、`createdAt`，唯一 `(effectId, approverUserId)`）。审批通过条件：去重审批人数达到 `requiredApprovals` 且无 REJECT；`requiredApprovals > 1` 时请求发起人不能计入。审批绑定目标对象：沿用 `approvalDestination` + `approvalRequestHash` + `approvalManifestDigest`，并新增 `approvalSummary`。
- **FR-10 业务知识访问**：业务 Agent 的知识只能来自 `knowledge.spaceId` 与已授权连接器；查询结果按最小必要原则投影后再进入模型上下文；不在 Prompt 或配置中存放长期数据库凭证。缺失授权时显式降级，不静默扩大范围。
- **FR-11 Evaluation Profile**：新增 `BusinessEvaluationProfile`（`spaceId`、`botId`、`suiteId`、`rubricVersion`、`enabled`）。评估通过现有 testkit harness（reviewed rubric + LLM judge），judge 错误计为未合格而非通过；judge 调用保持 opt-in 与 provider-neutral。
- **FR-12 运营指标**：新增只读 RPC `business.metrics`，从真实数据聚合：调用量（`Run`）、任务完成率（`Ticket` + `Run` 终态）、人工接管率（`ExternalConversation`，V8 落地后）、平均处理时长与首次响应时间（`Run` 时间戳 / `UsageRecord`）、失败率、工具调用成功率（`ExternalEffect`）、审批等待时长（`ExternalEffect.createdAt → approvedAt`）、每任务成本（`UsageRecord.costUsd`）、满意度（仅在存在明确数据源时返回，否则显式标注不可用）。
- **FR-13 业务场景测试集**：覆盖文档 §11 全部条目：错误输入、不完整信息、越权访问、Prompt Injection、工具参数篡改、重复提交、外部系统失败、审批绕过、人工接管、业务数据不一致。

## Non-Functional Requirements
- **NFR-1 Reuse**：不新增第二套 Agent Runtime / Builder / Compiler / Release / Evaluation / Tool Gate / Approval 系统；所有 Agent 执行仍走 `Task → Run → Attempt`。
- **NFR-2 Isolation**：所有新增表显式含 `spaceId` 并注册 `ROW_SECURITY_MODELS`；子表以复合外键 `(parentId, spaceId)` 防跨 Space 挂载；有 PostgreSQL 负向测试。
- **NFR-3 Risk Provenance**：业务风险等级只来自能力描述符与 `BusinessApprovalPolicy`，不得来自 Business Profile、Prompt 或 Agent 输出。
- **NFR-4 Secrets**：Secret / Token / Credential 不进入 Profile、Revision、Run、Event、日志或前端状态；新增 sealed 列若名含 `cipher` 必须登记 `packages/adapters/src/secrets/secret-holder-columns.json`。
- **NFR-5 Compatibility**：迁移 additive 且 previous-release-safe；删列首行 `-- deferred`；不新增命中 `no-hand-rolled-leases` 的 `lease` / `claim` / `attempt` / `fence` 列（版本号用 `versionNumber`）。
- **NFR-6 Determinism**：风险映射、Profile 渲染、digest 计算均为纯函数，可用独立手算 fixture 断言。
- **NFR-7 No Polling**：客户端不轮询；写入提交后经既有 realtime fanout 发无内容窄信号，客户端按既有授权 RPC 重读。
- **NFR-8 Observability**：业务指标只读聚合，不新增遥测管线；不把模型自评当作业务质量指标。

## Constraints
- **Technical**：`pnpm checks` 必须通过（含 `import-boundaries`、`no-vendor-names-outside-adapters`、`no-hand-rolled-leases`、`folder-size`、`max-file-lines`、`core-topic-folders`）；格式化用 Biome；JSON 列一律 `readJsonColumn`。
- **Dependencies**：V9.4 Workflow 执行依赖 V6 Task 3+（当前 `blocked`）；V9 模板发布依赖 V7 publish（已可用）；客服渠道入口依赖 V8 Task 2/7（当前 `blocked`）。未满足依赖时对应任务标记 `blocked`，不预先造平行实现。
- **Working Tree**：不触碰未提交的 V7 Agent 改动与无关 BEUI/UI 改动；不暂存无关文件；不提交。
- **Docs**：不编辑 `CHANGELOG.md`；不在 feature PR 里运行 `intl:extract`。

## Assumptions
- 首个闭环场景为**客服**：仓库已有 `Ticket` / `TicketComment` / `ExternalConversation` / `ExternalMessage`，无需新建业务对象即可形成闭环；销售场景依赖 CRM 连接器，首期无法离线验证（见 OQ-1）。
- `Ticket` 可承载「工单分类 → 查询 → 回复草稿 → 创建/更新工单」的客服主流程，无需新建工单模型。
- V6 Workflow 在执行器未落地前，业务 Agent 仍可单独工作；Workflow 引用在 `preflight` 中标记为 `requires_review` 而非阻塞（除非模板显式要求）。

## Decisions（2026-12-01 已决策）

依据用户 V8/V9/V6/Remote Execution 架构决策记录与 [adr-business-agent-v9.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-business-agent-v9.md)：
- **D-003（原 OQ-1，已决策）**：首个业务闭环选 **AI 客服**。第一阶段实现 FAQ、产品资料查询、Mock 订单查询、售后政策检索、Agent 回复、风险识别、人工接管、满意度评价、会话统计。第一阶段**不执行**真实退款、扣款、发货与订单修改。
- **D-004（原 OQ-2，已决策）**：审批人来源**复用 Workspace / Space 成员体系**，支持指定用户、指定角色、资源负责人。审批必须绑定明确的操作对象与参数；审批结果**不替代**运行时权限检查。
- **D-005（原 OQ-3，已决策）**：Workflow 触发器分三阶段——第一阶段 `MANUAL` + `API`，第二阶段 `WEBHOOK`，第三阶段 `SCHEDULED`；所有 Trigger 共用同一 Workflow Run 入口。
- **D-006（原 OQ-4，已决策）**：满意度以**用户主动提交的评价**为主要数据来源：1–5 星、是否解决问题、文字反馈、评价来源、提交时间。业务处理时长、转人工率、解决率作为辅助指标。模型自评不得计入真实用户满意度。

## Acceptance Criteria
- **AC-1 业务入口闭环**：至少一个业务 Agent（客服）能从真实业务入口（工单或渠道会话）接收任务并完成一次可观察的闭环。
- **AC-2 授权知识与数据访问**：业务 Agent 只能读取当前调用者有权的知识与连接器数据；越权负向测试通过。
- **AC-3 Workflow 执行**：业务 Agent 能触发已发布的 Workflow 并恢复；失败可追踪（依赖 V6 Task 3+）。
- **AC-4 写操作前鉴权**：任何有副作用的业务能力在执行前完成 `authorizeToolCall`；越权调用不产生 `ExternalEffect`。
- **AC-5 高风险审批**：`HIGH_RISK_WRITE` / `FINANCIAL` / `EXTERNAL_COMMUNICATION` 按 `BusinessApprovalPolicy` 进入 SINGLE 或 DUAL 审批；`DUAL` 下请求发起人不计入；审批绑定操作摘要与目标对象；绕过审批的负向测试被拒。
- **AC-6 失败可追踪可恢复**：失败节点/动作有错误码与可重试语义；外部副作用不因重试重复发生。
- **AC-7 结果可评估**：业务评估经 reviewed rubric + LLM judge；judge 失败不算通过。
- **AC-8 无第二套体系**：不新增 Agent Runtime、Tool 权限体系、审批系统、队列或凭证系统（以 `pnpm checks` 与代码审查为证）。

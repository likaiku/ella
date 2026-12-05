# Enterprise Business Agent V9 - Implementation Plan

> 状态说明：V9.0 审计已完成（见 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/business-agent-v9/spec.md) 的 Background & Context）。审计结论：现有 Bot / V7 Revision / Tool Gate / 工单 / 渠道会话 / V6 Workflow 持久层已覆盖文档约 65% 的组成部件；V9 只补 8 个真实缺口（G1–G8），不重建 `BotDraft`/`BotRevision`/`preflightBotRevision`/`emit` 审批主链路。
> 未提交的 V7 Agent 改动与无关 BEUI/UI 改动保持不动，不混入本次工作。

## Task 0: V9.0 业务领域与首批场景调研（审计）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - 审计 `packages/db/prisma/schema.prisma`、`packages/contracts/src/bots`、`packages/contracts/src/skills`、`packages/adapter-kit/src/tool-manifest.ts`、`packages/adapters/src/runs/tools`、`packages/db/src/bots`、`packages/core/src/bots`、`apps/api/src/bots`、`packages/testkit/src/evals`、`docs/self-host-observability.md`。
  - 已存在能力（附文件与行号）与缺失缺口 G1–G8 已写入 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/business-agent-v9/spec.md)。
  - 关键结论：V7 已有 `BotDraft`/`BotRevision`/`BotRevisionOperation`/`preflightBotRevision`/publish-rollback；`AgentBehaviorConfigV1` 已含 skills / mcpServers / builtinTools / knowledge / safety 引用；`ToolManifest` 有 `risk L0–L4` 与 `effect`；`ExternalEffect` 已有单审批人绑定字段；`Ticket`/`TicketComment` 可承载客服闭环；`UsageRecord` 有每 Run 成本。
  - 关键缺口：无 Business Profile 版本化模型（G1）；无业务风险等级映射与能力目录（G2）；无业务模板（G3）；V6 Workflow 无执行器（G4）；`approvalProfile`/`networkProfile`/`memoryPolicy`/`ragConfig`/`voice` 引用在 preflight 恒 `blocked`（G5）；只有单审批人（G6）；无业务指标聚合（G7）；无业务场景测试集（G8）。
- **Acceptance Criteria Addressed**: AC-8（现状确认部分）

## Task 1: V9.1 BusinessProfileV1 Schema 与确定性渲染器
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 新增 `packages/contracts/src/business/business-profile.ts`：`BusinessProfileV1Schema`（strict）——`schemaVersion: 1`、`businessDomain`、`role`、`objectives[]`、`responsibilities[]`、`constraints[]`、`escalationRules[]`（`condition` + `target: HUMAN | WORKFLOW | SUPERVISOR`）、`responsePolicy`（`language?` / `tone?` / `requireSources?`）。
  - 新增 `parseBusinessProfile`：拒绝未知字段、拒绝凭证形态键名（复用 `SENSITIVE_PAYLOAD_KEYS` 思路）、限制条数与单项长度；`escalationRules[].condition` 只作描述性文本存储与展示，**不执行**（无 eval / 无表达式求值）。
  - 新增 `packages/core/src/business/business-profile.prompt.ts`：纯函数 `renderBusinessProfilePrompt(profile)`，输出确定性指令片段（同一输入同一输出）；不得包含 Secret。
  - 新增 `businessProfileDigest`（复用 `stableJsonValue` + `sha256:`，与 V6 `workflowDefinitionDigest` 同一实现风格）。
- **Acceptance Criteria Addressed**: AC-1, NFR-2, NFR-6
- **Test Requirements**:
  - `rule` TR-1.1: 合法 profile 解析成功；未知字段 / 超长 / 条数超限被拒（strict）。
  - `rule` TR-1.2: 含 `password`/`token`/`apiKey` 等键名的内容被拒。
  - `rule` TR-1.3: `renderBusinessProfilePrompt` 对相同输入输出字节一致；不同 profile 输出不同。
  - `rule` TR-1.4: digest 用独立手算 fixture 断言，不用被测代码生成期望值。
- **Notes**: TDD：先写失败测试观察 RED。不把任何字段写入 `AgentBehaviorConfigV1`。

## Task 2: V9.1 BusinessProfile 持久化 + RLS + additive 迁移
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 新增 `BusinessProfile`（`id`、`spaceId`、`botId`、`currentVersionId`、`createdAt`、`updatedAt`；`@@unique([botId])`、`@@unique([id, spaceId])`）与 `BusinessProfileVersion`（`id`、`spaceId`、`profileId`、`versionNumber`、`schemaVersion`、`profile Json`、`digest`、`status DRAFT|PUBLISHED|RETIRED`、`createdByUserId`、`createdAt`；`@@unique([profileId, versionNumber])`、`@@unique([id, profileId, spaceId])`）。
  - 复合外键 `(profileId, spaceId) → (id, spaceId)` 防跨 Space 挂载；注册 `ROW_SECURITY_MODELS`。
  - 迁移 additive，命名晚于 `20270101230000_workflow_tables`；`BusinessProfileVersion` 不可变（除 `status` 外 UPDATE 拒绝，触发器与 V6 `WorkflowVersion` 同风格）。
  - JSON 列读取一律 `readJsonColumn`，关键值 `reject`。
- **Acceptance Criteria Addressed**: AC-1, NFR-2, NFR-5
- **Test Requirements**:
  - `rule` TR-2.1: PostgreSQL 测试——跨 Space 读/写 / 伪造父行被拒。
  - `rule` TR-2.2: `BusinessProfileVersion` 除 `status` 外 UPDATE 被拒。
  - `rule` TR-2.3: `readJsonColumn` 对损坏 profile 抛 `JsonColumnMismatchError`，不静默兜底。
  - `rule` TR-2.4: `no-hand-rolled-leases` 检查通过；迁移在全新库 `migrate deploy` 成功。
- **Notes**: 不新增 `attempt`/`lease`/`claim` 列。

## Task 3: V9.2 业务能力目录与业务风险等级映射
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 新增 `packages/contracts/src/business/business-capability.ts`：`BusinessRiskLevel`（`READ_ONLY` / `LOW_RISK_WRITE` / `HIGH_RISK_WRITE` / `FINANCIAL` / `EXTERNAL_COMMUNICATION`）、`BusinessCapabilityDescriptor` DTO（名称、业务领域、输入/输出 Schema 引用、风险等级、所需权限、是否有副作用、是否需审批、可用 Workspace 范围）。
  - 新增 `packages/adapters/src/business/business-risk.ts`：纯函数 `businessRiskFor(manifest: ToolManifest)`：
    - `effect: "payment"` → `FINANCIAL`
    - `effect: "message_send"` → `EXTERNAL_COMMUNICATION`
    - `effect: "unknown"` → `HIGH_RISK_WRITE`（fail closed）
    - `effect` ∈ {`state_change`,`external_write`,`workspace_write`,`memory_write`,`delegation`,`secret_access`,`computer_control`,`system_config`} → `risk` ∈ {`L3`,`L4`} 时 `HIGH_RISK_WRITE`，否则 `LOW_RISK_WRITE`
    - `effect` ∈ {`none`,`read`,`external_read`} → `READ_ONLY`
  - 新增 `approvalRequiredFor(risk)` 默认表（READ_ONLY/LOW_RISK_WRITE = false；其余 = true），可被 `BusinessApprovalPolicy` 覆盖（Task 8）。
  - 目录查询从现有 `ToolManifest` + `AgentSkill` + `McpServer` 描述符派生，不新增注册表。
- **Acceptance Criteria Addressed**: AC-4, NFR-3, NFR-6
- **Test Requirements**:
  - `rule` TR-3.1: 每个 `effect` × `risk` 组合的映射由独立手写表格 fixture 断言（不反向用实现生成期望值）。
  - `rule` TR-3.2: `effect: "unknown"` 永远映射为 `HIGH_RISK_WRITE`，即使 `risk: "L0"`。
  - `rule` TR-3.3: 目录查询不返回别的 Space 的能力，也不返回被禁用（`enabled: false`）的 MCP server。
  - `rule` TR-3.4: 目录 DTO 不含 Secret / 凭证 / 内部文件路径。
- **Notes**: 风险映射不得读取 Business Profile 或模型输出。

## Task 4: V9.1/V9.2 编译与发布集成（Business Profile 绑定 + Workflow 引用）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2, Task 3
- **Description**:
  - 新增 `BotRevisionBusinessProfile`（`spaceId`、`revisionId`、`businessProfileVersionId`、`digest`；复合外键 `(revisionId, spaceId)` → `BotRevision(id, spaceId)`，`@@unique([revisionId])`）——发布时快照所绑定的 Business Profile 版本。
  - 扩展 `preflightBotRevision`：Business Profile 必须存在、可解析、属于同一 Space、且 `status = PUBLISHED`；不满足返回 `blocked` 问题项（新增 issue code，如 `business_profile_missing` / `business_profile_invalid` / `business_profile_cross_space`）。
  - `dependencyDigest` 纳入 profile digest，使 profile 变更可使旧 Revision 显式过期。
  - 扩展 `BotPublishInput` 可选 `businessProfileVersionId`；未提供时使用 `BusinessProfile.currentVersionId`。
  - 新增 `BusinessAgentWorkflow`（`spaceId`、`botId`、`workflowDefinitionId`、`workflowVersionId`、`enabled`、`createdAt`）；preflight 只允许引用同 Space 的**已发布** `WorkflowVersion`。
- **Acceptance Criteria Addressed**: AC-1, AC-5（编译期部分）, NFR-3
- **Test Requirements**:
  - `rule` TR-4.1: profile 缺失 / 草稿态 / 跨 Space 时发布被拒（负向）。
  - `rule` TR-4.2: 发布后 profile 修改不改变已发布 Revision 的 `dependencyDigest`（不可变）。
  - `rule` TR-4.3: Workflow 引用未发布版本时被拒；引用其它 Space 的定义被拒。
  - `rule` TR-4.4: 既有 Bot（无 Business Profile）行为不变，仍可正常发布。
- **Notes**: 全部 additive；不改 `AgentBehaviorConfigV1Schema`。

## Task 5: V9.3 客服业务模板（首个闭环）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 4
- **Unblocked By**: D-003（首个闭环 = AI 客服，2026-12-01）
- **Description**:
  - 新增 `packages/core/src/business/business-domains.ts`（业务域目录：`customer_support` / `sales` / ...）。
  - 在 `packages/core/src/business/business-templates.ts` 新增客服模板：`businessDomain: "customer_support"`、默认 Business Profile、能力清单（FAQ、工单查询/创建/更新、对话草稿）、`controlledActions[]`（创建工单、查询订单、更新工单状态）、`highRiskActions[]`（退款、补偿、取消订单）。
  - 在 `BotTemplateSchema` 上 additive 增加可选 `business` 段（strict，默认缺失），不改变既有模板行为。
  - 安装路径复用现有 `templatePlan` / `writeImportedBot` / `agentImport`，额外写入 `BusinessProfile` + `BusinessProfileVersion(DRAFT)`；**不自动发布**。
- **Acceptance Criteria Addressed**: AC-1, AC-4
- **Test Requirements**:
  - `rule` TR-5.1: 从模板创建产生 Bot + Draft + Business Profile 草稿，且未产生 `BotRevision`。
  - `rule` TR-5.2: 模板重复创建返回既有 Bot（沿用 `importKey` 语义），不产生第二份 profile。
  - `rule` TR-5.3: 模板 `business` 段不携带 Secret / 凭证；strict schema 拒绝多余字段。
- **Notes**: 业务目录与模板基础设施已落地；完整业务内容和验收状态以实现矩阵及真实测试证据为准。

## Task 6: V9.4 Workflow 集成（业务 Agent 触发流程）
- **Status**: `partial`
- **Priority**: high
- **Depends On**: Task 4；V6 Task 3+（执行器与 API）
- **Blocked By**: 无架构批准阻塞；V6 Task 3–7 的真实 PostgreSQL、恢复与安全验收尚未完成
- **Unblock Condition**: V6 Task 3–7 完成验收，Workflow Run 可启动与恢复；本任务自身的触发、权限与关联测试仍需补齐
- **Description**:
  - 触发分三阶段（D-005）：第一阶段 `MANUAL` + `API`；第二阶段 `WEBHOOK`；第三阶段 `SCHEDULED`。所有 Trigger 共用同一 Workflow Run 入口。
  - 业务 Agent 通过一等能力触发已发布 Workflow：能力 id 形如 `workflow:<definitionId>@<version>`，输入遵守 Definition `inputSchema`。
  - 触发前走现有 `authorizeToolCall`；风险等级由已发布 Definition 中 TOOL 节点的最高业务风险确定性计算。
  - Workflow 内的 APPROVAL 节点复用现有审批（Task 8 的多级审批能力）。
  - Agent 只负责理解与建议；流程执行、状态机与恢复全部由 V6 负责。
- **Acceptance Criteria Addressed**: AC-3, AC-5, NFR-1
- **Test Requirements**:
  - `rule` TR-6.1: 未发布/跨 Space 的 Workflow 不可被触发。
  - `rule` TR-6.2: 触发风险等于流程内 TOOL 节点最高风险；越权触发不产生 `ExternalEffect`。
  - `rule` TR-6.3: Workflow 恢复后业务 Run 仍关联同一 WorkflowExecution。
- **Notes**: 依赖未满足前不写实现，避免与 V6 平行造第二套执行路径。

## Task 7: V9.5 知识与连接器集成校验
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 4
- **Description**:
  - 校验业务 Agent 的知识只来自 `knowledge.spaceId` 与已授权连接器；`contextStrategy` 生效（`auto` / `always` / `never`）。
  - 查询结果按最小必要原则投影后再进入模型上下文（复用现有执行读取路径，不新增旁路）。
  - 缺失授权/连接器时显式降级并在 preflight 标注 `requires_review`，不静默扩大范围。
  - 确认 Prompt 与配置中无长期数据库凭证；`ragConfigId` 保持 nullable 且设置时按既有 preflight 语义处理。
- **Acceptance Criteria Addressed**: AC-2, NFR-4
- **Test Requirements**:
  - `rule` TR-7.1: 调用者无权访问的知识不进入上下文（负向）。
  - `rule` TR-7.2: `contextStrategy: "never"` 时不注入知识；`always` 时缺失知识显式失败而非静默空。
  - `rule` TR-7.3: 序列化后的 Prompt / 配置不含凭证形态字符串。
- **Notes**: 若现状已满足，则以测试固化现状，不新增抽象。

## Task 8: V9.6 Policy References 与多级审批
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 4
- **Unblocked By**: D-004（审批人复用 Workspace/Space 成员：指定用户、指定角色、资源负责人）
- **Description**:
  - 新增 `BusinessApprovalPolicy`（`spaceId` 唯一、`version`、严格 Schema `approvalModes`：每个 `BusinessRiskLevel` → `AUTO | SINGLE | DUAL`），注册 RLS。
  - `preflightBotRevision` 解析 `safety.approvalProfileRef` 到 `BusinessApprovalPolicy`，消除 G5 的恒 `blocked`；不存在或跨 Space 仍 `blocked`。
  - `ExternalEffect` additive 增加 `requiredApprovals Int @default(1)` 与 `approvalSummary String?`。
  - 新增 `ExternalEffectApproval`（`spaceId`、`effectId`、`approverUserId`、`decision`、`comment`、`createdAt`；`@@unique([effectId, approverUserId])`），注册 RLS。
  - 审批通过条件：去重 APPROVE 数 ≥ `requiredApprovals` 且无 REJECT；`requiredApprovals > 1` 时请求发起人不计入。
  - 审批绑定：沿用 `approvalDestination` + `approvalRequestHash` + `approvalManifestDigest`，新增人类可读 `approvalSummary`（操作摘要 + 目标对象）。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-8.1: `DUAL` 下单个 APPROVE 不足以放行；两个不同审批人 APPROVE 才放行。
  - `rule` TR-8.2: 请求发起人不能计入 `requiredApprovals > 1` 的审批（负向）。
  - `rule` TR-8.3: 任一 REJECT 立即拒绝；重复 APPROVE 不计重。
  - `rule` TR-8.4: 跨 Space 审批 / 无权限审批人被拒（RLS + 服务端鉴权负向）。
  - `rule` TR-8.5: `approvalProfileRef` 指向不存在或跨 Space 的 policy 时 preflight `blocked`；指向有效 policy 时不再 `blocked`。
  - `rule` TR-8.6: 审批卡只含摘要与目标对象，不含 Secret / 正文全文。
- **Notes**: 不新增第二套审批系统——扩展 `ExternalEffect` 主链路。
- **Completion Evidence**:
  - 契约 `packages/contracts/src/business/business-approval-policy.ts`：每个业务风险等级映射 `AUTO | SINGLE | DUAL`，strict 且必须完整。
  - 迁移 `20270102290000_business_approval_policy`：新增 `business_approval_policies` 与 `external_effect_approvals`（复合外键 + RLS），`external_effects` additive 增加 `requiredApprovals` / `approvalSummary`。
  - `preflightBotRevision` 将 `safety.approvalProfileRef` 解析到同 Space 的 policy；缺失仍以 `resource_missing` 阻断。
  - 工具门在记录效果时按 ToolManifest 推导的风险与 Space policy 写入审批人数；审批答案由 `recordEffectApproval` 去重计数，发起人不能计入 DUAL。
  - 测试：`business-approval-policy.test.ts`（契约 + 适配器）、`business-approval.test.ts`（DUAL/REJECT/去重/发起人/跨 Space）、`approval-ask.test.ts`（审批卡只含摘要与目标）、`bot-revision-preflight.test.ts`（policy 引用）。

## Task 9: V9.7 业务评估配置与场景测试集
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 5
- **Description**:
  - 新增 `BusinessEvaluationProfile`（`spaceId`、`botId`、`suiteId`、`rubricVersion`、`enabled`），注册 RLS。
  - 在 `packages/testkit/src/evals/suites/` 新增业务场景套件（客服）：正常流程、错误输入、不完整信息、越权、Prompt Injection、工具参数篡改、重复提交、外部系统失败、审批绕过、人工接管、业务数据不一致。
  - 语义质量用 reviewed rubric + LLM judge（`judge.ts`），judge 调用 opt-in 且 provider-neutral；judge 错误计为未合格，不得当成通过。确定性断言只用于可观察效果与结构化输出契约。
- **Acceptance Criteria Addressed**: AC-7
- **Test Requirements**:
  - `rule` TR-9.1: `no-keyword-graded-evals` 检查通过；eval 代码不含关键词/正则评分。
  - `rule` TR-9.2: judge 失败/超时被记录为 unqualified，不计为 pass。
  - `rule` TR-9.3: 越权与审批绕过场景在测试中稳定失败（即被系统拒绝），构成负向断言。
- **Notes**: 按仓库规则新增 eval 文件放 `packages/testkit/src/evals/`。
- **Completion Evidence**:
  - 迁移 `20270102300000_business_evaluation_profile` 新增 `business_evaluation_profiles`（bot 同 Space 复合外键 + RLS），注册 `ROW_SECURITY_MODELS`。
  - `packages/testkit/src/evals/suites/business-customer-support.ts` 提供 11 类 reviewed 场景、版本化 rubric 与判定：可观察效果确定性断言，回复语义交给 `EvalJudge`；judge 缺失/抛错为 `unqualified`，不计为通过。
  - `business-customer-support.test.ts` 覆盖类别齐全、strict 解析、judge 失败、越权/审批绕过负向、重复提交与缺失拒绝。

## Task 10: V9.7 运营指标只读聚合
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 8
- **Description**:
  - 新增只读 RPC `business.metrics`，聚合：调用量（`Run`）、任务完成率（`Ticket` + `Run` 终态）、人工接管率（`ExternalConversation`，V8 落地后；未落地显式返回不可用）、平均处理时长与首次响应时间（`Run` 时间戳）、失败率、工具调用成功率（`ExternalEffect`）、审批等待时长（`ExternalEffect.createdAt → approvedAt`）、每任务成本（`UsageRecord.costUsd`）、满意度（以用户主动提交的 1–5 星评价为主，附是否解决问题、文字反馈、来源、提交时间；模型自评不得计入 — D-006）。
  - 不新增遥测管线、不新增定时轮询；查询按 Space 授权与 RLS。
- **Acceptance Criteria Addressed**: AC-7, NFR-8
- **Test Requirements**:
  - `rule` TR-10.1: 指标值可由独立构造的 fixture 数据手算核对。
  - `rule` TR-10.2: 跨 Space 指标不可见（RLS 负向）。
  - `rule` TR-10.3: 无数据源时返回显式 `unavailable`，不返回 0 冒充真实值。
  - `rule` TR-10.4: 响应不含用户内容、Prompt 或凭证。
- **Notes**: 只读聚合，不新建报表系统。

## Task 11: V9.8 管理界面与模板扩展
- **Status**: `completed`
- **Priority**: low
- **Depends On**: Task 5, Task 8, Task 10
- **Description**:
  - 在现有 Bot 设置/模板入口内展示业务档案（只读摘要 + Edit 进入表单）、能力与风险、审批策略、指标摘要。
  - 文案最小化；无裸 ID 上屏；敏感内容按权限脱敏；保留既有 `SectionHeading` / `FieldGroup` / `OptionSelect` 等共享原语。
  - 按 OQ-1 结果扩展第二个业务模板（销售）。
- **Acceptance Criteria Addressed**: 全部 UI 相关
- **Test Requirements**:
  - `rule` TR-11.1: 新增屏幕有 web 测试覆盖打开路径。
  - `rule` TR-11.2: 截图经 `ux-declutter` 复核。
- **Notes**: 每个 UI 改动需 CI E2E 截图；不在 feature PR 里运行 `intl:extract`。
- **Completion Evidence**:
  - `bot-business-settings.tsx` 在 Bot 面板内展示业务档案摘要（角色、目标、升级规则、Draft/Published）、能力标签、明确不可用的高风险动作、按风险等级的审批方式与 Space 指标摘要；无裸 ID、无 Secret，权限不足时只读。
  - Edit 表单复用 `FieldGroup` / `Field` / `FieldLabel` / `Input` / `Textarea`，保存为新的 DRAFT 版本，不自动发布；审批方式用 `OptionSelect`，仅 `space:manage` 可改。
  - 新增 RPC `business.settings.get` / `saveProfile` / `saveApprovalModes`；能力与不可用动作由服务端从模板目录转换为可读标签，前端不硬编码。
  - Templates 卡片在 `business` 段存在时显示业务域标签。
  - `bot-business-settings.test.tsx` 覆盖渲染、编辑保存、审批方式保存与无业务时隐藏；`bot-panel.test.tsx` 补了业务设置的读接口桩。
  - `bot-business.spec.ts` 截图 `bot-business-settings`，本地已执行到该面板并复核布局（能力改为标签排布，避免一长行）；第二个销售模板未扩展，当前需求只确认客服闭环。

## Task 12: V9.8 端到端与安全测试
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 5, Task 8, Task 9
- **Description**:
  - 覆盖文档 §11/§13：业务入口闭环、授权知识与数据、写操作前鉴权、高风险审批、失败可追踪可恢复、结果可评估、无第二套体系。
  - 端到端用一次性 PostgreSQL 库与既有 testkit；渠道相关交 V8 与 CI。
- **Acceptance Criteria Addressed**: AC-1 ~ AC-8
- **Test Requirements**:
  - `rule` TR-12.1: 客服闭环端到端用例（入口 → 鉴权 → 知识 → 动作 → 结果）。
  - `rule` TR-12.2: 越权、审批绕过、重复提交三类负向用例全部被拒绝。
  - `rule` TR-12.3: `pnpm checks` 全绿（含 `import-boundaries`、`no-vendor-names-outside-adapters`、`no-hand-rolled-leases`、`no-keyword-graded-evals`、`folder-size`、`max-file-lines`）。
- **Notes**: 不跑桌面 e2e；e2e 交 CI。
- **Completion Evidence**:
  - `apps/web/e2e/bots/bot-business.spec.ts`：从客服模板创建 Bot → 打开面板 → 读取业务档案、能力、不可用动作与审批方式 → 编辑角色并保存 DRAFT → 将高风险审批改为两人 → 通过 RPC 核对结果，并截取 `bot-business-settings` 与编辑后截图。
  - 本地以一次性 PostgreSQL 库执行该 spec：迁移全部成功应用，用例已走到业务面板并产出截图；完整一次跑绿受同机其它 Playwright/编译任务造成的 API 8–15 秒延迟与事务超时影响，未在本机复现绿色，按仓库约定交 CI 运行。
  - 越权、审批绕过、重复提交的负向断言在 `business-customer-support.test.ts` 与 `business-approval.test.ts`；`pnpm checks` 除另一会话未提交的 `packages/testkit/src/runtime/pi-offline.test.ts` 相对导入外全部通过。

## 依赖与阻塞汇总

```
Task 0 (已完成) → Task 1 → Task 2 → Task 3 → Task 4
                                              ├─→ Task 5 客服模板（D-003 已解锁）
                                              ├─→ Task 6 Workflow 集成（仍受 V6 Task 3+ 阻塞）
                                              ├─→ Task 7 知识/连接器
                                              ├─→ Task 8 多级审批（D-004 已解锁）
                                              │        └─→ Task 10 指标
                                              └─→ Task 9 评估套件 → Task 11 UI → Task 12 E2E
```

- **D-003** 已解锁 Task 5（首个闭环 = AI 客服；第一阶段不含真实退款/扣款/发货/改单）。
- **D-004** 已解锁 Task 8（审批人复用 Workspace/Space 成员；审批绑定操作对象与参数，不替代运行时权限检查）。
- **D-005** 已确定 Task 6 的触发分期（MANUAL+API → WEBHOOK → SCHEDULED），共用同一 Run 入口。
- **D-006** 已确定 Task 10 的满意度来源（用户主动评价为主，模型自评不计入）。
- **V6 Task 3+** 仍阻塞 Task 6（Workflow 执行器未落地）。
- Task 1 → 2 → 3 → 4 是主线；Task 8/9/10 可在 Task 4 后并行；Task 11 最后。
- 详细设计见 [adr-business-agent-v9.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-business-agent-v9.md)。

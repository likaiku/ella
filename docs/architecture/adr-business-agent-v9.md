# ADR：Business Agent V9 首个业务闭环与四项实施决策

- 状态：**Accepted**
- 日期：2026-12-01
- 基线：`2c1efed8fc59049690922911f718fb27a325da64`
- 关联：[Business Agent V9 规格](../../.trae/specs/business-agent-v9/spec.md)、[Workflow V6 Orchestration ADR](./adr-workflow-orchestration.md)、[Agent Revision ADR](./adr-agent-revision-and-lifecycle.md)
- 决策编号：D-003 首个闭环、D-004 审批人来源、D-005 Workflow 触发、D-006 满意度数据源

## Context

V9 要把通用 Agent 变成可服务具体岗位的业务 Agent。V9.0 审计结论是约 65% 的部件已存在（`Bot` / `BotDraft` / `BotRevision`、`AgentBehaviorConfigV1`、`ToolManifest`、Tool Gate、`Ticket`、`UsageRecord`），缺口集中在业务档案、业务风险目录、多级审批与运营指标聚合。进入实施前有四个问题必须由产品拍板，而不是留给实现阶段猜：首个闭环做哪个业务域（spec OQ-1）、高风险操作的审批人从哪里来（OQ-2）、Workflow 何时可被触发、满意度数据从哪来（OQ-4）。这四个问题已决策，本 ADR 记录决策与随之确定的技术边界，不重新论证 V6 / V7 / V8 的架构，也不授权超出范围的实现。

## Decision Drivers

1. 不新增第二套 Agent Runtime / Tool 权限体系 / 审批引擎 / 队列（V9 AC-8）。
2. 业务风险只能来自能力描述符，不能来自业务档案、Prompt 或模型输出。
3. Phase 1 不产生真实资金与履约副作用。
4. 复用 `Task → Run → Attempt` 与既有 `Ticket` / 外部会话，可离线端到端验证。
5. 迁移只加不删，上一发布读旧表时不因新表失败；所有新增租户数据显式 `spaceId` 并注册 RLS。

## Decision

### D-003 首个闭环 = AI 客服

Phase 1 交付范围只有这九项：FAQ 问答、商品信息查询、模拟订单查询、售后政策检索、Agent 回复、风险识别、人工接管、满意度评价、会话统计。

Phase 1 **不执行**真实退款、真实扣款、真实发货，也不执行任何订单修改。这些动作在 Phase 1 不注册为工具、不在业务档案中声明，模型只能产出「建议人工处理」的回复，不产生 `ExternalEffect`。在业务档案里写一句「可以退款」不产生任何能力。

### D-004 审批人来源 = 复用 Workspace / Space 成员体系

- 审批人用现有成员与角色体系表达，支持三种指定方式：具体用户、角色、资源所有者（resource owner）。不新增审批组模型。
- 角色与所有者在审批创建时解析为具体用户集合，解析结果快照进审批记录；成员或角色此后变化不改写已有审批历史，只影响新的审批。
- 审批必须绑定具体操作对象与参数：工具名、`manifestDigest`、`requestHash`、目标对象标识、人类可读操作摘要。参数或目标对象变化即视为新请求，旧审批失效（沿用 `approvalRequestHash` / `approvalManifestDigest` / `approvalDestination`，新增 `approvalSummary`）。
- 审批结果**不替代**运行时权限检查。审批通过只表示「这个具体操作允许被提议」，执行前仍完整走 `authorizeToolCall`；撤权、成员变化或目标资源变化都会阻止执行。

### D-005 Workflow 触发分阶段

| 阶段 | 触发方式 | 边界 |
| --- | --- | --- |
| Phase 1 | `MANUAL` | Space 成员在业务入口手动发起 |
| Phase 1 | `API` | 已认证调用方经 RPC 发起，权限与手动一致 |
| Phase 2 | `WEBHOOK` | 需签名校验与 SSRF-safe dispatcher 后才开放 |
| Phase 3 | `SCHEDULED` | 复用既有定时基座，不自建调度器 |

所有触发共享**一个** Workflow Run 入口：唯一创建 `WorkflowExecution` 的函数按 `triggerKind` 分派鉴权，不按触发方式分叉执行路径。Phase 1 的 `MANUAL` / `API` 触发复用既有 `Task → Run → Attempt`，一次业务调用就是一次 Task；V6 执行器落地前，Workflow 引用在 `preflightBotRevision` 中标记为 `requires_review`，不提前造平行执行器。

### D-006 满意度 = 用户提交的评价

- 主数据源：用户提交的评价——1–5 星、是否解决、自由文本反馈、评分来源、提交时间。
- 辅助指标：处理时长、人工接管率、解决率，从 `Run` / `Ticket` / `ExternalConversation` 的真实时间戳与状态派生。
- 模型自评（judge、自我复盘、模型判断的「已完成」）永远不计入满意度，只能进入评估并标注为模型评估。
- 没有用户评分时统计显式返回「不可用」，不用推算值填充。

## 落地设计

### 1. 数据模型增量

不改结构直接复用：`Bot` / `BotDraft` / `BotRevision`（发布、回滚、幂等操作）、`AgentBehaviorConfigV1`（技能、MCP、知识、`safety` 引用）、`Ticket` / `TicketComment`（客服主流程）、`UsageRecord`（成本与 Token）。新增模型只有两个：

```prisma
/// 业务档案版本。DRAFT 可改，PUBLISHED 不可变，同一 Bot 至多一个 PUBLISHED。
model BusinessProfileVersion {
  id              String    @id @default(cuid())
  spaceId         String
  botId           String
  bot             Bot       @relation(fields: [botId, spaceId], references: [id, spaceId], onDelete: Cascade)
  versionNumber   Int
  profile         Json
  digest          String
  status          String    @default("DRAFT")
  createdByUserId String
  publishedAt     DateTime?
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt
  @@unique([botId, versionNumber])
  @@unique([id, botId, spaceId])
  @@index([spaceId, status])
  @@map("business_profile_versions")
}
```

`status ∈ {DRAFT, PUBLISHED, RETIRED}`。「同一 Bot 至多一个 PUBLISHED」用 SQL 部分唯一索引表达（先例：`space_voice_preferences_default_key`），不新增布尔列。发布沿用既有 `bots.publish`：同一事务里把当前草稿提升为 `PUBLISHED`、旧版本置 `RETIRED`，并把档案 `digest` 写进该 revision 的 `compatibilityReport`；不存在第二套发布流程。

```prisma
/// 用户提交的满意度评价，每个评分对象至多一条。
model SatisfactionRating {
  id          String   @id @default(cuid())
  spaceId     String
  subjectKind String
  subjectId   String
  rating      Int
  solved      Boolean
  feedback    String   @default("")
  source      String
  raterKind   String
  raterUserId String?
  submittedAt DateTime @default(now())
  createdAt   DateTime @default(now())
  @@unique([spaceId, subjectKind, subjectId])
  @@index([spaceId, submittedAt])
  @@map("satisfaction_ratings")
}
```

- `subjectKind ∈ {ticket, conversation}`，`subjectId` 指向 `Ticket.id` 或 `ExternalConversation.id`。刻意不建外键：`tickets` 没有 `(id, spaceId)` 复合唯一约束，加外键要改既有表；改由仓储层写入前用当前租户上下文解析评分对象，跨 Space 或不存在返回 `not_found`，由负向测试固定。理由与 `UsageRecord` 相同：评价是已发生的事实，不因对象删除而消失。SQL `CHECK` 约束 `rating BETWEEN 1 AND 5` 与 `subjectKind` 取值白名单。
- `raterKind ∈ {user, visitor}`，`raterUserId` 仅在 `user` 时存在；`source` 是提交入口标识（如 `ticket`、`chat`、`channel`），由 contracts 的严格 Schema 校验，不由模型填写。
- 迁移 `packages/db/prisma/migrations/20270102090000_business_profiles/migration.sql` 只含 `CREATE TABLE` / `CREATE INDEX` / `CHECK` / RLS 策略，不改既有表、不删列，上一发布忽略新表即可继续运行。
- 两个模型加入 `packages/db/src/database/row-security.ts` 的 `ROW_SECURITY_MODELS`，按 Space tenant policy 隔离。`profile` 一律经 `readJsonColumn(BusinessProfileV1Schema, …, { table: "business_profile_versions", column: "profile", id }, "reject")` 读取；坏行只让该 Bot 的档案不可用，`reportJsonColumnOnce` 上报，不猜测内容。

### 2. API 表面

contracts 新增 `packages/contracts/src/business/business-profile.ts`、`business-satisfaction.ts`、`business-stats.ts`，在 `packages/contracts/src/rpc/app-contract.ts` 注册；handler 落在 `apps/api/src/routes/bots.ts`（档案随 Bot 走）与新增 `apps/api/src/routes/business.ts`（评价与统计）。

| RPC | 语义 |
| --- | --- |
| `bots.businessProfile.get` | 读已发布版本与当前草稿 |
| `bots.businessProfile.update` | 写草稿，经 `BotRevisionOperation` 保证幂等 |
| `bots.businessProfile.versions.list` | 版本列表 |
| `bots.businessProfile.versions.get` | 单版本 |
| `business.satisfaction.submit` | 提交评价；同一 subject 重复提交幂等返回既有记录，不覆盖 |
| `business.satisfaction.get` | 读某评分对象的评价 |
| `business.stats.conversations` | 会话统计只读聚合，含满意度可用性标记 |

Phase 1 的商品信息、订单查询与售后政策检索全部是 mock provider，挂在既有 connector / tool 契约之后：`packages/adapters/src/business/business-order.tool-definition.ts` 定义工具名、描述与输入 Schema，`packages/adapters/src/business/business-order-lookup.ts` 提供确定性离线数据，`ToolManifest` 声明 `effect: "external_read"`、`risk: "L1"`。它走 `run-tool-gate.ts` 的既有链路，不是新的数据通道，也不直连任何数据库。

### 3. 风险与审批

- 风险等级只能来自能力描述符：纯函数 `businessRiskFor(manifest)`（`packages/contracts/src/business/business-risk.ts`）输入 `ToolManifest.risk` 与 `effect`，输出 `READ_ONLY | LOW_RISK_WRITE | HIGH_RISK_WRITE | FINANCIAL | EXTERNAL_COMMUNICATION`；`effect: "unknown"` 必须 fail closed 为 `HIGH_RISK_WRITE`。
- 业务档案、Prompt 与模型输出都不能声明或降低风险等级；档案里出现风险字段即为 Schema 错误。
- 审批绑定操作对象与参数，不复用「工单已批准」这类模糊结论；卡片与审计展示 `approvalSummary`。审批决定之后、执行之前仍重新走 `authorizeToolCall`；审批与授权是两道独立检查，任一不通过即不执行，也不产生 `ExternalEffect`。
- 多审批人沿用 `ExternalEffect`（`requiredApprovals`、`approvalSummary`）与新增 `ExternalEffectApproval`，不新建审批引擎；`requiredApprovals > 1` 时创建者不计入。

### 4. Workflow 触发

- Phase 1 只开 `MANUAL` 与 `API`，两者共用同一个 Workflow Run 入口，差异只在鉴权来源。
- `WEBHOOK` 与 `SCHEDULED` 分别留到 Phase 2 / Phase 3；未开放前对应触发方式在 contracts 中不可表达，不留半实现开关。
- Phase 1 触发不引入新队列：一次触发即一次 `Task`，经既有 `Run` / `Attempt` 执行，失败与恢复语义沿用现有生命周期；触发视为一次能力调用，业务风险取该已发布 Definition 中工具节点的最高风险，由服务端确定性计算，不由模型决定。

### 5. 身份分离

| 身份 | 来源 | 能做什么 |
| --- | --- | --- |
| 客户 / 访客 | 外部会话参与者，可能是无账号的 `visitor` | 提问、提交一次满意度评价 |
| Agent 执行身份 | 当前 Run 的租户与 Bot 上下文 | 只执行被授权且通过 Tool Gate 的能力 |
| 审批人 | Space 成员 / 角色 / 资源所有者解析出的具体用户 | 对绑定的操作做批准或拒绝 |

- 访客身份不能被提升为 Space 成员，也不能代替审批人；满意度评价**永不**授予或撤销任何权限，只写一行统计事实。
- 人工接管不转移权限，只转移回复责任；接管者的每次工具调用仍按其自身授权校验。

### 6. 测试计划

权限边界测试（默认离线，数据库用例用 `.postgres.test.ts`）：

- `packages/db/src/business/business-profile.postgres.test.ts`：跨 Space 读、写、发布均被拒绝；`spaceId` 与 `botId` 不一致时不能挂载。
- `packages/db/src/business/satisfaction-rating.postgres.test.ts`：跨 Space 提交被拒；同一 subject 重复提交幂等；`rating` 越界被 `CHECK` 拒绝。
- `packages/adapters/src/runs/tools/run-tools-business.test.ts`：越权工具调用被拒；`effect: "unknown"` 判为 `HIGH_RISK_WRITE`；档案或模型输出无法降低风险等级。
- `packages/adapters/src/approvals/business-approval-resolver.test.ts`：三种审批人指定方式解析正确；`requiredApprovals > 1` 时创建者不计入；参数或目标对象变化使旧审批失效。
- `packages/adapters/src/runs/tools/run-tool-gate.test.ts`（新增用例）：审批已通过但运行时权限已撤回时执行仍被拒绝，且不产生 `ExternalEffect`。

执行链集成测试：

- `packages/adapters/src/runs/business-service-loop.postgres.test.ts`：消息进入 → 创建 `Run` → mock 订单查询 → 回复写入 → 人工接管 → 提交满意度，断言最终状态与副作用数量。
- `packages/db/src/business/business-stats.postgres.test.ts`：会话统计只从真实数据聚合，无评分时满意度为「不可用」。
- `apps/api/src/routes/business.test.ts`：七个 RPC 的输入校验、幂等与错误码映射，不启动真实外部服务。

### 7. 非目标

- 不新增第二个 Agent Runtime，也不新增第二套 `Task` / `Run` / `Attempt`。
- Phase 1 不执行任何真实资金、退款、发货或订单修改动作。
- 不把模型自评、judge 结论或模型判断的「已解决」当作满意度。
- 不新增第二个审批引擎、审批组模型或第二套权限体系。
- 不新增第二套队列、轮询器或 Workflow 执行器；不为其他业务域（销售、财务、采购、HR）提前铺模型或模板。

## Alternatives Considered

- **业务档案塞进 `AgentBehaviorConfigV1` 的自由字段。** 不采纳：无法版本化、无法严格校验，且会让 `preflightBotRevision` 失去档案检查点。
- **满意度做成 `Ticket` 上的列。** 不采纳：评分对象还包括外部会话，且评分需要独立的提交来源与频率约束。
- **新建业务审批组模型。** 不采纳：Space 成员、角色与资源所有者已能表达审批人，新增模型只会产生两套成员真相。

## Consequences

正面：四个决策固定了范围，Phase 1 可在不触达真实资金与履约的前提下端到端跑通；新增只有两张表，风险与审批仍只有一套实现。负面：业务档案与 Bot revision 是两个独立版本序列，发布时必须同时推进并在 `compatibilityReport` 记录绑定关系；`satisfaction_ratings` 无外键，跨 Space 保护依赖仓储层校验与负向测试。

## Rollout and Rollback

按 D-003 的九项能力分阶段交付，每阶段一个 additive migration（本 ADR 只涉及一个）。回滚时先关闭业务入口与写入，保留新表与已有评价数据；不删除上一发布仍可能读取的列，确需删除走 `-- deferred`。

## References

- `packages/db/prisma/schema.prisma:1166-1324`（`Bot` / `BotDraft` / `BotRevision` / `BotRevisionOperation`）
- `packages/db/prisma/schema.prisma:3090-3135`（`Ticket` / `TicketComment`）、`:2563-2605`（`UsageRecord`）
- `packages/contracts/src/bots/agent-behavior-config.ts:178-189`（`AgentBehaviorConfigV1Schema`）
- `packages/adapter-kit/src/tool-manifest.ts:91-117`（`risk` / `effect`）
- `packages/adapters/src/runs/tools/run-tool-gate.ts`（`gateToolCall` → `authorizeToolCall`）
- `packages/adapters/src/runs/tools/run-tool-approval-binding.ts`（审批绑定 `manifestDigest` / `requestHash`）
- `packages/db/src/database/row-security.ts:154-175`（`ROW_SECURITY_MODELS`）
- `packages/contracts/src/rpc/app-contract.ts:11-41`（RPC 命名空间注册）
- `docs/architecture/adr-workflow-orchestration.md`（V6 执行器与 Job Kind 边界）

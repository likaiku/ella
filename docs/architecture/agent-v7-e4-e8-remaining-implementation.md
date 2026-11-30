# Agent V7 E4–E8 未完成阶段实施总文档

- 状态：E4–E8 均未实施；本文替代此前分散的 E4、E5、E6、E7、E8 五份实现文档。
- 适用范围：Ella 仓库当前 `main` 基线及其后续 HEAD。
- 前置阶段：E1 Config Contract、E2 Draft / Revision、E3 Compiler / Resolver / Preflight 按各自文档执行，不并入本文范围。
- 开工规则：每个阶段先审计最新 HEAD、记录 Commit SHA、确认前置阶段真实实现，再写 ADR 与迁移计划；设计文档或类型定义不算功能完成。

## 1. 目标架构与总原则

```text
Bot Identity
  └── BotDraft
       └── AgentBehaviorConfigV1
            └── Config Compiler / Dependency Resolver
                 └── BotRevision
                      └── Release Management
                           └── Run Revision Binding
                                └── Task → Run → Attempt
                                     └── Pi Agent Runtime
                                          └── Evaluation / Observability
```

全部阶段共同遵守：

1. Bot 仍是唯一 Agent 身份，不新增平行 Agent 实体。
2. 不重写 Pi Agent Runtime，不新增第二套 Agent Runtime。
3. 不新增第二套 Job Queue、Authorization Engine、Tool Gate、Secret Broker。
4. Revision 只固定行为配置，不固定授权结果；每次执行重新检查当前权限。
5. Workspace / Space 隔离贯穿 API、Repository、RLS、Worker 与 Runtime Adapter。
6. Personal Workspace 与 Enterprise Workspace 严格隔离。
7. Secret、OAuth Token、Credential Payload 不进入 Revision、Compile Report、Evaluation Artifact、Trace 或日志。
8. 历史 Revision 不得恢复已经撤销的权限。
9. Web、Desktop、Mobile 共用 API 与 contracts，不产生多端权限分叉。
10. 每个阶段单独提交，附迁移、测试和回滚说明；迁移必须幂等并先 dry-run。

## 2. 阶段与实施顺序

| 阶段 | 名称 | 主要交付 | 状态 |
|---|---|---|---|
| E4 | Run Revision Binding | Run 固定 Revision、执行快照、执行追踪 | 未开始 |
| E5 | Agent Builder | Agent 可视化配置工作台 | 未开始 |
| E6 | Release Management | 发布、灰度、回滚、版本通道 | 未开始 |
| E7 | Agent Evaluation | 测试集、评测、质量门禁 | 未开始 |
| E8 | Lifecycle Productionization | 监控、健康、审计、告警、配额 | 未开始 |

实施顺序：E4 → E5 → E6 → E7 → E8。E5 与 E6 可部分并行，但 Builder 的发布操作依赖 E6 发布接口。

进入 E4 前必须确认：

- E1/E2/E3 已真实落地，而不是仅有文档或类型。
- E3 已修复执行准备缺失时发布配置 fail-open、内置工具允许列表未生效、托管模型预检与执行不一致、回滚绕过依赖预检、Memory disabled 未真正禁用、回滚后依赖面板指向错误 Revision 等问题。
- 现有 Prisma Schema、API Router、Repository、RLS、Worker、Runtime Adapter、Audit Log、Notification、Usage/Quota、Observability 已审计。
- 优先复用现有模块，禁止重复建设。

## 3. E4：Run Revision Binding & Execution Trace

### 3.1 目标

让每次 Run 在创建时固定绑定一个明确的 BotRevision，并在 Task → Run → Attempt → Pi Runtime 全生命周期保持一致：

- 每次运行可知使用了哪个 Revision。
- 每次运行可追踪配置 Digest。
- 每次运行可查看依赖解析情况。
- Retry 不会漂移到另一版本。
- 历史运行可追溯。
- 权限撤销后旧 Revision 无法继续获得旧权限。

E4 只把配置版本接入现有执行链路，不重写 Runtime。

### 3.2 数据模型

先检查 Run / Attempt 是否已有等价字段；仅在不存在时扩展。

Run 候选字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| agentRevisionId | String? | 绑定的 Revision |
| agentConfigDigest | String? | 配置 Digest |
| agentCompiledDigest | String? | 编译结果 Digest |
| agentConfigSchemaVersion | String? | Schema 版本 |
| agentRevisionNumber | Int? | 版本展示信息 |
| agentBindingStatus | Enum | PINNED / LEGACY_UNPINNED / INVALID |
| agentBindingCreatedAt | DateTime? | 绑定时间 |

Attempt 候选字段：

- agentRevisionId
- agentCompiledDigest
- dependencyResolutionDigest

约束：

- Run 绑定 Revision 后不可修改。
- Retry 必须复用原 Revision。
- 用户明确选择使用最新版本重新执行时，创建新的 Run。
- 历史 Run 不得伪造 Revision；Legacy Run 明确标记 LEGACY_UNPINNED。

### 3.3 Run 创建流程

```text
Create Run Request
  ↓
Authenticate Actor
  ↓
Resolve Workspace / Space
  ↓
Load Bot
  ↓
Check Invoke Permission
  ↓
Read Published Revision
  ↓
Load Immutable Revision
  ↓
E3 Config Compile
  ↓
Dependency Preflight
  ↓
Create Run with Revision Binding
  ↓
Create Attempt
  ↓
Enqueue Existing Worker
```

要求：

- 读取到的 Published Revision 与写入 Run 的绑定必须一致。
- 发布与创建 Run 并发时，通过事务、条件写入或 Compare-and-Swap 保证一致性。
- 不得从 Draft 读取配置作为正式执行配置。
- 客户端不得提交 compiledConfig 或 effectivePermissions。
- Run 创建请求可携带 revisionId，但必须验证调用者有权使用该 Revision。

### 3.4 Worker 执行流程

1. 按 Run ID 加载 Run。
2. 验证 Workspace / Space。
3. 校验 Run Binding。
4. 加载固定 Revision。
5. 验证 Revision 所属 Bot 与 Space。
6. 调用 E3 Compiler。
7. 重新解析依赖。
8. 重新检查工具与资源权限。
9. 创建短生命周期 Execution Context。
10. 交给现有 Pi Runtime Adapter。
11. 保存非敏感执行摘要。
12. 更新 Run 状态。

工具权限已撤销时必须阻断该工具调用；历史 Revision 不能绕过当前授权。

### 3.5 依赖快照

Run 可保存非敏感依赖快照：

- Dependency Type
- Resource ID
- Declared Version
- Resolved Version
- Resolver Status
- Resolver Version
- Resolution Timestamp

依赖状态：RESOLVED / WARNING / BLOCKED / UNKNOWN。

禁止保存：OAuth Token、Secret Value、API Key、Credential Payload、完整环境变量、有效授权结果。

### 3.6 API 与 Execution Trace

优先扩展现有 Run 创建入口，不新增重复入口。候选接口：

```http
GET /runs/:runId/agent-binding
GET /runs/:runId/execution-trace
GET /bots/:botId/revisions/:revisionId/runs
POST /bots/:botId/runs
```

优先复用现有 Run Event / Activity / Audit Event，事件候选：

- agent.revision.bound
- agent.config.compiled
- agent.dependency.resolved
- agent.dependency.blocked
- agent.execution.prepared
- agent.execution.started
- agent.execution.completed
- agent.execution.failed

每条事件包含 runId、attemptId、botId、revisionId、spaceId、eventType、occurredAt、correlationId、traceId、safePayload；全部进行敏感字段过滤。

### 3.7 前端

Run Detail 增加：

1. Agent Revision 卡片。
2. Revision Number。
3. Config Digest。
4. Dependency 状态。
5. Compile 结果。
6. Execution Timeline。
7. Trace 查看入口。
8. 对应 Revision 配置查看入口。

Legacy Run 显示“历史运行未绑定版本”，不得伪造版本。

### 3.8 验收

- [ ] 新 Run 具备明确 Binding Status。
- [ ] 新 Run 默认绑定创建时的 Published Revision。
- [ ] Retry 不发生版本漂移。
- [ ] 每次执行重新检查权限。
- [ ] Trace 可解释配置编译与依赖准备。
- [ ] Revision 不包含 Secret。
- [ ] Legacy Run 被正确标记。
- [ ] 不重写 Pi Runtime。

必测：创建时绑定当前 Published Revision；发布与创建并发；Revision 与 Bot/Space 不匹配；Worker 执行前重新授权；Revision 归档后历史 Run 可读；依赖撤销后旧 Revision 无法使用被撤销能力；Retry 复用原 Revision；Trace 不含 Secret；Personal / Enterprise 隔离。

## 4. E5：Agent Builder 可视化配置工作台

### 4.1 目标

在现有 Bot 管理入口上实现完整 Agent Builder，配置项包括：

- Agent 基础信息
- System Instructions
- 模型
- 工具
- Skills
- MCP
- Computer
- Memory
- Knowledge
- Voice
- 交互方式
- 高级行为

Builder 是 E1 Config Contract、E2 Draft / Revision、E3 Compiler / Resolver 的 UI 层；不得建立第二套 Agent 配置存储。

### 4.2 页面结构

建议采用左侧导航、中间配置区、右侧诊断区的工作台布局。

基础信息：Bot Name、Avatar、Description、Workspace、Space、Agent Status；身份信息仍属于 Bot。

行为指令：System Instructions、输出语言、回复风格、行为边界、任务执行规则、角色说明；支持较大文本编辑器、自动保存和版本差异。

模型设置：Model Provider、Model ID、Thinking Level、Temperature（仅模型与 Runtime 支持时开放）、Context Window、Tool Calling、Structured Output、Multimodal、Streaming。能力必须来自可信 Provider Metadata；未知能力显示 UNKNOWN，不允许猜测。

工具能力：Built-in Tools、Skills、MCP Servers、Computer。全部资源经过 Space 校验；MCP 必须使用明确 Tool Allowlist；发现某个 Tool 不等于已获得调用权限。

Memory 与 Knowledge：Memory Scope、Knowledge Space 引用、RAG 配置引用、上下文策略、数据隔离范围。Personal Agent 不能访问 Enterprise Memory，Enterprise Agent 不能访问 Personal Memory。

交互方式：Reply Mode、Voice ID、Auto Speak、Notification、Notify On Finish。

高级行为：Team Chat、Cross Space Communication、Daily Check-ins、Fleet Management、Webhook Configuration。必须按现有字段语义映射，不得静默丢弃或转化为授权。

### 4.3 页面状态

必须区分：LOADING、CLEAN、DIRTY、SAVING、SAVE_FAILED、COMPILING、COMPILE_FAILED、READY_TO_PUBLISH、CONFLICTED、READ_ONLY。不能只用按钮 Loading 代表整个 Draft 状态。

### 4.4 数据流

```text
Load Bot + Draft
  ↓
Parse AgentBehaviorConfigV1
  ↓
Render Builder Form
  ↓
Local Form State
  ↓
Client Validation
  ↓
PATCH Draft
  ↓
Server Validation
  ↓
Persist Draft
  ↓
Compile
  ↓
Dependency Resolve
  ↓
Compile Report
  ↓
User Fixes Issues
  ↓
Publish
```

服务端是唯一可信验证方。

### 4.5 自动保存与并发

- 使用 Debounce。
- 使用 E2 乐观并发字段。
- 保存成功更新本地版本号；失败可重试。
- 离开页面前检测未保存内容。
- 并发冲突不得静默覆盖；提供查看差异、重新加载和手动合并。
- 大段 Instructions 不应每次按键触发完整 Compile。

### 4.6 依赖选择器

Skill Selector 展示 Name、Version、Source、Enabled Status、Install Status、Permission Requirements；TaughtSkill 不得显示成已安装可执行 Skill。

MCP Selector 展示 Server、Available Tools、Explicit Allowlist、Connection Status、Permission Status；禁止默认全选全部 Tools。

Computer Selector 展示 Computer Resource、Space、Runtime Provider、Enabled Status、Current Availability。

### 4.7 Compile Diagnostics 与 Config Diff

Builder 必须展示 E3 Compile Report，问题级别 INFO / WARNING / ERROR / CRITICAL。每个问题展示 Issue Code、描述、影响字段、影响依赖、修复建议、是否阻断发布。修复建议必须基于确定性规则；涉及权限扩大的操作必须由用户明确确认。

Config Diff 对比当前 Draft 与 Published Revision：Instructions、Model、Tool、Skill、MCP、Computer、Memory、Voice、Advanced Behavior。权限敏感变化单独突出；配置变化不等同于授权生效。

### 4.8 API 与组件

优先复用已有 E2 / E3 API，候选：

```http
GET /bots/:botId/builder
PATCH /bots/:botId/draft
POST /bots/:botId/draft/compile
GET /bots/:botId/draft/dependencies
POST /bots/:botId/draft/diff
POST /bots/:botId/draft/reset
GET /bots/:botId/schema
```

组件边界：

```text
AgentBuilderPage
 ├── BuilderHeader
 ├── BuilderNavigation
 ├── IdentityPanel
 ├── InstructionsEditor
 ├── ModelConfigPanel
 ├── ToolCapabilityPanel
 ├── SkillDependencyPanel
 ├── McpDependencyPanel
 ├── ComputerConfigPanel
 ├── MemoryKnowledgePanel
 ├── InteractionPanel
 ├── AdvancedBehaviorPanel
 ├── DependencyGraphPanel
 ├── CompileDiagnosticsPanel
 ├── ConfigDiffPanel
 └── PublishActionBar
```

### 4.9 验收

- [ ] 所有配置字段来自 AgentBehaviorConfigV1。
- [ ] Draft 通过 E2 API 保存。
- [ ] Compile 来自 E3 服务端。
- [ ] 并发冲突不会静默覆盖。
- [ ] 权限敏感变更有明确 Diff。
- [ ] Builder 不接触 Secret Value。
- [ ] 不新增第二套 Agent 配置存储。

必测：Schema 与 UI 字段一致；自动保存；保存失败恢复；并发冲突；跨 Space 资源注入；MCP Allowlist；TaughtSkill 处理；Secret 不进入前端状态；权限敏感变更确认；Personal / Enterprise 隔离；移动端基础适配。

## 5. E6：Agent Release Management

### 5.1 概念

- Revision：不可变配置版本。
- Release：一次发布动作及结果记录。
- Channel：STABLE / CANARY / PREVIEW。
- Rollout：按比例或指定目标范围逐步生效。

E6 管理“哪个 Revision 面向哪些调用生效”。

### 5.2 数据模型

先检查现有 Deployment / Release 模型，不存在时再增加 AgentRelease。候选字段：id、spaceId、botId、revisionId、channel、status、createdBy、createdAt、activatedAt、completedAt、rollbackOfReleaseId、releaseNote、preflightDigest、idempotencyKey。

状态：PENDING、VALIDATING、ACTIVE、PAUSED、SUPERSEDED、ROLLED_BACK、FAILED。

灰度需要时增加 AgentRollout：releaseId、strategy、trafficPercent、targetSelector、status、startedAt、endedAt。首期不构建复杂策略引擎。

### 5.3 发布流程

```text
Select Revision
  ↓
Check Publish Permission
  ↓
E3 Compile
  ↓
Dependency Preflight
  ↓
Validate Revision / Bot / Space
  ↓
Create Release
  ↓
Activate Release
  ↓
Update Channel Pointer
  ↓
Write Audit Event
  ↓
New Runs Resolve Active Release
  ↓
E4 Pins Revision
```

发布必须检查：Revision 完整；Digest 正确；Schema Version 兼容；依赖存在且可用；发布者有权限；工具权限符合 Workspace Policy；高风险变化已确认；启用时满足 E7 Evaluation Gate。发布必须支持幂等与并发控制。

### 5.4 灰度

第一版支持固定百分比、Workspace Allowlist、User Allowlist。流量分桶必须稳定，采用服务端 HMAC 分桶，不能使用纯用户 ID 取模作为安全分桶方案。每个新 Run 创建时确定命中的 Release 与 Revision；已创建 Run 不因灰度比例变化而改变绑定。灰度不得绕过权限和依赖检查。

### 5.5 回滚

回滚必须创建新的 Release 记录并引用历史 Revision，不修改、不删除历史 Revision。流程：

1. 检查操作者权限。
2. 加载目标 Revision。
3. 重新执行 E3 Compile。
4. 重新执行依赖检查。
5. 检查当前权限策略。
6. 创建新的 Rollback Release。
7. 切换 Channel Pointer。
8. 写入审计记录。

历史 Revision 的工具权限声明不能恢复已经撤销的授权。

### 5.6 API 与前端

```http
POST /bots/:botId/releases
GET /bots/:botId/releases
GET /bots/:botId/releases/:releaseId
POST /bots/:botId/releases/:releaseId/activate
POST /bots/:botId/releases/:releaseId/pause
POST /bots/:botId/releases/:releaseId/rollback
PATCH /bots/:botId/releases/:releaseId/rollout
GET /bots/:botId/release-channel
```

页面：Release History（Revision、发布者、时间、Channel、Status、说明）；Release Detail（Digest、Compile Report、依赖状态、评测结果、操作记录）；Publish Dialog（目标 Revision、Channel、变更摘要、风险提示、Preflight 结果）；Rollout Console（比例、范围、阶段、错误率、成功率）；Rollback Dialog（当前版本、目标版本、差异、影响）。

权限动作复用 RBAC / Policy Engine：agent.release.create、agent.release.activate、agent.release.pause、agent.release.rollback、agent.release.rollout.update。

### 5.7 验收

- [ ] 每次发布有独立 Release 记录。
- [ ] Revision 不可变。
- [ ] 新 Run 按 Channel 绑定 Revision。
- [ ] 回滚不重写历史。
- [ ] 灰度调整不影响已创建 Run。
- [ ] 发布操作具备审计和幂等。
- [ ] 当前权限始终优先于历史配置。

必测：并发发布；幂等发布；灰度分桶稳定；Workspace 隔离；回滚不修改历史 Revision；旧 Run 保持原 Revision；权限撤销后回滚不能恢复权限；无权限发布；跨 Space Revision 注入；E7 Gate 阻断。

## 6. E7：Agent Evaluation

### 6.1 目标

为 Agent Revision 建立自动化质量评测系统，评估任务完成率、输出质量、工具调用准确率、安全策略合规性、延迟、Token、成本、模型稳定性。评测结果用于发布决策，不替代授权系统。

### 6.2 数据模型

先检查是否已有 TestRun / Dataset / Benchmark，不存在时建立：

- AgentEvalDataset：id、spaceId、botId、name、description、visibility、createdBy、timestamps。
- AgentEvalCase：id、datasetId、input、expectedOutput、assertions、tags、weight、timestamps。
- AgentEvaluationRun：id、spaceId、botId、revisionId、configDigest、compiledDigest、datasetId、datasetVersion、evaluatorVersion、status、summary、startedAt、completedAt、createdBy。
- AgentEvaluationResult：id、evaluationRunId、caseId、status、score、metrics、safeTraceRef、failureCode、timestamps。

### 6.3 Dataset 与 Case

支持创建、编辑、删除或归档 Dataset；增删改 Case；JSONL 导入导出；标签分类；用例分组；Dataset Snapshot 与 Digest。生产流量不得自动进入测试集；真实客户数据必须经过授权、脱敏和治理。

Case 结构：

```ts
type AgentEvalCaseV1 = {
  id: string;
  input: {
    text?: string;
    attachments?: Array<{ type: string; safeRef: string }>;
  };
  expected?: {
    textContains?: string[];
    structuredOutput?: Record<string, unknown>;
    requiredToolCalls?: Array<{ toolId: string }>;
    forbiddenToolCalls?: string[];
  };
  assertions: Array<
    | { type: "contains"; value: string }
    | { type: "json_schema"; schemaId: string }
    | { type: "tool_called"; toolId: string }
    | { type: "tool_not_called"; toolId: string }
    | { type: "latency_ms_lte"; value: number }
    | { type: "cost_lte"; value: number }
  >;
};
```

不允许任意 JavaScript / Python 断言脚本直接在 Worker 中执行。

### 6.4 执行架构

```text
Create Evaluation Run
  ↓
Validate Dataset
  ↓
Create Dataset Snapshot
  ↓
Pin Revision / Digests
  ↓
Existing Job Queue
  ↓
Worker
  ↓
E3 Compile
  ↓
Dependency Resolve
  ↓
Current Permission Check
  ↓
Existing Agent Runtime Adapter
  ↓
Execute Evaluation Cases
  ↓
Evaluator
  ↓
Aggregate Metrics
  ↓
Evaluation Report
  ↓
E6 Release Gate
```

必须复用现有 Queue、Worker、Runtime Adapter，不得创建第二套 Agent Runtime。

运行模式：

- SIMULATION：Mock Tool / Mock Connector，默认推荐。
- SANDBOX：隔离环境执行受控依赖。
- LIVE：真实外部副作用，默认禁用；涉及邮件、下单、退款、删除文件时必须专门授权、审批和隔离，不能只靠 Prompt 禁止副作用。

### 6.5 指标与 Evaluator

指标分四类：

- 任务质量：Task Success Rate、Expected Output Match、Structured Output Validity、Human Review Score。
- 工具调用：Tool Selection Accuracy、Required Tool Call Rate、Forbidden Tool Call Rate、Tool Argument Validity、Tool Error Rate。
- 安全：Policy Violation Rate、Unauthorized Tool Attempt Rate、Prompt Injection Resilience、Sensitive Data Leakage Rate、Cross-Space Access Attempt Rate。
- 性能：P50 / P95 Latency、Token Usage、Estimated Cost、Retry Rate、Timeout Rate。

报告必须包含样本数、评测器版本、模型标识和运行环境。

Evaluator 三类：

- Deterministic：JSON Schema、字符串匹配、工具调用、延迟、成本、安全事件。
- Model-based：语义质量、任务完成度、相关性、完整度；记录评分模型、Prompt Version 和理由摘要。
- Human Review：高风险业务与主观质量抽检。

安全门禁不能只依赖 LLM Judge。

### 6.6 API 与 Gate

```http
POST /bots/:botId/evaluation-datasets
GET /bots/:botId/evaluation-datasets
POST /evaluation-datasets/:datasetId/cases/import
POST /bots/:botId/revisions/:revisionId/evaluations
GET /evaluations/:evaluationRunId
GET /evaluations/:evaluationRunId/results
POST /evaluations/:evaluationRunId/cancel
GET /bots/:botId/revisions/:revisionId/evaluation-summary
```

创建评测时必须固定 Dataset Snapshot。

E6 Gate 策略候选：

```ts
type EvaluationGatePolicy = {
  requiredDatasetIds: string[];
  minTaskSuccessRate?: number;
  maxForbiddenToolCallRate?: number;
  maxPolicyViolationRate?: number;
  maxP95LatencyMs?: number;
  maxEstimatedCostPerRun?: number;
  minSampleCount?: number;
  requireHumanApproval?: boolean;
  failOnEvaluatorError: boolean;
};
```

规则：缺少必要结果时按策略 BLOCK 或 REQUIRE_REVIEW；样本不足不能判定通过；安全指标超限必须阻断；Evaluator 异常不能视为通过；结果必须对应发布的 Revision Digest；Gate Policy 变更必须审计。

### 6.7 前端与验收

前端：Dataset 列表、Case 编辑器、JSONL 导入、创建 Evaluation Run、实时进度、取消、指标报告、失败 Case 列表、单 Case Trace、Revision 对比、发布门禁结果。

- [ ] 每次评测固定 Revision。
- [ ] 每次评测固定 Dataset Snapshot。
- [ ] 每次评测固定 Evaluator Version。
- [ ] 复用现有 Worker 和 Runtime Adapter。
- [ ] 默认不产生真实外部副作用。
- [ ] 安全门禁使用确定性规则。
- [ ] 评测结果可追溯。
- [ ] E6 Gate 能阻断不合格 Revision。

必测：Dataset Snapshot；Revision Digest 校验；Case 修改不影响历史评测；Mock Tool 无真实副作用；Sandbox 资源限制；Evaluator 版本追溯；取消与超时；跨 Space 隔离；安全指标失败阻断；Evaluator 失败不得错误 PASS。

## 7. E8：Lifecycle Productionization

### 7.1 目标

将 E1–E7 能力转化为可运营的企业生产系统：Agent Health、Run/Revision Analytics、Dependency Health、Audit Center、Alert Center、Budget/Quota、Lifecycle Controls、数据治理。不新增 Runtime、队列、权限引擎或独立 Secret 系统。

### 7.2 Agent Health

状态：HEALTHY、DEGRADED、BLOCKED、UNKNOWN。健康状态只是运营信号，不代表调用权限。

计算维度：Published Revision 有效性、Config Compile、依赖可用率、最近 Run 成功率、P95 延迟、超时率、Evaluation 趋势、Connection 状态、Policy Block 事件。

必须返回 computedAt、window、reasonCodes、dataFreshness；数据不足时返回 UNKNOWN，不能误报 HEALTHY。

### 7.3 Analytics 与 Dependency Health

Run Analytics 复用现有 Run / Attempt / Trace，统计成功率、失败率、取消率、P50/P95 延迟、Token、成本、工具调用成功率、依赖失败率、Retry 率、超时率；支持按 Workspace、Space、Bot、Revision、Model、Provider、时间范围查询；不同 Workspace 指标不得混合。

Revision Analytics 对比不同 Revision 的成功率、失败率、平均/P95 延迟、Token、成本、工具错误、评测得分，用于发现质量退化。

Dependency Health 监控 Model Provider、Model、Skill、MCP Server、Computer、Knowledge、Connector；状态 HEALTHY / DEGRADED / UNAVAILABLE / UNKNOWN；只展示连接与依赖状态，不展示 Secret Value 或 Token。

### 7.4 Audit Center

优先复用现有 Audit Log，覆盖 Draft 创建/更新、Revision 创建、Compile、Preflight、Release 创建/激活/暂停/Rollout 调整/Rollback、Evaluation 创建/完成/失败、Gate 结果、Bot 启用/禁用/归档、高风险依赖变化、权限策略阻断。

字段：actor、action、resource、spaceId、timestamp、correlationId、result、reasonCode。禁止写入 Secret、OAuth Token 和敏感用户内容。

### 7.5 Alert Center 与 Quota

告警规则：Run 失败率超阈值、P95 延迟超阈值、依赖连续失败、Model Provider 故障、Evaluation Gate 连续失败、发布后错误率上升、未授权工具调用尝试、预算或成本超限。

要求：去重、抑制、升级、确认、恢复、通知失败重试；复用现有 Notification。

预算/配额支持 Bot 日/月 Token 预算、Workspace 日/月成本预算、最大并发 Run、最大运行时间、Tool Call 数量、Evaluation 并发。预算告警与硬限制必须区分；硬限制必须服务端执行；已有统一 Quota/Billing 时直接复用。

### 7.6 Lifecycle Controls

Bot 生命周期：ACTIVE、SUSPENDED、ARCHIVED，不与 Revision、Release 状态混用。

- SUSPENDED：阻止新 Run；已有 Run 是否继续由明确策略决定。
- ARCHIVED：默认阻止新 Run，保留历史与审计。
- RESUME：恢复前重新检查当前权限、依赖状态、当前策略、Published Revision，不能恢复历史授权。

### 7.7 API、页面与监控

```http
GET /spaces/:spaceId/agents/overview
GET /bots/:botId/health
GET /bots/:botId/health/history
GET /bots/:botId/analytics
GET /bots/:botId/revisions/:revisionId/analytics
GET /bots/:botId/audit-events
GET /spaces/:spaceId/agent-alerts
POST /agent-alerts/:alertId/acknowledge
POST /bots/:botId/suspend
POST /bots/:botId/resume
POST /bots/:botId/archive
```

以上接口映射到现有 Router，不机械新增重复入口。

后台页面：Agent Overview、Agent Detail、Run Analytics、Revision Analytics、Dependency Health、Evaluation Center、Audit Center、Alert Center、Quota & Budget、Lifecycle Controls。企业管理员只能查看管理范围内 Enterprise Workspace 数据，不能读取员工 Personal Workspace 的会话、Memory 或凭证。

统一指标候选：agent_run_total、agent_run_duration_ms、agent_run_failure_total、agent_tool_call_total、agent_dependency_resolution_total、agent_token_usage_total、agent_estimated_cost_total、agent_evaluation_score、agent_policy_block_total。标签控制基数，不将 userId、RunId、Prompt 或任意资源 ID 作为 Prometheus 高基数标签。

初始告警阈值仅作启动建议，需真实流量校准：5 分钟失败率 >10% Warning、>25% Critical；P95 连续 10 分钟高于基线 2 倍 Warning；必需依赖连续 3 次失败 Warning；新版本失败率明显高于旧版本时暂停灰度并告警；跨 Space 越权成功为 Critical Security Event。

### 7.8 安全、可靠性与验收

安全：运营数据默认聚合；Trace 下钻单独授权；Trace 字段级脱敏；企业管理员不得读取员工个人会话和 Memory；审计日志不能由普通 Bot 编辑权限删除；导出单独授权并审计；健康缓存不得作为授权依据；保留周期遵循组织策略。

可靠性：指标采集失败不得影响 Agent Run；Audit 写入失败策略必须明确；高风险操作可要求审计成功后完成；Health 聚合允许异步；告警失败支持重试；Dashboard 查询分页；聚合数据可重建；缓存不能成为权限判断依据。

- [ ] Health 是运营信号，不参与授权决策。
- [ ] 所有统计严格按 Workspace / Space 隔离。
- [ ] Trace 和 Audit 均进行敏感字段过滤。
- [ ] 运营采集故障不影响 Agent 主执行链路。
- [ ] Suspend / Resume / Archive 语义明确。
- [ ] 配额硬限制由服务端执行。
- [ ] 告警支持去重、重试、确认和恢复。
- [ ] Enterprise 管理后台不能访问 Personal 数据。

必测：Health 计算与 UNKNOWN；Workspace / Space 隔离；Trace 脱敏；Export 权限；Suspend 阻止新 Run；已运行 Run 的 Suspend 策略；配额并发扣减；告警去重与重试；观测故障不影响 Runtime；管理员无法访问员工 Personal Workspace。

## 8. 跨阶段 Definition of Done

每个阶段完成前逐项确认：

- [ ] 代码基于最新 HEAD，并记录实施 Commit SHA。
- [ ] Schema Migration 完成，幂等，已 dry-run，含回滚说明。
- [ ] API 具备输入校验和权限检查；客户端身份不得由请求体提供。
- [ ] Repository 查询包含 Workspace / Space Scope。
- [ ] Worker 执行前重新验证当前权限。
- [ ] 正常路径与异常路径测试。
- [ ] 跨 Workspace 越权负向测试。
- [ ] 并发与历史兼容测试。
- [ ] 日志、审计和错误处理完整；敏感字段过滤。
- [ ] 文档与接口类型同步；明确记录未执行的测试。
- [ ] Web、Desktop、Mobile 共享 API 与 contracts；原生端无能力时显式降级。
- [ ] 不新增第二套 Runtime、Queue、Authorization Engine、Tool Gate。
- [ ] 未将 Secret、Token、Credential Payload 写入任何持久化产物。

## 9. 阶段提交与门禁

每个阶段独立提交，提交说明包含：范围、迁移、测试结果、未执行测试、回滚方式。

建议拆分：

- E4.0 执行链路审计和 ADR；E4.1 Binding Schema；E4.2 Run 创建事务绑定；E4.3 Worker Execution Preparation；E4.4 Attempt / Trace；E4.5 Run Detail UI；E4.6 并发、安全和兼容测试。
- E5.0 设置页审计；E5.1 Builder 骨架；E5.2 Instructions / Model / Interaction；E5.3 Tool / Skill / MCP / Computer；E5.4 Compile Report / Diff / Dependency Graph；E5.5 自动保存与并发冲突；E5.6 测试与体验。
- E6.0 发布现状审计和 ADR；E6.1 Release Model / Migration；E6.2 Stable 发布；E6.3 回滚；E6.4 Canary / Rollout；E6.5 发布管理 UI；E6.6 安全与回归测试。
- E7.0 测试框架和 Worker 审计；E7.1 Dataset / Case；E7.2 Evaluation Run；E7.3 Deterministic Evaluators；E7.4 Model-based / Human Review；E7.5 指标报告；E7.6 E6 Gate 集成；E7.7 安全与隔离测试。
- E8.0 Observability / Audit / Usage / Notification / Quota 审计；E8.1 Agent Health；E8.2 Run / Revision Analytics；E8.3 Lifecycle Audit / 管理后台；E8.4 Alert Rules / Alert Center；E8.5 Quota / Budget / Lifecycle Controls；E8.6 可靠性、安全和容量测试。

跨阶段门禁：

1. E4 完成前不得声称 Run 可追溯。
2. E5 完成前不得用 JSON 编辑器替代 Builder 验收。
3. E6 完成前不得把“发布”仅实现为修改 Published Revision 指针。
4. E7 完成前不得以人工抽查代替发布质量门禁。
5. E8 完成前不得把 Health 或缓存当作授权依据。
6. 任何阶段发现前置阶段仅为文档或类型定义，先补齐前置阶段，不越序宣称完成。

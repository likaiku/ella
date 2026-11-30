# ADR：Agent Revision 与生命周期复用现有 Agent Runtime

- 状态：**Proposed（待架构与安全评审）**
- 日期：2026-11-30
- 基线：`fe76436248b1fcd06ebb05bb64cffc1b5bd14d39`
- 关联审计：[Agent V7 现有实现审计](./agent-v7-existing-implementation-audit.md)
- 关联设计：[Workflow V6 Orchestration ADR](./adr-workflow-orchestration.md)
- 生效条件：架构与安全评审通过。通过前只允许文档变更，不新增 `AgentDraft` / `AgentRevision` Prisma Model、Migration，不重构 Bot 主流程或 Run 创建链路。

## Context

Ella 当前用 `Bot` 同时保存 Agent 身份、展示信息和可变执行配置。Run 创建后，执行装配会重新读取 Bot；除显式模型 pin 外，后续 Bot 编辑可能改变尚未执行或恢复后的 Run。`instructionHistory` 只支持指令 undo，`Run.promptVersion` 只是 Prompt 回放指纹，都不能提供完整、不可变的 Agent 配置版本。

V7 要求：

- Draft 与 Published Revision 分离。
- Revision 不可变、可 Digest、可 Diff、可回滚。
- 所有生产 Run 固定 Published Revision。
- 保留现有 Authorization、RLS、Tool Gate、Approval、Secret Broker、Sandbox Policy、Pi Runtime 和 Graphile Worker。
- 兼容存量 Bot、Routine、Channel、Subagent 和未来 Workflow Agent Node。
- 不在 Revision、Run Snapshot、Diff 或日志中保存 Secret 明文。

当前已有三类执行快照和 fail-closed 安全边界，但完整配置固定、依赖 Digest、生命周期审计和跨 Space 约束仍有缺口。

## Decision Drivers

1. 不创建第二套 Agent / Tool Runtime、MCP Client、队列或 Authorization Engine。
2. 生产执行必须可追溯、可复现，不能跟随当前 Draft 或 Bot 最新配置。
3. Draft 编辑必须支持并发控制，不能最后写入静默覆盖。
4. Revision 发布、Bot 当前版本指针和审计必须原子一致。
5. 权限、凭证、Sandbox 和工具可用状态始终实时校验，Revision 不能提权。
6. 存量 Bot 必须平滑迁移，历史 Run 不伪造 Revision。
7. 所有租户数据默认受 RLS 和 Space 归属约束。
8. 每个 Epic 可独立交付、验证和回滚。

## Considered Options

### 方案 A：继续只使用可变 Bot 字段

- 优点：改动最少。
- 缺点：无法提供不可变 Revision、配置 Diff、历史复现和可靠回滚；不满足 V7。
- 结论：拒绝。

### 方案 B：把 Draft JSON 放入 Bot

- 优点：不新增 Draft 表。
- 缺点：当前 Bot 没有稳定 Draft JSON；`expectedSettings` 不是全配置 CAS；会继续混合身份、展示和行为配置，审计与并发边界不清。
- 结论：拒绝作为长期模型。

### 方案 C：独立 Draft 表 + 不可变 Revision 表

- 优点：编辑工作区与发布资产分离；乐观锁、RLS、审计和不可变性边界清晰。
- 缺点：增加表和发布事务；需要完整 Legacy Adapter。
- 结论：**采用**。

### 方案 D：新建平行 Agent 身份与 Runtime

- 优点：表面隔离。
- 缺点：形成双重身份、执行、工具、授权和迁移路径，直接违反仓库与 V7 约束。
- 结论：拒绝。

## Decision

### 1. Bot 继续是 Agent 身份主实体

- 不创建平行 `Agent` 表。
- `Bot` 保存身份、展示、Space 归属、归档状态和关系。
- `Bot` 的行为字段在迁移期可作为 Legacy 输入和展示投影，但不能成为历史 Run 的配置来源。
- Draft / Revision 是配置资产，不是新身份。

### 2. 配置分层

```text
Identity Metadata（Bot）
  name / description / avatar / color / tags / space / archivedAt

Agent Behavior Config（Draft / Revision）
  instructions / model preference / tools / skills / MCP references
  memory / computer / interaction / requested permissions / profile references

Execution Security Context（Run 创建时生成）
  caller / current membership / authorization ceiling / approval policy
  sandbox policy / secret broker handles / live provider availability
```

硬性规则：

- Draft 不能伪造 caller、membership、Authorization、Approval 或 Sandbox Policy。
- `requestedPermissions` 只是声明，不是授权结果。
- Secret 只保存引用；不读取、不返回、不 Digest Secret Value。
- 资源引用必须属于允许的 Space，并通过服务端授权。

### 3. AgentDraft 是独立可变工作区

采用独立 `AgentDraft` 模型，概念字段为：

```text
id / spaceId / botId / updatedByUserId / revision
config / createdAt / updatedAt
```

约束：

- 同一 Bot 最多一个活动 Draft。
- 更新必须携带 `expectedRevision`，冲突返回 Domain `Conflict`，不得静默覆盖。
- Draft 保存与 Publish 是两个操作；自动保存只作用于 Draft。
- Draft 不供生产 Run 读取。
- Playground 如使用 Draft，必须使用可信服务端 test context，并绑定 Draft Digest；不得让客户端声明 test 后绕过安全策略。

### 4. AgentRevision 是不可变发布资产

采用独立 `AgentRevision` 模型，概念字段为：

```text
id / spaceId / botId / revisionNumber / schemaVersion
config / configDigest / dependencySnapshot / validationReport
changeSummary / publishedByUserId / publishedAt / status / createdAt
```

约束：

- 每个 Bot 的 `revisionNumber` 独立递增，首次发布为 1。
- `@@unique([botId, revisionNumber])`。
- 使用 `@@unique([id, botId, spaceId])` 支持复合归属引用。
- 发布后禁止更新 `config`、`configDigest`、`dependencySnapshot` 和 `validationReport`。
- 只允许受控 Deprecate 状态变更，并写审计事件。
- 回滚不是修改旧 Revision，而是把旧内容复制为新 Draft，再发布为新 Revision。
- `dependencySnapshot` 是唯一依赖事实来源；不同时维护重复 JSON 和关系表两份真相。若后续确需规范化依赖表，必须先迁移权威来源。

### 5. Bot 当前版本指针

在 Bot 上使用单一 `publishedRevisionId` 指针。

- 通过复合外键 / 约束保证 Revision 属于同一 Bot 和 Space。
- 不使用无一致性约束的 `publishedRevisionNumber` 副本。
- 当前版本解析优先读指针，不依赖 `MAX(revisionNumber)` 隐式选择。
- 指针、Revision 和审计事件在同一发布事务中更新。

### 6. 发布管线与 Digest

```text
Draft Config
  → Schema Validation
  → Normalize / Canonicalize
  → Resolve Model / Skill / MCP / Capability / Computer
  → Check Space Ownership / Authorization / Availability
  → Check Tool Policy / Approval / Sandbox Compatibility
  → Build Dependency Snapshot
  → Calculate Config Digest + Dependency Digest
  → Persist Immutable Revision
  → Update Bot Published Pointer
  → Append Audit Event
  → Commit
```

规则：

- 发布使用数据库事务；任一校验或写入失败都不更新当前 Published Revision。
- 规范化必须稳定处理 JSON key 和语义数组；不能对有序数组随意排序。
- Digest 覆盖所有影响运行行为的配置和依赖摘要。
- 发布结果返回 Revision ID、Revision Number、Config Digest、Dependency Digest 和校验摘要。
- 发布并发由 Bot 行锁、Draft 乐观锁和唯一约束共同保证，不产生重复 Revision Number。

### 7. 依赖解析与变化策略

- Skill / Capability 尽量固定内容 Digest；MCP 固定 server revision 和显式 allowlist。
- 当前 Skill 无 Digest、普通 Capability version 固定，E3 必须先定义真实内容摘要，不能假装已固定。
- Floating dependency 必须显式标注，牺牲历史可复现性。
- 凭证、授权、服务可用状态和 Sandbox Policy 始终实时检查，不写入 Digest。
- MCP allowlist 是 ceiling；每次 Tool Call 仍由现有 connector 和 Tool Gate 二次校验。
- `allowAllTools=true` 的 Legacy 绑定不得静默转换为新权限。迁移时解析当前工具清单、记录兼容告警并要求确认。

### 8. Run 创建时固定 Revision

为现有 Run 增加：

```text
agentRevisionId
agentConfigDigest
dependencySnapshotDigest
```

保留现有 `promptVersion`、`policySnapshot`、`authorizationSnapshot`、`sandboxPolicySnapshot`。

统一流程：

1. 服务端解析 Space 和调用者。
2. 验证调用者可访问 Bot 和目标 Revision。
3. 未指定版本时解析 Bot 当前 Published Revision，不读取 Draft。
4. 校验 Revision 状态、依赖和 Digest。
5. 生成 Runtime Config 与依赖摘要。
6. 生成现有 Authorization / Policy / Sandbox Snapshots。
7. 同事务写 Run 固定字段。
8. 提交后通过现有 JobPublisher / Graphile Worker 投递。
9. Worker 读取 Run 固定 Revision / Runtime Config，不重读 Bot 当前配置。
10. 每次 Tool Call 继续实时授权、审批和秘密解析。

入口覆盖 Chat、Follow-up、Routine、Workflow Agent Node、Channel、Webhook、Email、Subagent、Voice、Video 和所有异步续跑。Computer 控制操作现有 Run，不新增独立版本解析路径。

### 9. Retry、Resume 与 Subagent

- 新 Run 绑定创建时的 Published Revision。
- 已有 Run 的 retry / resume 默认保留原 Revision。
- “使用最新版本重试”是显式新 Run 语义，需要授权和审计。
- Routine retry 继承原 Run Revision，不跟随最新 Bot。
- Subagent 默认继承父 Run Revision；使用不同 Bot 时绑定同 Space 的显式 Published Revision。
- 子 Run 权限不得大于父 Run ceiling，并继续与当前权限求交。
- 所有 Subagent 继续记录 `delegatedFromRunId` 或现有等价关联。

### 10. Legacy Adapter 与懒迁移

- 新建 Bot 从第一天进入 Draft / Publish。
- 存量 Bot 在首次打开 Builder 或首次生产 Run 时懒迁移。
- 懒迁移必须幂等；并发首次访问只能生成一个初始 Revision。
- 首次打开 Builder 只生成 Draft 和映射报告，不自动发布。
- 首次生产 Run 可在事务中原子物化 Revision 1 并绑定 Run；模糊映射 fail closed，要求先 review。
- 历史 Run 不回填伪造 Revision，只走明确 legacy loader。
- 不长期双写 Bot 行为字段和 Draft JSON 而没有唯一权威来源。
- 无法映射的字段必须记录结构化兼容告警，不得静默丢弃。

### 11. 生命周期

#### 创建

- 同事务创建 Bot 身份和初始 Draft。
- 默认最小能力，不复制个人 Secret 或私有连接器。
- 新 Draft 不自动发布。

#### 复制

- 复制行为配置必须生成新 Draft，不复制 Revision 身份。
- Skill / MCP / Memory / Computer / Routine / Secret 引用逐项选择并重新校验目标 Space 权限。
- Secret 默认不复制，必须重新授权。

#### 归档与恢复

- 继续复用 `Bot.archivedAt`。
- 归档停止新触发，检查活跃 Run、Routine、Webhook、Channel、Workflow 引用和待处理审批。
- 目标语义是默认不强制中断已开始 Run；当前实现会取消活跃 Run，因此迁移期必须保留兼容行为并增加显式选择，默认值由产品与安全评审确认。
- 保留 Routine `resumeOnRestore` 语义。
- 恢复不自动恢复已撤销的 Secret、MCP 授权或成员权限。

#### 删除

- 删除是独立受控操作，不等于归档。
- 不能级联抹掉安全、审批、财务和运行证据。
- E7 前必须定义墓碑、保留、匿名化和外键策略。
- 在保留策略通过评审前，不把删除改造当成 E2 的副作用。

### 12. Authorization、RLS 与安全

- 不新增 Authorization Engine；V7 动作映射到现有 Bot / Tool 权限。
- Draft / Revision / Run 表都显式包含 `spaceId` 并注册 RLS。
- Bot 与 Draft / Revision 使用复合归属约束。
- Skill / MCP / Computer / Capability 引用必须同 Space。
- 所有跨 Space 读取、更新、发布和运行都有服务端授权与 PostgreSQL 负向测试。
- `CapabilityInstall` 当前 RLS 缺口必须在 V7 依赖解析前补齐。
- Revision 不能绕过 Tool Gate、Approval、Secret Broker 或 Sandbox Policy。
- Secret 不出现在 Revision、Diff、日志、API DTO 或测试输出。

### 13. V6 Workflow 兼容

- 当前 V6 只有纯图算法，没有 Workflow Runtime 或 Agent Node 执行路径。
- 未来 Workflow Agent Node 必须固定已发布的 `agentRevisionId`。
- Node Retry 默认固定原 Revision；Workflow 新 Version 不改变正在运行的 Execution。
- 不允许引用 Draft、Bot latest 或运行时跟随最新配置。
- Agent Node 复用现有私有 Thread / Task / Run / Attempt 与 Pi Runtime。
- 本 ADR 不实现 V6，也不假设 V6 已实现。

### 14. UI 与 Contracts

- 使用统一 `@ella/contracts`，Web / Desktop / Mobile 不分叉权限和配置语义。
- 扩展现有 Bot 设置入口和 `@ella/ui-web`，不创建平行 Builder 状态管理。
- Mobile 遵守 `useSave` / `useScreenQuery` / `useScreenHeader` 和原生控件规范。
- 保存 Draft 与 Publish 分离；Publish 前展示配置、权限、依赖和风险差异。
- Diff 只展示 Secret 引用名称和状态，不展示明文。

## Consequences

### Positive

- 生产 Run 具备可追溯、可复现的配置版本。
- Draft 并发编辑和发布事务边界清晰。
- 回滚通过新 Revision 完成，不破坏历史。
- 复用现有执行与安全基础设施，降低旁路风险。
- Legacy Bot 可平滑迁移，历史 Run 不被伪造版本污染。

### Negative / Costs

- 增加 Draft / Revision 表、RLS、索引和发布事务。
- 需要统一分散的 Run 创建入口。
- Skill / Capability Digest 和 Legacy allow-all 迁移需要额外设计。
- 归档与删除的现有行为与 V7 目标存在差异，需要产品和安全决策。
- 迁移期需要监控 Legacy Adapter 命中率和配置不一致。

## Migration and Rollback

- E0 评审前不新增 Schema / Migration。
- E1 先实现 Contracts 和 Legacy Adapter，保持 Run 语义不变。
- E2 再新增 Draft / Revision、RLS、约束和发布事务。
- 应用回滚不得删除已发布 Revision。
- Feature Flag 可关闭 Builder 新入口，但不能破坏已绑定 Revision 的 Run。
- 数据库回滚必须先确认旧代码兼容；不可直接删除 Revision 表。
- E8 才进行分批迁移和 Legacy Adapter 退出。

## Acceptance Gates

进入 E1 前：

- [ ] 架构评审通过本 ADR。
- [ ] 安全评审确认权限、RLS、Secret 和依赖策略。
- [ ] 产品评审确认归档默认行为和删除保留政策。
- [ ] 审计中的 R1-R9 有明确结论。

每个后续 Epic 还必须满足：

- [ ] 独立 Conventional Commit。
- [ ] 变更文件清单、设计说明、Migration、测试命令、真实结果、风险和未完成项齐全。
- [ ] 未执行测试明确标注 `NOT RUN`。
- [ ] 跨 Space 服务端授权和数据库隔离测试通过。
- [ ] 不绕过或弱化现有安全边界。

## Related Decisions

- [Workflow V6 Orchestration ADR](./adr-workflow-orchestration.md)
- [Agent V7 现有实现审计](./agent-v7-existing-implementation-audit.md)

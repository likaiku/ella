# Agent V7 现有实现审计（E0）

- 状态：**CURRENT（源码审计）**；目标方案均为 **PROPOSED**
- 审计日期：2026-11-30
- 源码基线：`fe76436248b1fcd06ebb05bb64cffc1b5bd14d39`
- 范围：Bot 身份与配置、Draft / Revision 缺口、全部 Run 创建入口、Task / Run / Attempt、Pi Runtime、Routine、Channel、Subagent、Skill / MCP / Capability、Authorization、Tool Gate、Secret Broker、Sandbox Policy、RLS、Web / Desktop / Mobile、V6 Workflow 当前实现
- 门禁：本文件不批准实现。E0 完成并经架构与安全评审前，不新增 `AgentDraft` / `AgentRevision` Prisma Model、Migration，不重构 Bot 主流程或 Run 创建链路。

## 1. 结论摘要

1. `Bot` 当前同时承担 Agent 身份、展示信息和可变执行配置，是唯一 Agent 主实体；没有平行 `Agent` 表。
2. 当前没有 `AgentDraft`、`AgentRevision`、Published Revision 指针或 `Run.agentRevisionId`。`instructionHistory` 只是 Bot 指令撤销历史，`Run.promptVersion` 只是 Prompt 回放指纹，都不能当作 Revision。
3. 运行装配会重新读取当前 `Bot`。除显式 `modelPinned` 的模型选择外，后续 Bot 编辑会影响尚未执行的 Run；当前没有“Run 创建时固定完整 Agent 配置”的语义。
4. `Run.policySnapshot`、`authorizationSnapshot`、`sandboxPolicySnapshot` 已存在，并有只冻结一次或 fail-closed 读取机制。V7 必须复用这些边界，不能另建权限、工具或秘密运行时。
5. Run 创建入口分散在 Chat、Follow-up、Routine、Subagent、Bot-to-Bot、Channel、Webhook、Email、Voice 和异步续跑中。E4 需要一个中性的 Revision 绑定入口，但不得另建 Agent Runtime 或队列。
6. Skill 没有内容版本；普通 Capability Install 的版本固定；MCP 有 server revision 和 Bot allowlist，但默认 `allowAllTools=true`。这些依赖不能在 V7 中假装已经具备稳定 Digest。
7. 归档当前会取消活跃 Run，与 V7“默认不强制中断已开始 Run”存在产品差异。删除当前会级联删除 Run / Task / Routine，与 V7 保留审计和运行历史的要求存在明确差距。
8. V6 Workflow 当前只有纯图算法，没有 Workflow 数据模型、执行器或 Agent Node Run 创建路径。未来 Agent Node 必须固定 Published Revision，不能引用 Draft。

详细决策见 [ADR：Agent Revision 与生命周期](./adr-agent-revision-and-lifecycle.md)。该 ADR 当前为 **Proposed（待架构评审）**。

## 2. 基线、证据与边界

### 2.1 基线核验

- 审计读取 GitHub `main` 的 `fe76436248b1fcd06ebb05bb64cffc1b5bd14d39`，提交为 `feat(desktop): render setup with shared UI components`。
- 本地 `HEAD` 为 `1b561c41a9cf829f3b2b2014fb6f1e33a4d56cb8`，只多出 V6 E0 文档；`apps packages infra scripts pnpm-lock.yaml package.json` 与该 GitHub 基线无业务代码差异。
- 主工作树存在大量无关未提交改动。本审计使用基线的只读归档快照核对源码，没有清理、覆盖或纳入这些改动。
- 下文 `sourceRef` 均相对上述基线提交。`CURRENT` 表示已由源码确认；`GAP` 表示当前缺失；`PROPOSED` 表示尚未实现的目标设计。

### 2.2 不可突破的现有边界

| 边界           | 当前实现                                                      | V7 约束                                               |
| -------------- | ------------------------------------------------------------- | ----------------------------------------------------- |
| Authorization  | 角色 / 部门 / Policy、Run authorization ceiling、实时成员校验 | Revision 和 Draft 都不能授予权限；继续使用现有引擎    |
| RLS            | Space 上下文与模型级 row security                             | 新表必须注册 RLS；跨 Space 必须有 PostgreSQL 负向测试 |
| Tool Gate      | Tool 定义、Run 权限、Approval、目标资源检查                   | 每次 Tool Call 继续实时检查，Revision 不绕过          |
| Secret Broker  | Run 绑定 immutable sandbox policy、handle 原子消费            | 只保存 Secret 引用；Revision / Diff / 日志不保存明文  |
| Sandbox Policy | Run 快照缺失或损坏时 fail closed                              | 不回退到可变 provider 设置                            |
| Agent Runtime  | Task → Run → Attempt → Pi Runtime                             | 不新增第二套 Runtime                                  |
| Job Queue      | JobPublisher / Graphile Worker / Reconciler                   | 不新增第二套队列或轮询主路径                          |
| MCP Client     | 现有 connector 与执行期 assignment / revision 校验            | 不新增第二套 MCP Client                               |

## 3. 当前架构

```mermaid
flowchart TD
  UI[Web / Desktop / Mobile] --> API[API Router + Authorization]
  API --> BOT[Bot mutable configuration]
  API --> TASK[Task]
  TASK --> RUN[Run]
  RUN --> JOB[JobPublisher / Graphile Worker]
  JOB --> ASSEMBLY[Run assembly]
  ASSEMBLY --> BOT
  ASSEMBLY --> SNAP[Policy / Authorization / Sandbox snapshots]
  ASSEMBLY --> DEPS[Skill / MCP / Capability / Model / Memory]
  ASSEMBLY --> PI[Existing Pi Agent Runtime]
  PI --> GATE[Tool Gate + Approval]
  GATE --> BROKER[Secret Broker]
  GATE --> EFFECT[External effects]
  RUN --> EVENTS[Thread events / Realtime]
```

图中 `ASSEMBLY --> BOT` 是当前关键缺口：执行期读取可变 Bot，而不是 Run 固定的不可变 Agent Revision。

## 4. Bot 身份、配置与并发现状

### 4.1 Bot 是唯一身份主实体

`packages/db/prisma/schema.prisma:1166-1247` 定义 `Bot`。它同时包含：

- 身份与展示：`name`、`description`、`color`、`avatarSet`、`avatarSetPinned`、`pinned`、`position`、`sectionId`。
- 指令与模型：`instructions`、`instructionHistory`、`modelProvider`、`modelId`、`thinkingLevel`。
- 能力：`disabledBuiltinTools`、`computerId`、`computerSwitching`、`voiceId`、`autoSpeak`。
- 行为：`notifyOnFinish`、`replyMode`、`memoryScope`、`teamChatAmbientEnabled`、`teamChatRules`、`crossSpaceCommunication`、`dailyCheckIns`、`fleetManagement`。
- 生命周期与关系：`archivedAt`、`parentBotId`、`spawnKey`、`webhookSecretId`、Routine / Skill / MCP / Vault / Messaging 关系。

**结论：**V7 应继续复用 `Bot`，不创建平行 `Agent` 身份表。Draft / Revision 是配置资产，不是新身份。

### 4.2 `instructionHistory` 不是 Revision

`packages/db/src/bots/bot-instructions.ts` 在事务中锁定 Bot，使用 `expectedInstructions` 做指令冲突检测，并保存最多 20 条被替换的旧指令用于 undo。它不覆盖模型、工具、MCP、Memory、Safety 或依赖，也没有发布人、发布状态或 Digest。

### 4.3 Bot 更新不是全配置 CAS

`packages/db/src/bots/bot-update.ts` 的 `expectedSettings` 只覆盖：

```text
modelProvider | modelId | thinkingLevel | autoSpeak | voiceId | avatarSetPinned
```

这不是完整配置的乐观锁。`bot.updated` Thread 事件只覆盖部分更新，不能替代生命周期审计。V7 Draft 需要独立、明确的 `expectedRevision` 并发控制。

### 4.4 当前安全审计缺口

`apps/api/src/auth/security-audit.ts:19-105` 的 `AUDITED_PROCEDURES` 覆盖 credential、MCP、capability、secret、approval 等，但不覆盖 Bot create / update / archive / restore / remove。E2 / E7 必须把发布和生命周期操作纳入可审计事件，不能只写 Thread 事件。

## 5. Bot 字段到 AgentBehaviorConfigV1 的映射

下表的“目标归属”是 PROPOSED。身份字段继续由 Bot 保存；行为配置由 Draft / Revision 保存；执行安全上下文仍由 Run 创建时生成。

| 当前字段 / 资源                                                 | 当前语义                               | V7 目标                                           | 映射与风险                                                               |
| --------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------ |
| `name`                                                          | Bot 展示名                             | `metadata.displayName` + Bot 投影                 | 发布时从 Bot 身份投影到配置；历史 Revision 保留发布时名称快照            |
| `description`                                                   | Bot 描述                               | `metadata.description` + Bot 投影                 | 同上                                                                     |
| `color` / `avatarSet` / `avatarSetPinned`                       | 身份展示                               | Bot Identity Metadata                             | 不进入行为 Digest；Revision 可保存展示投影用于历史查看                   |
| `tags`                                                          | 当前无字段                             | `metadata.tags`                                   | GAP；E1 定义默认空数组与校验                                             |
| `instructions`                                                  | 当前系统指令                           | `instructions.system`                             | 直接映射；限制长度 / 编码，禁止 Secret 模板                              |
| `instructionHistory`                                            | 最多 20 条 undo                        | 不映射为 Revision                                 | 保留旧 UI undo；不得用它生成历史 Revision                                |
| `modelProvider` / `modelId`                                     | 可空模型 pin                           | `model.provider` / `model.modelId`                | 两者存在时 `mode=pinned`，否则 `mode=inherit`；运行时仍检查许可和凭证    |
| `thinkingLevel`                                                 | 推理偏好                               | `model.thinkingLevel`                             | 可空映射；非法值阻止发布                                                 |
| 无                                                              | 模型 fallback 策略                     | `model.fallbackPolicy`                            | GAP；默认 `disabled`，不得隐式改变旧行为                                 |
| `disabledBuiltinTools`                                          | 禁用内置工具列表                       | `capabilities.builtinTools`                       | 需要内置工具目录生成完整 `{id, enabled}`；未知 ID 报兼容告警             |
| `AgentSkill` / `AgentSkillSpace`                                | Space 技能与跨 Space 可用范围          | `capabilities.skills[]`                           | 只引用同 Space 可见资源；当前无内容 Digest，需 E3 定义解析策略           |
| `TaughtSkill`                                                   | Bot 级演示 / playbook                  | 不直接映射为 Skill 引用                           | 与 `AgentSkill` 不同；需要独立兼容说明，不能静默当作已安装 Skill         |
| `BotMcpServer`                                                  | MCP 绑定与 allowlist                   | `capabilities.mcpServers[]`                       | 校验同 Space 归属；显式解析 allowlist；实时 Tool Gate 不省略             |
| `allowAllTools=true`                                            | 当前默认允许全部工具                   | V1 仅显式 `allowedTools[]`                        | 不得把“全部”静默扩权；迁移时解析当前清单、记录告警并要求确认             |
| `CapabilityInstall` / `CapabilityInstallSpace`                  | 能力安装与 Space 可用范围              | 依赖快照 / 可选 capability 引用                   | 普通 install 的 `version` 固定为 `1.0.0`，不能当内容版本；需 Digest 策略 |
| `computerId`                                                    | Bot 默认 Computer                      | `capabilities.computer.computerId`                | 必须同 Space；运行期继续检查状态、lease 和 Sandbox Policy                |
| `computerSwitching`                                             | Computer 切换状态                      | 不直接进入 Config                                 | 属于运行时状态，不是配置权限                                             |
| `memoryScope`                                                   | Memory scope                           | `memory.mode` / `memory.policyRef`                | 只映射已有值；无法表达的 scope 记录告警，不得猜策略                      |
| `replyMode`                                                     | 回复模式                               | `interaction.replyMode`                           | 直接映射并校验枚举                                                       |
| `autoSpeak`                                                     | 自动语音                               | `interaction.autoSpeak`                           | 直接映射                                                                 |
| `voiceId`                                                       | Voice 资源引用                         | `interaction.voiceId`                             | 校验归属与可用性；不保存凭证                                             |
| `notifyOnFinish`                                                | 完成通知                               | `interaction.notifyOnFinish`                      | 直接映射                                                                 |
| `teamChatAmbientEnabled` / `teamChatRules`                      | 团队会话行为                           | V1 兼容扩展或显式未映射项                         | Contract 未定义专用字段；不得静默丢弃，E1 需决定兼容扩展                 |
| `crossSpaceCommunication` / `dailyCheckIns` / `fleetManagement` | 协作 / 运营开关                        | 未在 V1 Contract 中定义                           | 保持旧入口可读；进入 Builder 前必须定义兼容映射或告警                    |
| `requestedPermissions`                                          | 当前无统一字段                         | `safety.requestedPermissions`                     | 只声明需求，不构成授权；继续走现有 Policy                                |
| Approval / Network Profile                                      | 由 Space / Deployment / Run 策略决定   | `safety.approvalProfileRef` / `networkProfileRef` | 只能引用已存在且授权的策略；不能由 Draft 伪造                            |
| Secret 引用                                                     | `webhookSecretId`、Vault、BotSecret 等 | 仅引用 ID / 非敏感 ref                            | 不读取、不返回、不 Digest Secret Value；继续由 Broker 解析               |
| `archivedAt`                                                    | 生命周期状态                           | Bot 生命周期                                      | 不进入行为 Config；保留 `resumeOnRestore` 语义                           |
| `parentBotId` / `spawnKey`                                      | Subagent 关系与幂等                    | Bot 关系元数据                                    | 不进入行为 Config；Subagent 权限仍不超过父 Run                           |

**迁移原则：**无法映射的字段必须产生结构化兼容告警和 review 项，不得静默丢弃，也不得为了“完整迁移”自动提权。

## 6. 当前执行固定语义

### 6.1 Task / Run / Attempt 与三类快照

`packages/db/prisma/schema.prisma:1447-1546` 中，Task 和 Run 都只关联 `botId`。Run 已有：

```text
modelProvider / modelId / thinkingLevel / modelPinned
promptVersion
policySnapshot
authorizationSnapshot
sandboxPolicySnapshot
delegatedFromRunId / routineId / retryOfRunId
```

三类快照是 V7 应复用的执行安全证据：

- `freezeRunToolPolicy` 只在 `policySnapshot IS NULL` 且 lease / fence 匹配时冻结：`packages/db/src/runs/run-policy.ts:134-165`。
- `freezeRunAuthorization` 同样只冻结一次：`packages/db/src/runs/run-authorization.ts:113-147`。
- `readRunSandboxPolicy` 使用严格 JSON 读取，缺失或损坏时失败关闭：`packages/db/src/runs/run-sandbox-policy.ts:9-31`。

### 6.2 执行期重新读取 Bot

`packages/adapters/src/runs/assembly/run-assembly-records.ts:178-268` 并行读取当前 Bot、Computer、Thread、Task、模型、Memory、Skill、MCP 等。关键调用是：

```ts
deps.prisma.bot.findUniqueOrThrow({
  where: { id: run.botId },
  include: { computer: true },
});
```

**影响：**Bot 配置在 Run 创建后、Claim 前或恢复后发生变化，旧 Run 可能使用新配置。V7 E4 必须让 Worker 读取 Run 固定的 Revision / Runtime Config，而不是当前 Bot。

### 6.3 模型固定的真实范围

`packages/adapters/src/models/model-selection.ts:1063-1089` 的 `runModelChoice` 只有在 `run.modelPinned=true` 且模型字段有效时才使用 Run 模型，否则跟随 Bot。Routine 可通过 `routineRunModelPin` 固定模型。

**结论：**模型 pin 不是完整 Agent Revision；Instructions、工具、Skill、MCP、Memory 和 Safety 仍可能漂移。

### 6.4 `promptVersion` 不是 Revision

`packages/adapters/src/runs/assembly/prompt-version.ts:30-135` 的指纹覆盖 Prompt 源版本、历史格式、上下文策略、工具定义、Computer Prompt、任务目录和消息 / Voice 模板等，不覆盖 Bot instructions、模型权限或 Revision。

`packages/adapters/src/runs/turn/run-model-turn.ts:56-65` 在每次模型 turn setup 后写入 `promptVersion`。它用于 eval 和结果统计，不是生产配置选择依据，不能复用为 `agentRevisionId`。

## 7. Run 创建入口清单与固定策略

### 7.1 入口清单

| 类别                                         | 当前入口                         | sourceRef                                                                                                                                                                                                                   | V7 固定要求                                         |
| -------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 普通 Chat DM / 群聊                          | 用户消息创建 Thread / Task / Run | `apps/api/src/threads/thread-target.ts:860,1113`                                                                                                                                                                            | 创建时解析当前 Published Revision                   |
| Follow-up / reaction / steering continuation | 在现有 Thread 上继续或创建 Run   | `apps/api/src/routes/threads.ts:481`；`packages/db/src/threads/thread-steering.ts:327`                                                                                                                                      | 新 Run 绑定新 Revision；已有 Run 不换版本           |
| 手动 retry                                   | Run Control 重试                 | `apps/api/src/threads/run-controls.ts:450`                                                                                                                                                                                  | 默认继承原 Run Revision；显式新版本需授权和审计     |
| Bot intro / taught-skill test                | Bot 测试执行                     | `apps/api/src/routes/bots.ts:321`；`apps/api/src/bots/taught-skills.ts:532`                                                                                                                                                 | 生产测试绑定 Published；Playground 另走测试配置     |
| MCP connected                                | MCP 授权后的连接 Run             | `apps/api/src/integrations/mcp-approval.ts:273`                                                                                                                                                                             | 绑定 Published，保留 MCP 实时校验                   |
| Routine 定时 / test                          | Routine 创建 Task / Run          | `packages/adapters/src/runs/assembly/run-routines.ts:315,497`；`apps/api/src/routines/routines.ts:292`                                                                                                                      | 创建时固定 Revision；调度重放不跟随最新 Bot         |
| Routine retry                                | 失败 Routine 重试                | `packages/adapters/src/runs/assembly/run-routines.ts:396-517`                                                                                                                                                               | 继承原 Revision，除非显式升级                       |
| Strategic initiative                         | 主动 Initiative Run              | `packages/adapters/src/routines/strategic-initiative.ts:245`                                                                                                                                                                | 同 Routine                                          |
| Background helper / helper result            | 私有 helper 与结果 Run           | `packages/adapters/src/tasks/background-helpers.ts:219,431`                                                                                                                                                                 | 继承父 Run Revision 或显式 Published；权限不得扩大  |
| Spawn child Bot                              | `spawnKey` 幂等创建子 Run        | `packages/adapters/src/bots/child-bots.ts:242`                                                                                                                                                                              | 同 Space Published；记录 delegation                 |
| Bot-to-Bot                                   | Bot 消息触发                     | `packages/adapters/src/messaging/bot-messages.ts:293`                                                                                                                                                                       | 固定目标 Bot Revision                               |
| Agent connection                             | 连接器驱动的 Agent 调用          | `packages/adapters/src/bots/agent-connections.ts:417`                                                                                                                                                                       | 固定目标 Bot Revision                               |
| Group handoff                                | 群聊交接                         | `packages/adapters/src/bots/group-handoff.ts:191`                                                                                                                                                                           | 固定目标 Bot Revision                               |
| 外部 Messaging / Channel / TeamChat          | 入站消息创建 Run                 | `packages/db/src/threads/events.ts:585`；`apps/api/src/messaging/messaging-inbound.ts:797,1575`                                                                                                                             | Gateway 只传 intent；服务端解析 Revision            |
| Webhook / Email / message-routine            | 外部触发                         | `apps/api/src/webhooks/webhook-inbound.ts:289,316`；`apps/api/src/email/email-inbound.ts:76-100`                                                                                                                            | 归档拒绝逻辑保留；固定 Published                    |
| Voice / Call                                 | 通话与语音 Run                   | `apps/api/src/routes/threads.ts:624,667`                                                                                                                                                                                    | 最终创建 Run 时统一绑定                             |
| Video / Cloud Agent / Purchase / Ticket 续跑 | 异步结果唤醒原执行               | `packages/adapters/src/media/media-video-poll.ts:317`；`packages/adapters/src/cloud-agents/cloud-agent-poll.ts:372`；`packages/adapters/src/payments/purchase-poll.ts:151`；`packages/adapters/src/tasks/ticket-wake.ts:43` | 不创建新版本语义；继续原 Run 固定配置               |
| Computer 控制                                | 操作现有 Run                     | 当前没有独立 Run 创建点                                                                                                                                                                                                     | 不新增 Revision 解析入口                            |
| Workflow Agent Node                          | 当前未实现                       | `packages/core/src/workflows/workflow-graph.ts:1-216` 仅为图算法                                                                                                                                                            | 未来必须固定 `agentRevisionId`，禁止 Draft / latest |

### 7.2 统一固定策略（PROPOSED）

```text
服务端解析 Space / Caller
  → 校验 Bot 访问与目标 Revision 权限
  → 未指定版本时解析 Bot 当前 Published Revision
  → 校验 Revision 状态、依赖与配置 Digest
  → 生成 Runtime Config 与 Dependency Digest
  → 生成现有 Authorization / Policy / Sandbox Snapshots
  → 同事务写 Run.agentRevisionId / agentConfigDigest / dependencySnapshotDigest
  → 提交后通过现有 JobPublisher 投递
  → Worker 只读 Run 固定配置，不重读 Bot 当前配置
```

规则：

- Draft 永远不供生产 Run 读取。
- Run 创建后不因发布新 Revision 而换版本。
- Retry / resume 默认保留原 Run 的 Revision；“使用最新版本重试”是显式新 Run 语义。
- Subagent 使用不同 Bot 时必须绑定目标 Bot 的同 Space Published Revision，且权限取父 Run ceiling 与当前权限的交集。
- 每次 Tool Call 仍执行实时 Authorization、Tool Gate、Approval、MCP allowlist 和 Secret Broker 校验。

## 8. 依赖、授权与秘密边界

### 8.1 Skill / MCP / Capability

| 资源                     | 当前事实                                                                   | V7 风险 / 要求                                              |
| ------------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `AgentSkill`             | 有 Space / User / install / availability，无 version / digest；内容可更新  | 不能声称已固定；E3 需定义内容 Digest 或明确 floating 模式   |
| `TaughtSkill`            | Bot 级演示 / playback 记录                                                 | 不等于已安装 Skill；不得直接映射为可执行 Revision 依赖      |
| `BotMcpServer`           | `allowAllTools` 默认 true，`allowedTools` JSON                             | 迁移必须显式解析 allowlist，不能静默扩权                    |
| `McpServer`              | 有 `revision`、enabled、allBots、availability                              | 执行期 connector 仍检查 assignment、allowlist、revision     |
| `CapabilityInstall`      | 有 version / digest / config / secretId；普通 install version 固定 `1.0.0` | version 不能当内容版本；需复用真实 digest                   |
| `CapabilityInstallSpace` | 有 Space availability                                                      | `CapabilityInstall` 本体未在 RLS 模型列表中发现，需安全评审 |

MCP 执行期二次校验见 `packages/adapters/src/mcp/mcp-connector.ts:742-846`。Revision 中的 allowlist 只是 ceiling，不能绕过实时检查。

### 8.2 Authorization 与 Tool Gate

- 当前权限目录没有 `agent:*`：`packages/contracts/src/authorization/authorization.ts:12-47`。V7 应映射到现有 `bot:create/manage/delete/run`、`tool:use/execute` 等，不另建引擎。
- Tool 授权按 effect 映射权限并检查目标资源：`packages/adapters/src/runs/tools/tool-authorization.ts:86-131`。
- 执行期读取 Run authorization snapshot，并解析当前 membership；有效权限是当前权限与 Run ceiling 的交集：`packages/adapters/src/runs/tools/tool-authorization.ts:347-420`。
- `requestedPermissions` 只是声明。Draft / Revision 不得直接提升实际 Authorization。

### 8.3 Secret Broker / Sandbox

- Broker handle 绑定 Run 的 immutable sandbox policy，要求 strict + broker + default-deny + allowed target：`packages/adapters/src/secrets/broker/secret-broker.ts:58-150`。
- handle 先原子消费，再校验 origin、Run policy 和 destination：`packages/adapters/src/secrets/broker/secret-broker.ts:178-249`。
- Revision / Run 新增字段只能保存引用和 Digest，不能保存 Token、OAuth Code、私钥、连接串或 Secret Value。
- Sandbox snapshot 继续严格读取并 fail closed，不能回退到当前可变设置。

## 9. RLS 与跨 Space 隔离

### 9.1 已有机制

`packages/db/src/database/row-security.ts:104-210` 注册 Secret、AgentSkill、MCP assignment、Computer、Bot、Run 等模型。`packages/db/src/database/row-security.postgres.test.ts:588-700` 已有跨 Space / tenant 拒绝和 broker bypass 负向测试。

### 9.2 已确认缺口

1. `CapabilityInstall` 不在 `ROW_SECURITY_MODELS`，migration 检索未发现 `capability_installs` 的 RLS enable / policy。
2. `packages/db/prisma/migrations/20261029150000_space_availability/migration.sql` 的 availability join 只有单列资源 FK。
3. `BotMcpServer` 与 `Bot.computerId` 缺少复合归属约束，不能仅靠应用层保证引用属于同一 Space。
4. `apps/api/src/integrations/mcp-agents.postgres.test.ts:149-162` 覆盖非 owner 拒绝，但没有专门覆盖“资源归属错配”的数据库约束负向测试。

**E2 门禁：**Draft / Revision 必须有 `spaceId`、RLS、Bot 复合归属约束和跨 Space PostgreSQL 测试。E3 解析 Skill / MCP / Computer 时也必须验证同 Space 归属。

## 10. 生命周期、复制、导入导出

| 操作      | 当前实现                                                                                                                       | 与 V7 的差距                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Archive   | `packages/adapters/src/bots/child-bots.ts:353-440` 锁定 Bot、取消活跃 Run、关闭 Routine、设置 `resumeOnRestore`、释放 Computer | V7 默认只停止新触发，不强制中断已开始 Run；需要产品评审，不得静默改语义                 |
| Restore   | `apps/api/src/routines/routine-resume.ts` 只恢复当前用户、`resumeOnRestore=true` 的 recurring Routine                          | 必须保留；不能恢复已撤销权限 / 凭证                                                     |
| Delete    | `packages/adapters/src/bots/child-bots.ts:442-580` 取消活跃 Run、写 `BotDeletion` 墓碑后删除 Bot                               | Schema cascade 会删除 Run / Task / Routine；V7 要求保留审计与运行证据，需要独立受控策略 |
| Duplicate | `apps/api/src/routes/bots.ts:388-424` 只复制部分 Bot 字段，MCP assignment 在事务后单独写入                                     | Skill、Memory policy、Safety、Secret 等不完整；不能直接满足 V7                          |
| Import    | `apps/api/src/bots/agent-import.ts:420-769` 使用 importKey + requestDigest 幂等，Bot / Memory / Skill / MCP / Routine 同事务   | 可作为 Legacy Adapter 与导入校验基础                                                    |
| Export    | `apps/api/src/routes/content.ts:498-551` 只导出名称、指令、Memory、Routine、files、history                                     | 不包含完整行为配置；不得伪装为 Revision 导出                                            |

删除权限当前为 Bot 创建者或 Space owner；任何成员可 archive：`apps/api/src/bots/bot-removal.ts`。V7 生命周期操作必须复用现有 Authorization，并在服务端审计。

## 11. 前端与 Contracts 边界

- Web Bot 设置主面板：`apps/web/src/pages/shell/bots/bot-panel.tsx`，当前保存名称、指令、模型、工具、Computer、Voice 等 patch。
- Mobile Bot 设置：`apps/mobile/app/bot-settings.tsx`。E5 必须遵守仓库 `useSave` / `useScreenQuery` / `useScreenHeader` 规范，不新增平行状态管理。
- Desktop 承载 Web UI，不维护独立 Agent 权限或配置逻辑。
- E5 应扩展现有 Bot 设置入口和 `@ella/ui-web`，不创建与 Web / Mobile 分叉的 Contracts。
- Builder 的保存与发布必须是两个动作；Draft 自动保存不得自动发布。

## 12. V6 Workflow 当前事实与兼容方案

### 12.1 当前事实

- `packages/core/src/workflows/workflow-graph.ts:1-216` 只有纯类型与图算法：`agent / model / condition / approval / output`、ready 计算、condition、loop 和坐标入口。
- Schema 中没有 Workflow / WorkflowExecution / WorkflowRun models。
- Migrations 中没有 Workflow 表。
- 没有 Agent Node executor、Workflow Run 创建路径或 Revision 引用。

### 12.2 兼容方案（PROPOSED）

- V6 ADR 与 V7 ADR 均保持 Proposed，不能互相暗示已获实现授权。
- 未来 Workflow Agent Node 必须保存已发布的 `agentRevisionId`，执行时校验同 Space、状态和实时权限。
- Node Retry 默认固定原 Revision；Workflow 发布新 Version 不改变正在运行的 Execution。
- 不允许 Node 引用 Draft、Bot latest 或运行时跟随最新配置。
- Agent Node 继续复用现有私有 Thread / Task / Run / Attempt 与 Pi Runtime，不创建第二套执行层。
- 在 V6 真正实现前，不修改不存在的 Workflow Agent Node；E4 只预留统一 Run Binding 合约。

## 13. Legacy Bot 懒迁移方案（PROPOSED）

### 13.1 原则

- 不要求一次 Migration 为所有 Bot 生成 Revision。
- 新建 Bot 从第一天进入 Draft / Publish。
- 存量 Bot 在首次打开 Builder 或首次生产 Run 时懒迁移。
- 懒迁移必须幂等；并发首次访问只能生成一个初始 Revision。
- 模糊映射进入 review，不自动发布。
- 历史 Run 不回填伪造 Revision，只走明确 legacy loader。

### 13.2 首次打开 Builder

1. 在事务中锁定 Bot，检查是否已有 Draft / 初始 Revision。
2. 通过 Legacy Adapter 读取当前 Bot 配置并生成 Draft。
3. 生成结构化映射报告：已映射、默认值、未映射、需确认。
4. 若存在 `allowAllTools`、未知 builtin、无法表达的 memory / safety 字段，要求用户 review。
5. 保存 Draft，不自动发布。

### 13.3 首次生产 Run

1. Run 创建服务在事务中锁定 Bot。
2. 若没有 Published Revision，用 Legacy Adapter 原子物化 Revision 1。
3. 将 Revision、当前 Bot 指针、Run 绑定和审计事件同事务提交。
4. 只有完全可映射的配置可自动物化；模糊映射 fail closed 并提示先完成 Builder review。
5. Worker 只读取 Run 固定 Revision。

### 13.4 唯一权威来源

- 发布后的 Revision 是历史运行依据。
- Bot 展示字段可以是投影 / 缓存，不能成为历史 Run 配置来源。
- 不长期双写 Bot 行为字段与 Draft JSON 而没有唯一权威来源。
- 迁移期如需双写，必须定义字段映射、事务边界、差异监控和退出日期。

## 14. 风险与待评审决策

| ID  | 风险 / 决策                | 建议                                                                                 | 评审门禁               |
| --- | -------------------------- | ------------------------------------------------------------------------------------ | ---------------------- |
| R1  | Draft 独立表还是 Bot JSON  | 采用独立 `AgentDraft` 表；当前 Bot 无稳定 Draft JSON，且缺少全配置 CAS               | 架构评审               |
| R2  | Bot 当前版本指针           | 采用 `publishedRevisionId` + `[id, botId, spaceId]` 复合约束；不维护多个当前版本字段 | 架构 + DB 评审         |
| R3  | 归档取消活跃 Run           | 保留现有行为作为兼容开关，新增“仅停止新触发”选项；默认值需产品确认                   | 产品 + 安全评审        |
| R4  | 删除级联运行历史           | 在 E7 前定义墓碑 / 保留 / 匿名化策略；不得直接删除安全与运行证据                     | 安全 + 法务 / 产品评审 |
| R5  | Skill 无 Digest            | E3 定义内容 Digest；无法固定时显式标记 floating，不假装可复现                        | 架构评审               |
| R6  | CapabilityInstall RLS 缺口 | 在 V7 使用前补齐 RLS 和跨 Space 测试                                                 | 安全评审               |
| R7  | MCP allow-all 迁移         | 解析显式 allowlist 并记录告警；不得静默扩权                                          | 安全评审               |
| R8  | 未映射 Bot 字段            | E1 定义兼容扩展或明确告警；不得静默丢弃                                              | 产品 + 架构评审        |
| R9  | V6 尚未实现                | 不按设计稿改代码；仅约定未来 Agent Node 固定 Revision                                | V6 / V7 联合评审       |

## 15. E0-E8 状态

| Epic                                       | 状态           | 说明                                                                      |
| ------------------------------------------ | -------------- | ------------------------------------------------------------------------- |
| E0 只读审计与 ADR                          | **完成待评审** | 两份文档、映射、Run 入口、Legacy 与 V6 兼容方案已落盘；验证结果见第 16 节 |
| E1 Config Contract / Legacy Adapter        | 未开始         | 评审通过前禁止实施                                                        |
| E2 Draft / Revision Persistence            | 未开始         | 禁止新增 Model / Migration                                                |
| E3 Config Compiler / Dependency Resolver   | 未开始         | 依赖 Digest 与 RLS 缺口需先决策                                           |
| E4 Run Revision Binding                    | 未开始         | 禁止重构 Run 创建链路                                                     |
| E5 Agent Builder UI                        | 未开始         | 复用现有 Bot 设置与共享 UI                                                |
| E6 Playground / Test Run                   | 未开始         | 复用 Pi Runtime，副作用默认隔离                                           |
| E7 Lifecycle / Import / Export / Analytics | 未开始         | 归档 / 删除政策待评审                                                     |
| E8 灰度、迁移与生产化                      | 未开始         | Legacy Adapter 不得提前切断                                               |

## 16. 验证记录

本节只记录真实验证结果。未执行项目明确标记 `NOT RUN`，不以静态审计代替测试。

| 验证项                  | 命令                                                                                                                                                                                                                                                               | 结果                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 文档格式与空白          | `corepack pnpm exec biome check docs/architecture/agent-v7-existing-implementation-audit.md docs/architecture/adr-agent-revision-and-lifecycle.md docs/architecture/README.md`                                                                                     | **PASS**：Biome 无错误；`git diff --check` 无输出                                         |
| 文档本地链接            | Node 脚本检查三份 Markdown 文档的相对链接目标                                                                                                                                                                                                                      | **PASS**：3 份文档的本地链接全部存在                                                      |
| Bot 指令并发测试        | `corepack pnpm exec vitest run packages/db/src/bots/bot-instructions.test.ts`                                                                                                                                                                                      | **PASS**：5/5                                                                             |
| Run 授权 / 策略相关测试 | `corepack pnpm exec vitest run packages/db/src/bots/bot-instructions.test.ts packages/db/src/runs/run-authorization.test.ts packages/db/src/runs/run-policy.test.ts packages/db/src/runs/run-sandbox-policy.test.ts packages/db/src/database/row-security.test.ts` | **FAIL**：54/57 通过；`run-policy.test.ts` 3 项在未改动基线代码上因测试桩缺少事务接口失败 |
| PostgreSQL RLS 负向测试 | `VERIFY_DATABASE=1` 且配置测试数据库后执行 `row-security.postgres.test.ts`                                                                                                                                                                                         | **NOT RUN**：需要测试数据库，不以普通单测替代                                             |
| MCP PostgreSQL 测试     | `VERIFY_DATABASE=1` 且配置测试数据库后执行 `mcp-agents.postgres.test.ts`                                                                                                                                                                                           | **NOT RUN**：需要测试数据库                                                               |
| 全量 `pnpm checks`      | `corepack pnpm checks`                                                                                                                                                                                                                                             | **FAIL**：172/176 通过；4 项失败均在干净基线复现，涉及相对 import 与三个既有 ratchet      |
| 全量 Vitest / E2E       | 全量测试与 Web / Desktop E2E                                                                                                                                                                                                                                       | **NOT RUN**：E0 仅文档变更，按仓库约定 E2E 留 CI                                          |

定向测试失败文件与审计基线 `fe76436248b1fcd06ebb05bb64cffc1b5bd14d39` 无差异；本 E0 未修改业务代码或测试。失败不能被描述为通过，也不在本 Epic 中顺带修复。

## 17. 评审通过后的下一步

1. 评审本审计与 ADR，确认 R1-R9。
2. 将 ADR 从 Proposed 改为 Accepted，并记录评审结论。
3. 进入 E1：定义 `AgentBehaviorConfigV1` Contracts 与 Legacy Adapter；不改变 Run 执行语义。
4. E1 单独提交并通过测试后，才可进入 E2 的 Schema / Migration 设计。

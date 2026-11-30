# Agent V7 E2：Draft / Revision 现有实现审计

- 状态：**CURRENT（源码审计基线）**
- 日期：2026-11-30
- 审计基线：`17139852cf23a06da06e03fac442bcfde54f922f`
- 关联设计：Ella V7 Agent Lifecycle 实施文档（用户提供的仓库外附件，2026-11-30）
- 关联 E0：[Agent V7 现有实现审计](./agent-v7-existing-implementation-audit.md)
- 关联 E0 ADR：[Agent Revision 与生命周期](./adr-agent-revision-and-lifecycle.md)
- 关联 E2 ADR：[Agent Draft / Revision](./adr-agent-draft-revision.md)

> 本报告只审计 HEAD 已跟踪内容。主工作树存在大量无关未提交改动，未作为本报告证据，也未修改。

## 1. 结论

| 能力                              | 当前状态 | 结论                                                                                     |
| --------------------------------- | -------- | ---------------------------------------------------------------------------------------- |
| Bot 作为唯一 Agent Identity       | CURRENT  | 继续复用 `Bot`，不新建平行 `Agent` 表                                                    |
| Task → Run → Attempt → Pi Runtime | CURRENT  | 继续作为唯一执行链                                                                       |
| Draft / Revision 数据模型         | MISSING  | Prisma 中没有 `BotDraft`、`BotRevision` 或等价模型                                       |
| E1 `AgentBehaviorConfigV1`        | MISSING  | 没有 Schema、Legacy Mapper、Compatibility Report、canonicalizer 或专项测试               |
| 配置 Digest                       | PARTIAL  | 只有 Tool Manifest 等通用摘要，不是 Agent 行为配置 Digest                                |
| Audit Log                         | CURRENT  | 可复用 `AuditEvent` 与事务内写入 API                                                     |
| Space RLS                         | CURRENT  | Bot / Task / Run 已有 RLS；Draft / Revision 尚未存在                                     |
| Bot / Draft / Revision 同域约束   | MISSING  | Bot 当前没有 `@@unique([id, spaceId])`，无法直接建立完整复合外键                         |
| 发布权限                          | MISSING  | 当前权限目录没有 `bot:publish` / `bot:rollback`，Bot 路由也没有逐动作 Policy Engine 校验 |
| 事务与行锁                        | CURRENT  | 可复用 Prisma 事务、`withTransactionRetry`、`FOR UPDATE` 和条件更新                      |
| 发布幂等                          | MISSING  | 有 `RunControlRequest`、`AgentImport` 等模式，但没有发布专用幂等记录                     |
| Run 固定 Revision                 | MISSING  | Run 只有模型、Tool Policy、Authorization、Sandbox Policy 快照，没有 Agent Revision 引用  |
| Draft 编辑与版本管理 UI           | MISSING  | 当前没有 E2 对应页面或 API                                                               |

**门禁结论：**

1. E2.0 可以完成，且不新增 Migration。
2. E2.1 不能在 E1 缺失时自行发明第二套 Config Contract。
3. E2.1 还依赖 E2 ADR 与 E0 ADR 的架构、安全评审。
4. 在 E1 和 ADR 门禁满足前，不得新增 `BotDraft` / `BotRevision` 表，不得改 Run 创建链路。

## 2. 当前执行与配置边界

```text
Bot（身份 + 展示 + Legacy 可变行为字段）
  └─ Task（用户意图 / 触发上下文）
      └─ Run（持久执行单元）
          ├─ policySnapshot
          ├─ authorizationSnapshot
          ├─ sandboxPolicySnapshot
          └─ Attempt（lease / fence）
              └─ Pi Runtime
```

当前 Run 会冻结模型 pin、Tool Policy、Authorization 和 Sandbox Policy，但执行装配仍可能重新读取 Bot 的其它行为字段。`instructionHistory` 只覆盖指令撤销，`Run.promptVersion` 只是 Prompt 回放指纹，都不是完整、不可变的 Agent 行为配置版本。

证据：

- Bot 字段：`packages/db/prisma/schema.prisma:1166-1247`
- Task / Run：`packages/db/prisma/schema.prisma:1447-1547`
- Attempt：`packages/db/prisma/schema.prisma:1593-1605`
- Tool Policy 冻结：`packages/db/src/runs/run-policy.ts:134-165`
- Authorization 冻结：`packages/db/src/runs/run-authorization.ts:113-147`
- Sandbox Policy fail-closed 读取：`packages/db/src/runs/run-sandbox-policy.ts:9-31`

E2 不应改写上述执行语义，只应在 Run 创建前提供不可变 Revision，并在后续阶段把 Revision 引用纳入现有 Run 快照边界。

## 3. E0 / E1 实际状态

### 3.1 E0：文档完成，ADR 未接受

E0 审计和 ADR 已存在，但 ADR 状态仍为 **Proposed**。它规定：

- Bot 继续是唯一身份。
- Draft 与 Revision 分离。
- Revision 不可变。
- 生产 Run 最终固定 Published Revision。
- 复用现有 Authorization、RLS、Tool Gate、Approval、Secret Broker、Sandbox Policy 和 Worker。
- Revision 不得成为授权凭证。

证据：`docs/architecture/adr-agent-revision-and-lifecycle.md:3-8`。

### 3.2 E1：尚未实施

全仓未发现以下实现：

- `AgentBehaviorConfigV1` Schema。
- `agent-behavior-config` 模块。
- `AgentConfigValidationError`。
- Legacy Bot → Behavior Config Mapper。
- Compatibility Report。
- Agent Config canonicalizer。
- Agent Config Digest 专项实现或测试。

相邻但不可直接复用的实现：

- `stableJsonValue`：`packages/core/src/node/approval-effect-key.ts:7`，只稳定 JSON 键并保留数组顺序。
- `toolManifestDigest`：`packages/adapters/src/tools/tool-manifest-digest.ts:7`，只覆盖 Tool Manifest。
- 会议 `configDigest`：与 Agent 行为配置无关。

因此，E2 的 Draft 初始化、Schema 校验、Digest、Legacy 映射和发布预检都依赖 E1。E2.0 不得用临时 JSON 结构掩盖这一缺口。

## 4. Prisma 关系与归属约束审计

### 4.1 Bot

`Bot` 当前只有全局 `id` 主键和独立 `spaceId` 外键：

- `spaceId` 关系：`packages/db/prisma/schema.prisma:1170-1171`
- 唯一约束只有 `[spaceId, spawnKey]`：`packages/db/prisma/schema.prisma:1239`
- 没有 `@@unique([id, spaceId])`。

这意味着当前不能仅靠 Prisma 关系保证：

```text
BotDraft.botId + spaceId → Bot.id + spaceId
BotRevision.botId + spaceId → Bot.id + spaceId
Bot.publishedRevisionId + spaceId → BotRevision.id + spaceId
```

### 4.2 Task / Run / Attempt 的既有缺口

- Task 同时有 `spaceId` 和 `botId`，但二者是独立外键：`packages/db/prisma/schema.prisma:1447-1463`。
- Run 同时有 `spaceId`、`botId`、`taskId`，但都是独立外键：`packages/db/prisma/schema.prisma:1466-1546`。
- Attempt 只有 `runId`，没有 `spaceId` / `botId`：`packages/db/prisma/schema.prisma:1593-1605`。

数据库当前不保证 `Task.bot` 与 `Task.space` 同域，也不保证 `Run.bot` 与 `Run.task` 同属。E2 不应复制这一缺口；新增 Draft / Revision 必须使用复合归属约束。现有 Task / Run / Attempt 的历史约束缺口应记录为技术债，不在 E2 中静默扩大改动范围。

### 4.3 可复用的复合外键先例

仓库已有成熟先例：

- 父表唯一约束：`packages/db/prisma/schema.prisma:2019`
- 子表复合外键：`packages/db/prisma/schema.prisma:2025-2030`
- 对应 SQL：`packages/db/prisma/migrations/20270101160000_organization_integration_credentials/migration.sql:23-26`

E2 应给 Bot 增加 `@@unique([id, spaceId])`，并让 Draft、Revision 和发布指针使用 `[botId, spaceId]` / `[revisionId, spaceId]` 复合约束。

## 5. RLS 审计

### 5.1 当前实现

- RLS 模型注册表包含 Bot、Task、Run、RunControlRequest 等：`packages/db/src/database/row-security.ts:104-165`。
- Bot / Task / Run 的 Space tenant policy 在 `packages/db/prisma/migrations/20261022120000_row_level_security_tenant_tables/migration.sql:20-45` 中批量建立。
- 旧 `previous_release` policy 已在 `packages/db/prisma/migrations/20261114120000_rls_bypass_key/migration.sql:37-52` 删除。
- 无 tenant / system context 的注册模型访问会被记录：`packages/db/src/database/row-security.ts:402-427`。
- 跨 Space 负向测试已存在：`packages/db/src/database/row-security.postgres.test.ts:588-605`。

### 5.2 E2 必须补齐

新增模型必须同时完成：

1. Prisma model。
2. `ROW_SECURITY_MODELS` 注册。
3. Migration 中 `ENABLE ROW LEVEL SECURITY`。
4. `*_tenant` 与 `*_system` policy。
5. 无 context、跨 Space 读、跨 Space 写、跨 Bot 引用的真实 PostgreSQL 负向测试。

Draft / Revision 的 tenant policy 应直接按 `spaceId` 收窄，并通过复合外键避免同 Space 内串 Bot。

## 6. Repository / Service / Router / 权限审计

### 6.1 现有 Bot Repository

`packages/db/src/bots/bot-repository.ts` 已采用以下安全模式：

- 查询固定 `spaceId: actor.spaceId`：`:350-365`。
- 单 Bot 读取缺失时抛 `IsolationError`：`:409-419`。
- 创建固定 `actor.spaceId` 与 `actor.userId`：`:532-555`。
- 已使用 `FOR UPDATE`、`FOR SHARE` 和条件更新：`:332-347`、`:487-500`。

E2 Draft / Revision Repository 应复用这一收窄模式，不接受客户端声明 Space。

### 6.2 Router 与 Domain Error

- Bot Router 返回嵌套 RPC 对象：`apps/api/src/routes/bots.ts:342-363`。
- 业务逻辑主要落在 Repository / Service。
- 现有错误使用 `ClientError` / `IsolationError` 传播：`packages/core/src/primitives/client-error.ts:2-32`。
- 个别旧路由仍直接使用 `ORPCError`，例如 `apps/api/src/routes/bots.ts:602-619`；E2 新代码不得复制这一模式。

### 6.3 Policy Engine 现状

仓库已有统一纯 Policy Engine：

- `evaluateAuthorization`：`packages/core/src/authorization/policy.ts:10-31`
- 权限目录：`packages/contracts/src/authorization/authorization.ts:12-47`
- 系统角色权限：`packages/core/src/authorization/roles.ts:5-77`
- 授权上下文解析：`packages/db/src/authorization/context.ts:21-82`
- 组织集成已提供 Service 层调用先例：`packages/db/src/integrations/organization-integrations.ts:49-78`

但当前 Bot 权限只有 `bot:create`、`bot:manage`、`bot:delete`、`bot:run`，没有 E2 建议的 `bot:read`、`bot:draft:read`、`bot:draft:write`、`bot:revision:read`、`bot:publish`、`bot:rollback`、`bot:archive`。

E2 必须在现有目录与 Policy Engine 内扩展，不得新建第二套权限系统，也不得只在 Router 或前端散落判断。扩展权限目录时还需同步系统角色、seed、迁移和自定义角色校验测试。

## 7. Audit Log 审计

### 7.1 可复用能力

`AuditEvent` 是无外键的追加表，字段覆盖 actor、scope、space、target、outcome、run、thread、metadata：

- 模型：`packages/db/prisma/schema.prisma:1004-1030`
- 普通写入：`packages/db/src/account/audit-events.ts:93-119`
- 事务内写入：`packages/db/src/account/audit-events.ts:126-143`
- 查询 / 导出：`packages/db/src/account/audit-events.ts:318`、`:354`

`recordAuditEventInTransaction` 写入失败会抛错并回滚调用事务，适合 Publish / Rollback 这类必须与审计原子提交的操作。

### 7.2 缺口

- AuditEvent 没有 `requestId` / `correlationId` 字段。
- 关联 ID 中间件存在：`packages/logging/src/hono.ts:8`、`packages/logging/src/correlation.ts:34`，但没有进入 Audit 模型。
- 现有安全审计注册表不覆盖 Bot 生命周期：`apps/api/src/auth/security-audit.ts:19-105`。

E2 可先在 Audit metadata 中记录 `requestId`、`idempotencyKeyHash`、revision / digest 等非敏感字段；是否新增专用事件表，应在实际查询与保留策略证明 AuditEvent 不足时再决定。

## 8. 事务、幂等与并发设施

### 8.1 事务

- `withTransactionRetry` 只重试序列化 / 死锁等冲突，最多三次：`packages/db/src/database/transaction-retry.ts:11-58`。
- 已有 Bot 行锁和 Space 锁先例：`packages/db/src/bots/bot-repository.ts:332-347`、`:487-500`。
- 页面协作使用显式 `FOR UPDATE`：`packages/db/src/pages/page-collaboration.ts:57-60`。

E2 Publish 应在事务内按固定顺序锁定 Bot 与 Draft，重新校验 Draft counter 和当前发布指针，再创建 Revision、更新指针、写审计。外部网络预检不得放在长事务内。

### 8.2 幂等

可复用模式：

- `RunControlRequest`：`spaceId + actorId + action + idempotencyKey` 唯一，保存 `requestHash` 与 `result`：`packages/db/prisma/schema.prisma:1549-1566`。
- 唯一冲突后读取已提交结果：`apps/api/src/threads/run-controls.ts:93-124`、`:203-214`。
- `AgentImport.importKey + requestDigest`：`packages/db/prisma/schema.prisma:1950-1967`。
- Graphile `job_key` / `replaceKey` 可保证队列任务幂等，但不能替代发布数据库事务。

E2 需要发布 / 回滚专用幂等记录，绑定 actor、space、bot、action、request hash 和 result。相同 key 相同请求回放结果，相同 key 不同请求返回冲突。

### 8.3 并发编辑

Draft 保存必须使用数据库条件更新，不能只在应用层先读后写：

```ts
updateMany({
  where: {
    id,
    botId,
    spaceId,
    revisionCounter: expectedRevisionCounter,
    status: "ACTIVE",
  },
  data: {
    config,
    configDigest,
    revisionCounter: { increment: 1 },
    updatedByUserId: actorUserId,
  },
});
```

并发发布还必须保证：

- 同一 Bot 的 `revisionNumber` 唯一。
- 发布指针按预期旧值条件更新。
- 相同幂等键不重复创建 Revision。
- 冲突返回稳定 Domain Error，不泄露跨 Space 信息。

## 9. Legacy 配置映射审计

| 现有字段 / 关系                               | 当前证据                      | E2 处理                                               |
| --------------------------------------------- | ----------------------------- | ----------------------------------------------------- |
| `instructions`                                | `schema.prisma:1175`          | E1 Mapper → Config                                    |
| `modelProvider` / `modelId` / `thinkingLevel` | `schema.prisma:1201-1203`     | E1 Mapper → Model Config                              |
| `disabledBuiltinTools`                        | `schema.prisma:1204`          | E1 Mapper → Tools Config                              |
| `AgentSkill`                                  | `schema.prisma:1972-1995`     | Skill 引用；校验 Space / 可用性                       |
| `TaughtSkill`                                 | `schema.prisma:1925-1947`     | 不直接转换为可执行 Skill                              |
| `BotMcpServer`                                | `schema.prisma:2674-2690`     | 显式 MCP allowlist；`allowAllTools=true` 不得静默放大 |
| `CapabilityInstall`                           | `schema.prisma:2092-2113`     | 按 E1 规则解析；固定 `1.0.0` 不是 Digest              |
| `computerId` / `voiceId`                      | `schema.prisma:1196-1200`     | 资源引用；校验 Space 与实时可用性                     |
| `memoryScope`                                 | `schema.prisma:1189`          | E1 Mapper → Memory Config                             |
| `replyMode` / `autoSpeak`                     | `schema.prisma:1200`、`:1211` | E1 Mapper → Interaction Config                        |
| `webhookSecretId`                             | `schema.prisma:1205`          | 只保留非敏感引用，不读取 Secret Value                 |
| Routine / Memory / Run                        | 现有独立子系统                | 保留，不复制进 Revision 执行器                        |

迁移规则：

- 先由 E1 Mapper 生成 Compatibility Report。
- `blocked` 不得生成可发布的“正常 Draft”。
- `requires_review` 必须进入人工审核。
- 不删除旧字段，不修改正在执行的 Run。
- 新旧双读必须有明确结束条件。

## 10. 安全边界审计

E2 必须继续保留以下现有边界：

- Tool 执行期实时授权与 Run ceiling：`packages/adapters/src/runs/tools/tool-authorization.ts:86-131`、`:347-420`。
- MCP 执行期二次校验：`packages/adapters/src/mcp/mcp-connector.ts:742-846`。
- Secret Broker：`packages/adapters/src/secrets/broker/secret-broker.ts:58-150`、`:178-249`。
- Sandbox Policy fail-closed：`packages/db/src/runs/run-sandbox-policy.ts:9-31`。
- 跨 Space / 跨租户 RLS 负向测试：`packages/db/src/database/row-security.postgres.test.ts:588-700`。

硬性规则：

- Revision 只是历史配置，不是授权凭证。
- 发布与回滚都必须按当前 Space、成员关系、资源状态和 Tool Policy 重新校验。
- 历史 Revision 不得恢复已撤销的 Skill / MCP / Connection / Credential 访问能力。
- Secret Value、OAuth Token、Prompt 原文和完整 Tool Config 不得进入 Revision、Diff、Audit metadata 或日志。
- Subagent 不得通过 Revision 引用获得高于调用者的权限。

## 11. E2 目标模型审计结论

建议在 E1 与 ADR 评审后实施：

1. `Bot` 增加单一 `publishedRevisionId` / `publishedAt`，并增加 `[id, spaceId]` 唯一约束。
2. 新增 `BotDraft`，E2.1 每 Bot 最多一个 Draft 行，使用 `revisionCounter` 乐观锁；`baseRevisionId` 的复合外键在 E2.2 创建 `BotRevision` 后补齐。
3. 新增 `BotRevision`，使用 `[botId, revisionNumber]` 唯一约束，配置字段不可变。
4. Draft、Revision、发布指针全部使用同 Space 复合外键。
5. 暂不新增 `BotRevisionDependency` 空模型；E2.4 出现真实 Resolver 消费逻辑后再评估。
6. 复用 `AuditEvent`，发布 / 回滚使用事务内审计。
7. 在现有权限目录与 Policy Engine 中扩展 Draft / Revision / Publish / Rollback 权限。
8. 新增发布 / 回滚幂等记录，复用 `RunControlRequest` 的设计而非新建全局平台。

命名说明：E0 ADR 使用概念名 `AgentDraft` / `AgentRevision`，E2 具体设计使用 `BotDraft` / `BotRevision`。E2 ADR 建议采用后者，以保持 `Bot` 唯一身份和现有表名一致；这不改变 E0 的架构原则。

回滚说明：E0 ADR 提议“复制旧配置为新 Draft 再发布新 Revision”，E2 文档明确要求“发布指针切回已有不可变 Revision”。E2 ADR 将这一差异显式提交评审；在评审通过前不选择任何一种实现。

## 12. 分阶段门禁

| 阶段 | 前置条件                          | 主要交付                                                                         |
| ---- | --------------------------------- | -------------------------------------------------------------------------------- |
| E2.0 | 无                                | 本审计、E2 ADR；无 Migration                                                     |
| E2.1 | E1 已实现；E0 / E2 ADR 通过       | BotDraft Schema、Repository、Service、初始化 / 查询 / 保存 / Reset、乐观锁、测试 |
| E2.2 | E2.1 通过                         | BotRevision、不可变约束、版本号、历史 / 详情、基础 Diff                          |
| E2.3 | E2.2 与发布权限设计通过           | Publish / Rollback、事务、指针、幂等、审计                                       |
| E2.4 | 真实 Dependency Resolver 设计明确 | 依赖预检、资源撤销测试、生命周期审计                                             |
| E2.5 | E2.1–E2.4 通过                    | Web / Desktop / Mobile 共用契约的 Draft 与版本 UI、回归、Migration 验证          |

## 13. 验证记录

本节只记录 E2.0 实际执行的验证，不把未运行的测试标记为通过。

- 代码审计：只读检查 HEAD 已跟踪源码，未执行业务 Migration。
- 业务测试：E2.0 无业务代码变更，未运行 Draft / Revision 测试。
- 文档验证：仓库本地 `./node_modules/.bin/biome check --write` 检查 3 个文档并通过；自写相对链接检查确认全部 Markdown 链接可解析；`git diff --check -- docs/architecture` 通过。
- 命令环境：当前 shell 无法直接调用 `pnpm`，因此使用仓库本地 Biome 可执行文件；未运行全量 `pnpm checks`。

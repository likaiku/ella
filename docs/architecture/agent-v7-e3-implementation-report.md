# Agent V7 E3 实施报告：Agent Config Compiler & Dependency Resolver

- 状态：E1–E3 的最小闭环已真实落地；本报告记录实现范围、验证结果与未执行项。
- 基线：`main` @ `2c1efed8f`（隔离工作树 `feat/v7-e3-config-compiler`）。
- 相关提交：
  - `52774e1ec` docs(architecture): audit agent v7 config compiler design
  - `fba3d960c` feat(agents): add immutable config drafts and revisions
  - 本报告所在提交：E3 服务、API、运行时接入、前端诊断与回归修复
- 关联文档：
  - `docs/architecture/agent-v7-e3-existing-implementation-audit.md`
  - `docs/architecture/adr-agent-config-compiler-resolver.md`
  - `docs/architecture/agent-v7-e4-e8-remaining-implementation.md`（E4 起的后续计划）

## 1. 交付结论

E3 要求的能力已按文档落地，并且不是仅有类型或文档：

1. 配置契约 `AgentBehaviorConfigV1` 与编译结果 `CompiledAgentConfig` 有严格 JSON Schema 校验与确定性 Digest。
2. Compiler 把配置编译为可执行快照，并输出 `READY` / `WARNING` / `BLOCKED` 三态报告；`BLOCKED` 不产出 `compiledConfig`。
3. Dependency Resolver 对 MODEL、BUILTIN_TOOL、SKILL、MCP_SERVER、COMPUTER、VOICE、MEMORY 做服务端解析，状态为 `RESOLVED` / `MISSING` / `DISABLED` / `INCOMPATIBLE` / `FORBIDDEN` / `REVOKED`。
4. Draft / Revision / Publish / Rollback 有真实数据库模型、迁移、Repository、服务与 API；Revision 不可变，Publish/Rollback 通过 `requestKey` 幂等。
5. 运行时按“发布 Revision”组合配置，而不是读取 Bot 上可变的旧字段；执行前重新做依赖与授权预检。
6. Web 端提供配置编辑、预检、发布、历史、依赖诊断、健康状态与回滚入口。

## 2. 数据模型与迁移

新增表（同 Space 复合外键，禁止跨 Space 引用）：

| 表 | 作用 |
|---|---|
| `bot_drafts` | 每 Bot 一份可变草稿，含 `revisionCounter` 与 `baseRevisionId` |
| `bot_revisions` | 不可变已发布配置，含 `config`、`configDigest`、`dependencySnapshot`、`validationReport` |
| `bot_revision_operations` | Publish / Rollback 幂等记录，`(botId, requestKey)` 唯一 |

`bots` 新增 `publishedRevisionId`，以 `(id, spaceId)` 复合外键指向 `bot_revisions`。上述三表加入 `ROW_SECURITY_MODELS`，由既有 RLS 机制按 Space 隔离。

迁移文件：`packages/db/prisma/migrations/20270102000000_agent_config_revisions/migration.sql`。

迁移与回滚说明：

- 只新增表、列和索引，不修改或删除既有列，旧版本代码可继续运行。
- 迁移幂等由 Prisma 迁移记录保证；回滚代码路径不需要数据回填。
- 本次没有删除列，不需要 `-- deferred` 迁移。
- PostgreSQL / RLS / 迁移集成测试本轮未执行，见第 8 节。

## 3. Contracts 与确定性

`packages/contracts/src/agents/agent-config.ts`、`agent-config-api.ts` 定义：

- `AgentBehaviorConfigV1Schema`：instructions、model、capabilities、memory、interaction、safety、metadata；拒绝未知字段与重复依赖。
- `CompileStatusSchema`：`READY | WARNING | BLOCKED`。
- `CompileReportSchema`：问题级别 `INFO | WARNING | ERROR | CRITICAL`，含稳定 `code`、`category`、`path`、`resourceId`、`autoFixable`。
- `PreflightResultSchema`：`canPublish` 必须与报告状态一致。
- `ExecutionPreparationResultSchema`：`READY` 必须带 `compiledConfig`，`BLOCKED` 必须不带。
- Draft / Revision / Publish / Rollback / Health API 输入输出。

Digest：

- `agentConfigDigest`（`@ella/core/node/agent-config-digest`）对规范化配置做确定性 SHA-256。
- `compiledConfigDigest` 对编译结果做确定性 SHA-256；回滚与执行准备用 Digest 校验 Revision 未被篡改。

## 4. Compiler / Resolver / 服务 / API

实现位置：

- `packages/adapters/src/agents/agent-config-compiler.ts`
- `packages/adapters/src/agents/agent-config-resolver.ts`
- `packages/adapters/src/agents/agent-config-reader.ts`
- `packages/adapters/src/agents/agent-config-service.ts`
- `packages/adapters/src/agents/execution-preparation.ts`
- `packages/db/src/bots/agent-config-{mapper,repository,authorization}.ts`
- `apps/api/src/routes/agent-config.ts`
- `apps/api/src/bots/agent-config-services.ts`

行为：

- Compiler 先解析 Schema，再校验 instructions、Digest、依赖；有 `ERROR`/`CRITICAL` 即 `BLOCKED` 且不产出 `compiledConfig`。
- Resolver 的模型校验与 API 预检共用 `hostedProvider`：credit 模式部署把默认托管 Provider 视为可用，避免“预检 READY、执行 BLOCKED”。
- Draft 首次读取从既有 Bot 字段映射出 `AgentBehaviorConfigV1`，不复制第二套配置存储。
- Publish 在事务中锁定草稿、校验 `revisionCounter`、递增版本号、写入 Revision 并把 Bot 指向新 Revision。
- Rollback 先按目标 Revision 的真实配置重新 Compile；`BLOCKED` 时拒绝回滚，避免恢复到已失效依赖。
- Publish / Rollback 的重复 `requestKey` 返回既有结果，不重复创建 Revision。

API（`agentConfig`）：

`draft`、`saveDraft`（带 `expectedRevisionCounter` 乐观并发）、`preflight`、`publish`、`revisions`、`revision`、`dependencies`、`configDiff`、`health`、`rollback`。

## 5. 授权与隔离

- 所有 API 先按 Space + Bot 调用 `authorizeAgentConfiguration`（`bot:manage`）；执行准备按 `bot:run`。
- Repository 查询一律带 `spaceId` + `botId`；复合外键阻止跨 Space Revision 引用。
- 草稿保存冲突返回领域错误（`ClientError` / `AgentConfigConflictError`），由 API 统一翻译，不在 Handler 中散落权限判断。
- Revision 只固定行为配置，不固定授权结果；执行准备每次都重新解析依赖并检查 Run 绑定。

## 6. 运行时集成

- `assembleRunTurn` 读取 Bot 的 `publishedRevisionId` 后调用 `prepareExecution`：
  - 没有 Revision：保持既有行为。
  - 有 Revision 但缺少执行准备服务或运行用户：立即失败该 Run（fail-closed），不回退到可变 Bot 字段。
  - 准备结果为 `BLOCKED`：按首个 `ERROR`/`CRITICAL` 问题失败该 Run。
- `applyCompiledAgentConfig` 用编译快照覆盖本次 Run 的行为输入：
  - instructions、model（provider/modelId/thinkingLevel）、interaction、computer。
  - 内置工具：`disabledBuiltinTools = BUILTIN_TOOL_NAMES - compiled.builtinTools`，让既有 Runtime 的禁用列表机制真正生效；未知或空允许列表不会放行全部工具。
  - Skills：只保留 `RESOLVED` 的 Skill。
  - MCP：`filterCompiledConnectorTools` 只暴露已解析 Server 的 `allowedTools` 原始工具名。
  - Memory：`disabled` 时清空 `memoryScope` 与语义记忆 Provider，并在 `loadTurnContext` 跳过记忆上下文、在工具选择中移除全部记忆工具；`existing-policy` 保留 Bot 原有策略，只有明确配置的策略才覆盖。
- 模型凭据：编译后的 Provider/Model 使用对应的已连接凭据，不允许静默回落到旧模型。
- 托管模型：API 预检与执行准备使用同一个 `hostedProvider`（`apps/api/src/app.ts` 传入 `env.defaultProvider`）。
- Run 绑定校验：执行准备在传入 `runId` 时确认 Run 仍绑定当前发布 Revision，不匹配则以 `RUN_REVISION_MISMATCH` 阻断。

## 7. E3 评审问题的关闭记录

| 问题 | 修复 | 回归证据 |
|---|---|---|
| 执行准备缺失时发布配置 fail-open | `preparePublishedAgent` 在缺服务/缺用户时 `failRunBeforeTurn` | `run-assembly-agent-config.test.ts`「fails closed when a published revision cannot be prepared」 |
| 内置工具允许列表未生效 | 由 `BUILTIN_TOOL_NAMES` 反推完整禁用列表 | `run-assembly-compiled-config.test.ts` 断言禁用列表长度与内容 |
| 托管模型预检与执行不一致 | 执行准备接收并传递 `hostedModelProvider`；API 与执行同一 Provider | `execution-preparation.test.ts` 两条用例 |
| 回滚绕过依赖预检 | Rollback 前重新 Compile，`BLOCKED` 拒绝 | `agent-config-service.test.ts`「compiles the target revision before rolling back to it」 |
| Memory disabled 未真正禁用 | Scope、语义召回、记忆上下文、记忆工具四层关闭 | `run-tool-selection.test.ts` 记忆工具用例；`run-assembly-compiled-config.test.ts` memory 用例 |
| 回滚后依赖面板指向错误 Revision | 依赖查询以 `health.publishedRevisionId` 为准 | `agent-config-panel.test.tsx`「loads dependencies for the currently published revision after a rollback」 |

## 8. 验证记录

已执行并通过：

| 范围 | 结果 |
|---|---|
| adapters 目标用例（compiled-config / agent-config 装配 / service / execution-preparation / tool-selection） | 5 个文件、27 个用例通过（compiled-config 随后新增 2 条 memory 用例后为 5 条通过） |
| adapters compiler / resolver / reader / assembly 全量 | 16 个文件、113 个用例通过，9 个 Postgres 用例跳过 |
| contracts agent-config | 13 个用例通过 |
| core agent-config-digest | 3 个用例通过 |
| db draft/revision mapper、authorization、repository（内存模拟） | 3 个文件、15 个用例通过 |
| api agent-config 路由 | 3 个用例通过 |
| web agent-config 面板 | 5 个用例通过 |
| `tsc --noEmit`：`@ella/api`、`@ella/web` | 通过 |
| `pnpm checks` | 167 通过；4 个失败均为基线既有（跨包相对导入、no-hand-rolled-save-state、no-local-async-test-helpers、no-middot-join），不涉及 E3 文件 |

`NOT RUN`：

- PostgreSQL / RLS / 迁移集成测试：环境未同时配置独立的 `DATABASE_URL` 与 `DATABASE_MIGRATION_URL`，全部标记 `NOT RUN`（包括 `agent-config-repository.postgres.test.ts` 与 `run-routines.postgres.test.ts`）。
- 浏览器视觉验证与 `ux-declutter` 截图审查：本地预览在当前离线环境下无法渲染出可截图页面（`NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`），标记 `NOT RUN`。
- Web E2E、Desktop E2E、Mobile 原生界面：按仓库约定由 CI 执行，本轮 `NOT RUN`。

基线既有问题（非 E3 引入，未在本轮修改）：

- `@ella/adapters` 与 `@ella/db` 的部分既有测试文件存在类型错误（connector-registry、organization-integration-release）。
- `packages/adapters/src/mcp/mcp-connector.test.ts` 的 4 条既有用例失败（大目录 readOnly 判定、secret 轮换、显式 read-only 注解、超时告警）；E3 新增的 `toolCatalog` 用例通过。

## 9. 已知限制

1. 运行时的配置覆盖依赖 `publishedRevisionId`；未发布过 Revision 的 Bot 继续使用既有字段，这是为兼容存量数据而保留的路径。
2. MCP 工具过滤依赖适配器提供的 `manifest.provenance`；没有 provenance 的第三方连接器工具不会因编译配置被错误放行。
3. `WARNING` 配置允许发布；运行时只在 `BLOCKED` 时失败。
4. 编译依赖读取在发布与执行时各做一次；这是有意的实时授权语义，不缓存授权结果。

## 10. E4 门禁

E4（Run Revision Binding）的前置条件已满足：

- E1/E2/E3 有真实表、服务、API、运行时接入与测试。
- 六个 E3 评审问题均有修复与回归测试。
- E4 仍需按 `docs/architecture/agent-v7-e4-e8-remaining-implementation.md` 先审计最新 HEAD、再写 ADR 与迁移计划。

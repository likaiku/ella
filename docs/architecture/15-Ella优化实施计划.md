# 15 · Ella 优化实施计划

> 依据：`docs/architecture/14-Ella源码审计与优化改造建议.md`（下称“任务书”）
> 基线：`c94ba29bb549ec5364228cdabb427b7a3e6f3cbd`
> 原则：先测试、后实现；不改数据库 Schema；不改 API / Event / Tool 协议；不删除既有保护；不提交、不推送。

---

## 0. 范围与执行约束

| 约束 | 落实方式 |
| --- | --- |
| 先阅读源码、复核路径与行号 | 已复核 `pi-runtime-tools.ts`、`pi-telemetry.ts`、`background-helpers.ts`、`pi-runtime-subagent.ts`、`TurnCheckpoint`、`UsageRecord`、`run-origin.ts` |
| 每个改造点先补测试 | 每个任务先新增/修改测试，再改实现 |
| 不删除 Checkpoint / Lease / 审批 / RLS / SSRF / Sandbox / Context Pruning | 只增加预算与脱敏，不触碰既有边界 |
| 不整体迁移 Pi Runtime、不引入 LangGraph | 本轮不引入任何新 Runtime / 编排依赖 |
| 不改 DB Schema | 仅使用现有 `runs`、`usage_records`、`runs.delegatedFromRunId` |
| 不改 API / Event / Tool 协议 | 预算原因通过现有 `progress` / `text` / `done` 事件表达；不新增必需字段 |
| 新配置有默认值、校验、文档、测试 | 每个环境变量均在 `.env.example` 与自托管文档中登记，并有解析单测 |
| 每阶段跑测试 / TS / Lint | 先跑受影响包测试，最后跑全量；区分既有失败与回归 |
| 每个 Commit 一个主题 | 本轮不自动提交，仅输出 diff 摘要与测试报告 |

---

## 1. 任务总览（按优先级）

| ID | 优先级 | 主题 | 预计修改文件 | 依赖 |
| --- | --- | --- | --- | --- |
| P1-1 | P1 | 工具 / 模型 / Token / 时长 / 沙箱命令多维 Run Budget | `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`、`packages/adapters/src/runtime/pi/pi-runtime.ts`、`packages/adapters/src/runs/turn/turn-checkpoint.ts`、新增 `pi-run-budget.ts` | 无 |
| P1-2 | P1 | Telemetry 字段级脱敏 | `packages/adapters/src/runtime/pi/usage/pi-telemetry.ts`、`pi-telemetry-otel.ts`、新增 `pi-telemetry-redaction.ts`、测试 | 无 |
| P1-3 | P1 | Helper 委派深度 / 单父 Run 数量 / 父子预算 / 生命周期 | `packages/adapters/src/tasks/background-helpers.ts`、新增 `background-helper-budget.ts`、测试 | P1-1 的预算思路 |
| P2-1 | P2 | MCP / SSRF 安全回归 | `apps/api/src/integrations/mcp-servers.test.ts`、`packages/adapters/src/web/web-ssrf.test.ts`（新增用例） | 无 |
| P2-2 | P2 | 工具权限 / 审批绕过回归 | `packages/adapters/src/runs/tools/*.test.ts`、`run-tool-gate.test.ts`（新增用例） | P2-1 |
| P2-3 | P2 | RLS / Space 隔离回归 | `packages/testkit/src/product/*.postgres.test.ts`（新增用例） | 需 Postgres |
| P2-4 | P2 | Worker Job 租户上下文恢复 | `packages/adapters/src/runs/executor/*.postgres.test.ts`（新增用例） | 需 Postgres |
| P3-1 | P3 | 拆分 Pi Runtime（行为不变） | `pi-runtime.ts` → `run-lifecycle.ts` / `turn-orchestrator.ts` / `checkpoint.ts` / `computer-mode.ts` | P1 完成 |
| P3-2 | P3 | 拆分 Tool Adapter / Budget / Activity | `pi-runtime-tools.ts` → `tool-adapter.ts` / `tool-budget.ts` / `tool-activity.ts` | P1 完成 |
| P3-3 | P3 | 拆分 API Composition Root | `apps/api/src/app.ts` → `app/create-*.ts`、`mount-http.ts`、`lifecycle.ts` | P1 完成 |
| P4-1 | P4 | 统一 Eval Schema 与跨模态测试集 | `packages/testkit/src/evals/*` | P1–P3 |
| P4-2 | P4 | Trace 关联与质量/成本/延迟/失败率仪表盘 | 文档 + 遥测属性 + `packages/testkit/src/evals/dashboard.ts` | P1-2 |

### 1.1 执行状态

| ID | 状态 | 说明 |
| --- | --- | --- |
| P1-1 | 已完成 | 工具 / 模型 / Token / 时长 / 沙箱命令预算、原因码、checkpoint 继承 |
| P1-2 | 已完成 | 递归脱敏、默认元数据、内容采样受 `OTEL_CAPTURE_CONTENT` 控制 |
| P1-3 | 已完成 | 深度、单父 Run Helper 总数、父子 Token / 费用、父 Run 生命周期；保留并发上限 |
| P2-1 | 已完成（离线） | 既有 147 项安全用例 + 新增 8 项 MCP 私有地址 / 凭证用例 |
| P2-2 | 已完成（离线） | 运行 `run-tool-gate.test.ts`，覆盖 Ask / Auto / Never ask 与 Always allow |
| P2-3 | 已完成（本地 Postgres） | `row-security` 23 项、`caller-scoping` 10 项通过；修复 `DeliveryHandoff` / `DeliveryFinding` 未纳入客户端 RLS 保护清单的缺口 |
| P2-4 | 已完成（本地 Postgres） | `tenant-jobs` 3 项通过，覆盖 Worker Job 的租户上下文恢复 |
| P3-1 | 已完成 | 抽出 `pi-runtime-run-lifecycle.ts`（Run 启动 / Abort / 注册表 / 迭代器中止）、`pi-runtime-checkpoint.ts`（Checkpoint 构建 / Sibling 合并 / Resume 重放）、`pi-runtime-turn-events.ts`（流式回复、继续生成与断流拼接）、`pi-runtime-turn-outcome.ts`（终止判定），Computer Mode 在 `tools/pi-runtime-computer-mode.ts`；`pi-runtime.ts` 由 1415 行降至 922 行，事件协议不变，pi 测试全部通过 |
| P3-2 | 已完成 | 预算拆到 `pi-run-budget.ts` / `pi-tool-budget.ts`，工具活动文案拆到 `pi-tool-activity.ts`，Tool Adapter 拆到 `tools/tool-adapter.ts`（名称规范化、参数准备、ToolHost 执行桥接、结果裁剪）；`pi-runtime-tools.ts` 只保留事件队列并以重导出保持既有导入路径，由 846 行降至约 60 行 |
| P3-3 | 已完成 | 拆为 `app/create-infrastructure.ts`、`app/create-agent-services.ts`、`app/create-background-services.ts`、`app/mount-http.ts`、`app/lifecycle.ts`、`http/auth-request.ts`；`app.ts` 由 1477 行降至约 810 行；启动失败按逆序释放已创建资源（`releaseStarted` + `createInfrastructure` 失败清理） |
| P4 | 已完成 | 统一 Eval Schema 已扩展（scenario、modality、provider/model、prompt/toolset 版本、dataset/evaluator 版本、environment、预期/实际行为、审批/确认/重试）；新增图像套件 `multimodal` 与语音套件 `voice`（转写 / TTS / 超长拒绝）；仪表盘由 `test:evals --dashboard --report` 从已保存报告渲染质量 / 成本 / 延迟 / 失败率 / 预算停止 / 可比性 / 模态 / 人工门禁 |


> P1 与 Phase 2 已完成并通过验证；Phase 3 全部完成（Run 生命周期 / Checkpoint / Turn 事件与终止判定 / Tool Adapter / API 装配），事件协议不变；Phase 4 已落地统一 Eval Schema、图像 / 语音套件与 `--dashboard` 面板（`--suite multimodal` / `--suite voice`）；语音打断由移动端 `call-session` 单测覆盖，服务端无对应端点。

---

## 2. P1-1：多维 Run Budget

### 2.1 现状

- `MAX_TOOL_CALLS_PER_TURN` 未设置、空或 `0` 时等于无限制。
- 只有工具调用次数一个维度；模型调用、Token、时长、Subagent 消耗没有统一上限。
- 预算状态保存在进程内 `Map`，暂停 / 恢复时仅通过 `TurnCheckpoint.toolCallCount` 继承。
- 超限只输出普通文本，没有稳定的原因标识。

### 2.2 设计

1. 新增 `runtime/pi/tools/pi-run-budget.ts`：
   - `RunBudgetLimits`：`toolCalls`、`modelCalls`、`inputTokens`、`outputTokens`、`durationMs`。
   - `RunBudgetState`：计数、`startedAt`、`exhausted?: { reason, limit }`。
   - 环境变量解析：`MAX_TOOL_CALLS_PER_TURN`、`MAX_MODEL_CALLS_PER_TURN`、`MAX_INPUT_TOKENS_PER_TURN`、`MAX_OUTPUT_TOKENS_PER_TURN`、`MAX_TURN_DURATION_MS`。
   - 默认值非零；显式 `0` 仍表示该维度不限制（保留自托管逃生口）。
   - 稳定原因码：`TOOL_BUDGET_EXCEEDED`、`MODEL_BUDGET_EXCEEDED`、`TOKEN_BUDGET_EXCEEDED`、`DURATION_BUDGET_EXCEEDED`。
2. 工具预算：沿用现有 `beginToolCall` / `endToolCall`，默认上限从 0 改为非零；达到上限仍等待在途调用结束后 abort。
3. 模型调用：在 Pi 每次发起模型请求前计数；超限时设置 `exhausted` 并终止本轮。
4. Token：在 `onUsage` 汇总输入 / 输出 Token；超限时设置 `exhausted` 并终止本轮。
5. 时长：每次模型调用前检查本轮已执行时长；超限终止。
6. 结构化原因：保留现有工具熔断文案，同时输出 `progress` 事件 `Stopped: … (REASON)`；最终回复仍为可读文本。
7. Checkpoint 继承：`TurnCheckpoint` 增加可选 `modelCallCount`、`inputTokens`、`outputTokens`、`runBudgetElapsedMs`；恢复时取已有值与保存值的最大值，不能通过暂停 / 重试重置。

### 2.3 测试

- 解析：未设置 / 空 / `0` / 合法值 / 非法值。
- 工具：默认非零；达到上限不超额启动；并行批次等待在途结束。
- 模型：达到上限后不再发起下一次模型请求。
- Token：累计输入 / 输出超限后终止。
- 时长：超过 `MAX_TURN_DURATION_MS` 后终止。
- 恢复：带 `TurnCheckpoint` 重启后计数不重置。
- 回归：现有 `MAX_TOOL_CALLS_PER_TURN` 文案与测试保持通过。

### 2.4 验收

- 未配置环境变量时仍有非零预算。
- 暂停 / 恢复 / Worker 切换不重置预算。
- 超限原因在 Activity / progress 中可见。
- 不修改数据库 Schema。

---

## 3. P1-2：Telemetry 字段级脱敏

### 3.1 现状

`recordPiTelemetryContent()` 在 `OTEL_CAPTURE_CONTENT=true` 时直接 `JSON.stringify(value)` 写入 Span；工具参数可能包含凭证、Header、MCP 参数。

### 3.2 设计

1. 新增 `usage/pi-telemetry-redaction.ts`：
   - `sanitizeTelemetryPayload(value)`：递归处理对象 / 数组，最大深度与数组长度有界，循环引用安全。
   - 敏感键（大小写、`-` / `_` 变体）：`password`、`passwd`、`token`、`secret`、`authorization`、`cookie`、`apiKey`、`credential`、`headers`、`privateKey`、`clientSecret`、`refreshToken`、`idToken`、`session`、`set-cookie`。
   - 命中敏感键时值替换为 `[redacted]`；`headers` 整体按敏感对象处理。
   - 字符串统一经过现有 `sanitizeSensitiveText` 清理已知凭证模式。
2. `recordPiTelemetryContent()`：
   - 仍受 `OTEL_CAPTURE_CONTENT` 控制，默认不采集正文。
   - 写入前必须经过 `sanitizeTelemetryPayload()`。
   - 额外写入有界的元数据（字段名、字节数、被脱敏字段数），供普通 Trace 定位。
3. `pi-telemetry-otel.ts` 允许上述元数据属性通过白名单；未知属性仍丢弃。
4. 文档更新 `docs/self-host-observability.md`：内容采集默认关闭、脱敏策略、保留与访问建议。

### 3.3 测试

- 嵌套对象、数组、大小写变体、`Authorization` Header。
- MCP 工具参数、工具错误信息。
- `OTEL_CAPTURE_CONTENT=true` 下仍不出现明文凭证。
- 循环引用不抛错。
- 默认（关闭）不写入正文。

### 3.4 验收

- 开启内容采集也不能采集明文凭证。
- 普通 Trace 可完成 Run / Tool 定位、耗时与错误归因。
- 配置与脱敏策略有文档和自动化测试。

---

## 4. P1-3：Helper 预算与生命周期

### 4.1 现状

- Helper 是独立持久化 Run，创建时在事务内锁 Bot / Thread / Group 并检查并发上限（`MAX_PARALLEL_SUBAGENTS = 4`）。
- 已有 `delegatedFromRunId` 与 `usage_records.parentRunId`，但没有显式深度上限、父子聚合预算或父任务生命周期检查。
- Helper 本身是非会话 Run，已不能继续委派（`backgroundHelpersAllowed`），但该约束只以行为形式存在。

### 4.2 设计

1. 新增 `tasks/background-helper-budget.ts`：
   - `MAX_HELPER_DEPTH`（默认 `1`）：根 Run 深度 0，Helper 深度 1；达到上限拒绝再次委派。
   - `MAX_HELPER_TOKENS_PER_PARENT`（默认非零）：父 Run + 已存在子 Run 的 `usage_records` 输入/输出合计。
   - `MAX_HELPER_COST_USD_PER_PARENT`（默认非零）：同上 `costUsd` 合计。
   - `MAX_HELPER_LIFETIME_MS`（默认非零）：父 Run 从 `startedAt` 起的存活时长。
   - 全部有默认值、严格解析、可在 `.env.example` 与自托管文档中配置。
2. `startBackgroundHelper()`：
   - 在事务内计算父链深度（沿 `delegatedFromRunId`，最多 8 跳），超过 `MAX_HELPER_DEPTH` 返回明确错误。
   - 汇总父 Run 与现有子 Run 的 usage；超过 Token / 费用预算返回明确错误。
   - 父 Run 超过生命周期上限返回明确错误。
   - 保留现有并发上限、事务锁和 `clientNonce` 幂等。
3. 取消与孤儿：保留现有 `settleRunSubagents` 与 Run 终止逻辑；本轮只补预算与深度，不改取消协议。
4. Run 详情：已有 `parentRunId` / `runId` 聚合查询能力（`apps/api/src/routes/content.ts`），本轮不新增 UI。

### 4.3 测试

- 深度：根 Run 可委派；Helper 不可再委派；超过 `MAX_HELPER_DEPTH` 拒绝。
- 并发：达到 `MAX_PARALLEL_SUBAGENTS` 返回上限提示（已有用例保持）。
- 预算：父 + 子 usage 超过 Token / 费用时拒绝。
- 生命周期：父 Run 超时后拒绝新 Helper。
- 幂等：同一 `effectKey` 重复请求只创建一次。
- 解析：新环境变量的默认值、`0`、非法值。

### 4.4 验收

- 同一 Bot 的 Helper 并发上限始终有效。
- Helper 不会无限递归委派。
- 父任务可查询子任务树与聚合资源消耗。
- 父 Run 的取消、失败、重试状态可解释、可追踪。

---

## 5. Phase 2–4 排期说明

| 阶段 | 本轮动作 | 未完成原因 / 后续 |
| --- | --- | --- |
| Phase 2 | 补充可离线执行的安全 / 权限回归用例；梳理现有 SSRF、MCP、RLS 测试覆盖 | Postgres 集成与 E2E 需要本地数据库与 CI 环境 |
| Phase 3 | 已完成：按职责拆出 Run 生命周期、Checkpoint、Turn 事件、终止判定、Tool Adapter 与 API 装配；每次拆分前后跑 pi 全套测试 | Phase 3 无未完成项 |
| Phase 4 | 输出 Eval Schema 与指标定义建议 | 需要产品确认评估集、预算与门禁策略 |

---

## 6. 验证命令

```bash
pnpm install --frozen-lockfile
pnpm exec vitest run packages/adapters/src/runtime/pi/usage/pi-telemetry.test.ts
pnpm exec vitest run packages/adapters/src/runtime/pi/tools/pi-run-budget.test.ts
pnpm exec vitest run packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts
pnpm exec vitest run packages/adapters/src/runtime/pi/pi-runtime-checkpoint.test.ts
pnpm exec vitest run packages/adapters/src/runtime/pi
pnpm exec vitest run packages/adapters/src/tasks/background-helpers.test.ts
pnpm --filter @ella/adapters check
pnpm exec biome check packages/adapters/src docs/architecture
```

最终全量：`pnpm check`、`pnpm lint`、`pnpm test`（记录既有失败与本次回归）。

---

## 7. 风险与人工决策

| 项 | 说明 | 建议 |
| --- | --- | --- |
| 默认预算数值 | 过小会截断正常长任务，过大失去护栏意义 | 先采用保守非零默认值，上线后按真实用量调整 |
| Space / Organization 并发与费用限额 | 需要产品定义计费口径与公平性，且与“不要全局排队”约束冲突 | 单独立项，先做可观测与告警，再决定是否硬限 |
| 沙箱命令时长 / 总量预算 | 已按 `shell` / `user_computer_shell` 墙钟耗时实现 | 若需 Provider 精确执行时间，再在 Provider 描述符声明指标 |
| 内容采集保留期 / 权限 | 涉及合规与运维策略 | 由部署方配置 OTLP 后端保留策略，本轮只保证脱敏 |
| Phase 3 拆分 | 文件大、回归面广 | P1 稳定并跑通全量后再逐职责移动 |
| Postgres 集成 / E2E | 本地全量 1482/1483 通过；唯一失败为既有 messaging STOP 用例 | 该用例单独复跑仍失败且与本次改动无关，见 `16` 第 4.4 节；E2E 交由 CI |

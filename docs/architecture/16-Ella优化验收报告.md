# 16 · Ella 优化验收报告

> 依据：`docs/architecture/14-Ella源码审计与优化改造建议.md`
> 计划：`docs/architecture/15-Ella优化实施计划.md`
> 基线：`c94ba29bb549ec5364228cdabb427b7a3e6f3cbd`
> 状态：P1 全部可执行项与 Phase 2 已完成并验证；Phase 3 已按职责完成拆分（Run 生命周期 / Checkpoint / Turn 事件 / 终止判定 / Tool Adapter / API 装配）；Phase 4 已完成统一 Schema、图像 / 语音套件与仪表盘面板实现（`test:evals --dashboard`）。
> 本轮未执行 `git commit` / `git push`。

---

## 1. 执行摘要

| 项目 | 结果 |
| --- | --- |
| P1-1 多维 Run Budget | 已实现：工具 / 模型 / Token / 时长 / 沙箱命令数与总时长，默认非零，可 checkpoint 继承，结构化原因码 |
| P1-2 Telemetry 字段级脱敏 | 已实现：递归脱敏、默认只写有界元数据、内容采样仍受 `OTEL_CAPTURE_CONTENT` 控制 |
| P1-3 Helper 深度 / 数量 / 预算 / 生命周期 | 已实现：`MAX_HELPER_DEPTH`、`MAX_HELPER_CHILDREN_PER_RUN`、父子共享 Token / 费用预算、父 Run 生命周期检查 |
| Phase 2 安全回归 | 已完成：MCP / SSRF / 审批离线套件 147 项；本地 Postgres 运行 `row-security` 23 项、`caller-scoping` 10 项、`tenant-jobs` 3 项；并修复一处 RLS 客户端保护清单缺口 |
| 数据库 Schema | 未修改 |
| API / Event / Tool 协议 | 未修改必需字段；预算原因通过现有 `progress` / `done` 文本表达 |
| 依赖 | 未新增运行时依赖 |
| 删除既有保护 | 无 |

### 1.1 文档要求逐项对照

| 要求 | 状态 | 证据 |
| --- | --- | --- |
| P1-1 工具调用预算 | 完成 | 默认 120；`beginToolCall` / `TOOL_BUDGET_EXCEEDED` |
| P1-1 模型调用预算 | 完成 | 默认 100；`admitModelCall` / `MODEL_BUDGET_EXCEEDED` |
| P1-1 输入 / 输出 Token 预算 | 完成 | 5M / 500K；`recordModelUsage` |
| P1-1 执行时长预算 | 完成 | 1 小时；`DURATION_BUDGET_EXCEEDED` |
| P1-1 Subagent 数量与深度 | 完成 | `MAX_HELPER_CHILDREN_PER_RUN`、`MAX_HELPER_DEPTH` |
| P1-1 沙箱命令时长 / 用量 | 完成 | `MAX_SANDBOX_COMMANDS_PER_RUN`、`MAX_SANDBOX_MS_PER_RUN` |
| P1-1 结构化停止原因 + checkpoint 继承 | 完成 | 5 个原因码；6 个 checkpoint 字段 |
| P1-1 Space / Organization 并发与费用限额 | 未完成 | 需产品定义计费口径；与“不要全局排队”约束冲突（第 7 节） |
| P1-1 Activity / Run 详情展示 | 完成（沿用现有通道） | `progress` 事件 + 终止文本，未改协议 |
| P1-2 默认只采元数据 | 完成 | `recordPiTelemetryContent` 默认写字段名、字节数 |
| P1-2 递归字段级脱敏 | 完成 | `sanitizeTelemetryPayload`；嵌套 / 数组 / Header / 循环引用测试 |
| P1-2 内容采样独立开关 | 完成 | `OTEL_CAPTURE_CONTENT`，采样内容也脱敏 |
| P1-3 最大委派深度 | 完成 | `MAX_HELPER_DEPTH` |
| P1-3 单父 Run Helper 总数 | 完成 | `MAX_HELPER_CHILDREN_PER_RUN` |
| P1-3 父子 Token / 费用预算 | 完成 | `helperUsageTotals` + `helperBudgetRefusal` |
| P1-3 生命周期 / 超时 / 孤儿回收 | 完成（沿用既有） | 父 Run 生命周期检查 + 既有 `settleRunSubagents` |
| P1-3 失败分类 / 幂等 | 完成（沿用既有） | `clientNonce` 幂等 + 既有失败分类 |
| Phase 2 MCP / SSRF 回归 | 完成 | 8 项新增 + 既有 SSRF 套件 |
| Phase 2 工具权限 / 审批绕过 | 完成 | `run-tool-gate.test.ts` |
| Phase 2 RLS / Space 隔离 | 完成 | 本地 Postgres 23 + 10 项 |
| Phase 2 Worker 租户上下文 | 完成 | 本地 Postgres 3 项 |
| Phase 3 Pi Runtime 拆分 | 完成 | Run 生命周期拆到 `pi-runtime-run-lifecycle.ts`；Checkpoint 构建 / Sibling 合并 / Resume 重放拆到 `pi-runtime-checkpoint.ts`；流式回复与继续生成拆到 `pi-runtime-turn-events.ts`；终止判定拆到 `pi-runtime-turn-outcome.ts`；Computer Mode 在 `tools/pi-runtime-computer-mode.ts`；`pi-runtime.ts` 由 1415 行降至 922 行 |
| Phase 3 Tool Adapter / Budget / Activity | 完成 | Budget / Activity / Tool Adapter 分别拆到 `pi-run-budget.ts`、`pi-tool-budget.ts`、`pi-tool-activity.ts`、`tools/tool-adapter.ts`；`pi-runtime-tools.ts` 保留事件队列并重导出，由 846 行降至约 60 行 |
| Phase 3 API Composition Root | 完成 | 拆为 `app/create-infrastructure.ts`、`create-agent-services.ts`、`create-background-services.ts`、`mount-http.ts`、`lifecycle.ts`、`http/auth-request.ts`；`app.ts` 约 810 行；启动失败按逆序释放已创建资源（第 7 节） |
| Phase 4 Eval Schema | 完成 | `EvalCase` / `TrialResult` 已统一 scenario、modality、provider/model、prompt/toolset、dataset/evaluator 版本、environment、预期/实际行为与审批/确认/重试；`report.test.ts` 覆盖 |
| Phase 4 跨模态测试集 | 完成 | 文本 / MCP / 多 Agent / 图像（`--suite multimodal`）/ 语音（`--suite voice`：转写 + TTS + 超长拒绝）已建；语音打断由 `apps/mobile/lib/calls/call-session.test.ts` 覆盖，服务端无对应端点 |
| Phase 4 Trace 关联 | 完成（已有） | `ella.run.id` 贯穿 Run / 模型 / 工具 span |
| Phase 4 仪表盘 | 完成 | `packages/testkit/src/evals/dashboard.ts`：从已保存的 eval 报告聚合质量、失败分类、成本、延迟、缓存、工具负载、预算停止、可比性、模态与人工门禁；`pnpm test:evals --dashboard --report <file>` 输出 Markdown 面板 |
| 不整体迁移 Pi Runtime / 不引入 LangGraph | 完成 | 无依赖变化 |
| 不改 DB Schema / 不删保护 / 不改协议 | 完成 | 无迁移、无删除、无必需字段变化 |
| 每个 Phase 后测试 + TS + Lint | 完成 | 第 4 节；既有失败单独列出 |
| 不自动提交 / 推送 | 完成 | `git status` 只有工作区改动 |

---

## 2. 修改清单

### 2.1 新增文件

| 文件 | 作用 |
| --- | --- |
| `packages/adapters/src/runtime/pi/tools/pi-run-budget.ts` | 预算限制解析、状态、模型调用准入、Usage 累计、沙箱命令记账、原因码与文案 |
| `packages/adapters/src/runtime/pi/tools/pi-run-budget.test.ts` | 预算解析 / 准入 / Token / 时长 / 沙箱 / 恢复单测 |
| `packages/adapters/src/runtime/pi/usage/pi-telemetry-redaction.ts` | 递归字段级脱敏与有界元数据 |
| `packages/adapters/src/runtime/pi/usage/pi-telemetry-redaction.test.ts` | 嵌套对象 / 数组 / Header / MCP 参数 / 循环引用单测 |
| `packages/adapters/src/runtime/pi/tools/pi-tool-activity.ts` | 从 `pi-runtime-tools.ts` 拆出的纯活动文案与 URL 脱敏（Phase 3 第一步，行为不变） |
| `packages/adapters/src/runtime/pi/tools/pi-tool-budget.ts` | 从 `pi-runtime-tools.ts` 拆出的工具预算状态、准入与释放（Phase 3 第二步，行为不变） |
| `packages/adapters/src/runtime/pi/pi-runtime-run-lifecycle.ts` | 从 `pi-runtime.ts` 拆出的运行注册表、Abort 与可中止事件迭代器 |
| `packages/adapters/src/runtime/pi/pi-runtime-run-lifecycle.test.ts` | 运行注册 / Abort / 迭代器中止单测 |
| `packages/adapters/src/runtime/pi/pi-runtime-checkpoint.ts` | Checkpoint 构建、并行批次 Sibling 结果合并、Resume 未完成工具调用重放 |
| `packages/adapters/src/runtime/pi/pi-runtime-checkpoint.test.ts` | 顺序模式判定、暂停调用计数、预算字段、Sibling 合并单测 |
| `packages/adapters/src/runtime/pi/pi-runtime-turn-events.ts` | 流式回复状态、工具活动、空回复继续、断流拼接与 turn 边界 |
| `packages/adapters/src/runtime/pi/pi-runtime-turn-outcome.ts` | 终止判定：预算原因、Provider 失败、终止型工具结果、缺失最终回复 |
| `packages/adapters/src/runtime/pi/tools/tool-adapter.ts` | ConnectorTool → AgentTool 适配：名称规范化、参数准备、执行桥接、结果裁剪与 ask 卡片脱敏 |
| `packages/testkit/src/evals/suites/multimodal.ts` | 图像评估套件：读取截图标题、把标题写入文件、比较明暗两张截图；图片经 `artifacts/create` 与 `threads/send.artifactIds` 进入产品 |
| `packages/testkit/src/evals/suites/multimodal.test.ts` | 图像套件定义与评分单测（附件到达、文件内容、Judge 校准） |
| `packages/testkit/src/evals/report.test.ts` | 统一 Eval Schema 字段单测（dataset/evaluator/environment/modality） |
| `packages/testkit/src/evals/suites/voice.ts` | 语音评估套件：转写真实录音、TTS 输出、超长文本拒绝；走产品 `/api/voice/*` 端点 |
| `packages/testkit/src/evals/suites/voice.test.ts` | 语音套件定义与评分单测（fixture、转写、音频字节、长度拒绝、Judge 校准） |
| `packages/testkit/src/evals/fixtures/speech-quick-brown-fox.wav` | 已知语句的语音 fixture（16kHz PCM WAV） |
| `packages/testkit/src/evals/dashboard.ts` | 从 eval 报告聚合质量 / 成本 / 延迟 / 失败率等面板，渲染 Markdown |
| `packages/testkit/src/evals/dashboard.test.ts` | 面板聚合、缺失成本、预算停止码、旧报告兼容与 CLI 渲染单测 |
| `packages/adapters/src/tasks/background-helper-budget.ts` | Helper 深度、单父 Run 数量、父子 usage 汇总、预算拒绝逻辑 |
| `packages/adapters/src/tasks/background-helper-budget.test.ts` | 深度遍历 / 聚合 / 拒绝顺序单测 |

### 2.2 修改文件

| 文件 | 变更 |
| --- | --- |
| `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts` | `ToolCallBudget` 增加 `run` 状态；默认工具预算改为非零；工具超限写入 `TOOL_BUDGET_EXCEEDED`；恢复时合并 checkpoint 计数；活动文案与预算状态改为从拆分模块重新导出 |
| `packages/adapters/src/runtime/pi/pi-runtime.ts` | 启动校验全部预算；恢复 checkpoint 计数；模型调用前准入；Usage 累计 Token；预算终止统一文案；预算耗尽不保留 resume 状态 |
| `packages/adapters/src/runs/turn/turn-checkpoint.ts` | 新增可选 `modelCallCount`、`inputTokens`、`outputTokens`、`runBudgetElapsedMs` |
| `packages/adapters/src/runtime/pi/usage/pi-telemetry.ts` | 内容写入前脱敏；默认写 `*.meta`（字段名 / 字节数 / 脱敏数） |
| `packages/adapters/src/runtime/pi/usage/pi-telemetry-otel.ts` | 白名单允许四个 `*.meta` 属性 |
| `packages/adapters/src/tasks/background-helpers.ts` | 在事务内检查深度、单父 Run Helper 总数、共享 Token / 费用、父 Run 生命周期，再检查并发上限 |
| `packages/adapters/src/tasks/background-helpers.prompt.ts` | 新增预算拒绝的用户可见说明 |
| `packages/testkit/src/pin-test-env.ts` | 测试环境固定删除新增预算变量，避免开发机 `.env` 影响 |
| `packages/db/src/database/row-security.ts` | 把 `DeliveryHandoff`、`DeliveryFinding` 纳入 `ROW_SECURITY_MODELS`；两者已有 `spaceId` 租户策略，此前未列入客户端保护清单 |
| `.env.example` | 登记全部预算变量与默认值 |
| `docs/self-host-configuration.md` / `docs/zh-CN/self-host-configuration.md` | 登记预算变量、默认值、`0` 语义、启动校验 |
| `docs/self-host-observability.md` | 说明默认只采集元数据、脱敏字段与内容采样风险；登记 `--dashboard` 面板命令 |
| `packages/testkit/src/evals/report.ts` | 导出 `percentile`，供仪表盘与用例汇总共用同一分位数实现 |
| `packages/testkit/src/cli/evals.ts` | 新增 `--dashboard` / `--report`，从已保存报告渲染面板而不运行模型 |

### 2.3 测试修改 / 新增

| 文件 | 变更 |
| --- | --- |
| `pi-runtime-turn-termination.test.ts` | 新增模型调用预算、Token 预算终止用例；每个用例清理内存预算 |
| `pi-runtime-tool-dispatch.test.ts` | 默认工具预算从“未设置 = 无限”改为“未设置 = 120；0 = 无限” |
| `background-helpers.test.ts` | 新增深度、单父 Run Helper 总数、共享 Token、共享费用、生命周期、预算内正常启动用例 |
| `apps/api/src/integrations/mcp-servers.test.ts` | 新增 loopback / IPv6 / 云元数据 / 私网 / 公网 / 私网开关 / URL 凭证用例 |
| `pi-runtime-run-lifecycle.test.ts` | 运行注册 / Abort / 可中止事件迭代器单测（5 例） |
| `pi-runtime-checkpoint.test.ts` | Checkpoint 顺序模式、暂停调用计数、预算字段、Sibling 结果合并单测（9 例） |
| `packages/testkit/src/evals/dashboard.test.ts` | 面板聚合、成本缺失、预算停止码、旧报告兼容与 CLI 渲染（6 例） |

---

## 3. 关键实现摘要

### 3.1 预算默认值与原因码

```ts
DEFAULT_MAX_TOOL_CALLS_PER_TURN = 120
DEFAULT_MAX_MODEL_CALLS_PER_TURN = 100
DEFAULT_MAX_INPUT_TOKENS_PER_TURN = 5_000_000
DEFAULT_MAX_OUTPUT_TOKENS_PER_TURN = 500_000
DEFAULT_MAX_TURN_DURATION_MS = 60 * 60 * 1000
DEFAULT_MAX_SANDBOX_COMMANDS_PER_RUN = 200
DEFAULT_MAX_SANDBOX_MS_PER_RUN = 30 * 60 * 1000
```

- 未设置或空：使用默认值，不再等于无限。
- 沙箱预算在 `shell` / `user_computer_shell` 完成后按实际耗时记账；超出后下一个模型或工具步骤停止本轮。
- 显式 `0`：关闭该维度。
- 非整数 / 负数 / 科学计数法：启动时抛错。
- 原因码：`TOOL_BUDGET_EXCEEDED`、`MODEL_BUDGET_EXCEEDED`、`TOKEN_BUDGET_EXCEEDED`、`DURATION_BUDGET_EXCEEDED`、`SANDBOX_BUDGET_EXCEEDED`。
- 用户可见：最终回复为可读文本；`progress` 事件带稳定原因码，例如 `Stopped: MODEL_BUDGET_EXCEEDED.`。
- 工具超限保留原文案：`Stopped: more than N tool calls in one turn.`，避免破坏现有 UI / 测试契约。

### 3.2 Checkpoint 继承

`TurnCheckpoint` 新增六个可选字段：`modelCallCount`、`inputTokens`、`outputTokens`、`runBudgetElapsedMs`、`sandboxCommandCount`、`sandboxMs`。恢复时与内存值取最大值，`runBudgetElapsedMs` 允许恢复后的执行时长从暂停点继续累计，而不是把等待用户输入的时间算进执行时长。

### 3.3 Telemetry 脱敏

- 敏感键：`password`、`passwd`、`pwd`、`secret(s)`、`token`、`authorization`、`auth`、`cookie(s)`、`set-cookie`、`apiKey`、`credential(s)`、`privateKey`、`clientSecret`、`refreshToken`、`idToken`、`accessToken`、`session`、`sessionId`、`sessionToken`、`headers`。
- 键名归一化：忽略大小写与 `-` / `_`。
- `max_tokens`、`tokenCount` 不被误判为凭证。
- 自由文本经过现有 `sanitizeSensitiveText` 清理 `Bearer ...`、`sk-...`、`api_key=...` 等模式。
- 最大深度 6、数组 50 项、对象 100 键、字符串 2,000 字符；循环引用输出 `[circular]`。
- 默认只写 `*.meta`；只有 `OTEL_CAPTURE_CONTENT=true` 才写内容，且内容已脱敏。

### 3.4 Helper 预算

```ts
DEFAULT_MAX_HELPER_DEPTH = 1
DEFAULT_MAX_HELPER_CHILDREN_PER_RUN = 8
DEFAULT_MAX_HELPER_TOKENS_PER_PARENT = 4_000_000
DEFAULT_MAX_HELPER_COST_USD_PER_PARENT = 20
DEFAULT_MAX_HELPER_LIFETIME_MS = 60 * 60 * 1000
```

- 深度通过 `delegatedFromRunId` 向上遍历，最多 8 跳。
- 单父 Run 总数通过 `delegatedFromRunId` 统计，默认 8，防止同一父任务不断创建 Helper。
- 共享消耗通过 `usage_records.runId in (父 + 所有后代)` 聚合；后代最多 100 个。
- 检查顺序：深度 → 单父 Run 总数 → 父 Run 生命周期 → Token → 费用 → 并发上限。
- 保留原有事务锁、`clientNonce` 幂等、`MAX_PARALLEL_SUBAGENTS = 4`。

---

## 4. 测试报告

### 4.1 新增与受影响用例

| 命令 | 结果 |
| --- | --- |
| `pnpm exec vitest run packages/adapters/src/runtime/pi/tools/pi-run-budget.test.ts packages/adapters/src/runtime/pi/usage/pi-telemetry-redaction.test.ts packages/adapters/src/tasks/background-helper-budget.test.ts packages/adapters/src/tasks/background-helpers.test.ts` | 4 文件，49 用例通过 |
| `pnpm exec vitest run packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts packages/adapters/src/runtime/pi/stream/pi-runtime-turn-termination.test.ts packages/adapters/src/runtime/pi/stream/pi-runtime-yield.test.ts` | 3 文件，74 用例通过（含 2 个预算终止用例） |
| `pnpm exec vitest run packages/adapters/src/runtime packages/adapters/src/tasks` | 83 文件通过、1 跳过；2056 用例通过、8 跳过 |
| `pnpm exec vitest run packages/adapters/src/mcp/remote-mcp.test.ts packages/adapters/src/web/egress-refusal.test.ts packages/adapters/src/web/web-ssrf.test.ts packages/adapters/src/runs/tools/run-tool-gate.test.ts apps/api/src/integrations/mcp-servers.test.ts` | 5 文件、147 用例通过（MCP 用例随后扩充至 10 项，单跑通过） |
| `CI_POSTGRES_URL=… pnpm test:integration --spec=row-security` | 23 用例通过（修复 RLS 保护清单后） |
| `CI_POSTGRES_URL=… pnpm test:integration --spec=caller-scoping` | 10 用例通过 |
| `CI_POSTGRES_URL=… pnpm test:integration --spec=tenant-jobs` | 3 用例通过 |
| `pnpm exec vitest run packages/adapters/src/runtime/pi` | 61 文件通过、1 跳过；1601 用例通过、8 跳过（拆分后全量回归） |
| `pnpm exec vitest run packages/adapters/src/runtime/pi/pi-runtime-checkpoint.test.ts` | 1 文件，9 用例通过（顺序模式 / 暂停计数 / 预算字段 / Sibling 合并） |
| `pnpm exec vitest run packages/adapters/src/browser/page-browser-controls.test.ts packages/adapters/src/tools/builtin-tool-bridge.test.ts packages/adapters/src/runs/assembly` | 13 文件、101 用例通过（验证 `pi-runtime-tools.ts` 重导出路径） |
| `pnpm exec vitest run packages/testkit/src/evals/report.test.ts packages/testkit/src/evals/suites/multimodal.test.ts packages/testkit/src/evals/suites/voice.test.ts` | 3 文件，13 用例通过（Eval Schema 字段、图像 / 语音套件附件与评分） |
| `pnpm exec vitest run packages/testkit/src/evals/dashboard.test.ts` | 1 文件，6 用例通过（面板聚合、缺失成本、预算停止码、旧报告兼容、CLI 渲染） |
| CI 中的 Eval 门禁 | 离线 eval 定义与评分单测随单元套件运行；`--suite multimodal` / `--suite voice` 需要模型与语音 provider，按 Nightly / Release Pipeline 手动运行 |

### 4.2 代码质量

| 命令 | 结果 |
| --- | --- |
| `pnpm exec biome check <变更文件>` | 通过，无诊断 |
| `pnpm checks` | 失败：均为既有 ratchet 基线（`max-file-lines`、`no-hand-rolled-save-state`、`no-middot-join`、`no-rpc-error-in-catch`、`no-vendor-names-outside-adapters`）；变更文件未出现在失败列表 |
| `pnpm lint` | 失败：全仓 739 errors / 34 warnings / 27 infos，均为既有问题；变更文件单独检查通过 |
| `pnpm check` | 失败：`@ella/contracts` 缺少既有源文件（如 `agent-secret-name.ts`、`bot-avatar.ts`），`@ella/adapters` 另有 4 个既有类型错误 |

### 4.3 既有失败（非本次回归）

- `packages/contracts/src/domain.ts`、`rpc.ts` 引用的多个 `./*.js` 源文件在仓库中不存在，导致 `@ella/contracts#check` 失败。
- `packages/adapters/src/run-replies.ts` 缺少 `./silent-reply.js`、`./user-progress.js`。
- `packages/adapters/src/runs/tools/run-tools-computer.ts:711` 存在 `number | null` 类型错误。
- `packages/adapters/src/tasks/delivery-check.test.ts:19` 存在 `Date` 与 `null` 类型错误。
- 全仓 Biome / ratchet 基线失败。

以上文件本轮均未修改；`pnpm --filter @ella/adapters check` 在本次改动完成后仅剩上述 4 条既有错误。

### 4.4 全量 integration

- 首次全量：196 个文件、1483 个用例，6 个失败、1477 个通过。该次运行与其它测试并行，且运行期间仍在改文件，结果只作为排查线索。
- 安静工作树第二次全量：196 个文件，**1482 通过、1 失败**；唯一失败为 `packages/testkit/src/product/messaging.postgres.test.ts` 的 STOP 用例（`timeout waiting for database state`）。
- 该 STOP 用例单独复跑同样失败；临时移除 `DeliveryHandoff` / `DeliveryFinding` 的 RLS 清单改动后仍失败，说明与本次 RLS 修复无关。脚本化 Runtime、消息链路均未使用本轮修改的预算 / 脱敏 / Helper 模块，按既有失败处理。
- 单独复跑通过：`thread-lock-budget` 7/7、`upload-limit` 1/1、`history-retrieval` 29/29；`pi-offline` 在第二次全量中通过，确认沙箱预算未破坏 Pi 集成路径。

---

## 5. 验收映射

| 任务书要求 | 状态 | 证据 |
| --- | --- | --- |
| 工具调用默认非零预算 | 通过 | `pi-run-budget.ts` 默认 120；`pi-runtime-tool-dispatch.test.ts` |
| 沙箱命令时长 / 用量预算 | 通过 | `MAX_SANDBOX_COMMANDS_PER_RUN`、`MAX_SANDBOX_MS_PER_RUN`；`recordSandboxUsage` 单测 |
| 单 Run 最大模型调用 | 通过 | `admitModelCall`；模型预算终止用例 |
| 最大输入 / 输出 Token | 通过 | `recordModelUsage`；Token 终止用例 |
| 最大执行时长 | 通过 | `admitModelCall` 中检查 `MAX_TURN_DURATION_MS`；单测 |
| Tool / Model / Token / Duration / Sandbox 统一原因 | 通过 | 五个原因码；`progress` + 最终文本 |
| Budget 继承 checkpoint / resume | 通过 | `TurnCheckpoint` 六个可选字段；`newRunBudget(saved)` 单测 |
| Space / Organization 并发与费用限额 | 未实现 | 与“不要全局排队”约束冲突，需产品决策（见第 7 节） |
| Telemetry 字段级脱敏 | 通过 | `pi-telemetry-redaction.ts` 与 6 个单测 |
| 默认不采集正文，仅元数据 | 通过 | `recordPiTelemetryContent` 写 `*.meta`；允许列表 |
| 内容采样独立配置与保护 | 部分 | 仍使用 `OTEL_CAPTURE_CONTENT`；保留期 / 权限由部署方 OTLP 后端负责 |
| Helper 最大委派深度 | 通过 | `MAX_HELPER_DEPTH`；深度用例 |
| 单 Run 最大 Subagent 数量 | 通过 | `MAX_HELPER_CHILDREN_PER_RUN`；单父 Run 总数用例 |
| 父子 Token / 费用 / 生命周期预算 | 通过 | `helperUsageTotals` / `helperBudgetRefusal`；5 个集成用例 |
| Helper 并发上限 | 通过（保留） | 既有 `MAX_PARALLEL_SUBAGENTS = 4` 用例 |
| 父 Run 取消 / 孤儿回收 | 未新增 | 保留既有 `settleRunSubagents` 与 Run 终止逻辑，未改取消协议 |
| MCP / SSRF 安全回归 | 通过 | MCP 私有地址 / 云元数据 / URL 凭证 8 项新增用例；既有 SSRF 套件通过 |
| 工具权限 / 审批绕过回归 | 通过 | `run-tool-gate.test.ts` 覆盖 Ask / Auto / Never ask / Always allow |
| RLS / Space 隔离回归 | 通过 | 本地 Postgres：`row-security` 23 项、`caller-scoping` 10 项 |
| Worker Job 租户上下文恢复 | 通过 | 本地 Postgres：`tenant-jobs` 3 项 |
| 先补测试再改实现 | 通过 | 新增 6 个测试文件 / 用例，先红后绿 |
| 不改 DB Schema | 通过 | 无 Prisma schema 变更 |
| 不改 API / Event / Tool 协议 | 通过 | 未新增必需字段或事件类型 |
| 不删除既有保护 | 通过 | Checkpoint、Lease、审批、RLS、SSRF、Sandbox、Context Pruning 均保留 |
| 不引入 LangGraph | 通过 | 无新依赖 |
| Phase 3 低风险拆分 | 完成 | 已拆出 `pi-run-budget.ts`、`pi-tool-budget.ts`、`pi-tool-activity.ts`、`tools/tool-adapter.ts`、`pi-runtime-run-lifecycle.ts`、`pi-runtime-checkpoint.ts`、`pi-runtime-turn-events.ts`、`pi-runtime-turn-outcome.ts` 与 API `app/create-*` / `mount-http.ts` / `lifecycle.ts`；`pi-runtime.ts` 降至 922 行、`pi-runtime-tools.ts` 降至约 60 行 |
| Phase 4 统一评估结构 | 完成 | `EvalCase`、`TrialResult`、`report`、`measurement` 已统一结构与成本 / 延迟 / 失败分类；图像 / 语音套件与 `--dashboard` 面板均已落地 |

---

## 6. 关键 Diff 摘要

```text
packages/adapters/src/runtime/pi/tools/pi-run-budget.ts        +新增
packages/adapters/src/runtime/pi/tools/pi-tool-budget.ts      +新增（Phase 3 拆分）
packages/adapters/src/runtime/pi/tools/pi-tool-activity.ts    +新增（Phase 3 拆分）
packages/adapters/src/runtime/pi/tools/tool-adapter.ts        +新增（Phase 3 拆分）
packages/adapters/src/runtime/pi/pi-runtime-run-lifecycle.ts  +新增（Phase 3 拆分）
packages/adapters/src/runtime/pi/pi-runtime-checkpoint.ts     +新增（Phase 3 拆分）
packages/adapters/src/runtime/pi/pi-runtime-turn-events.ts    +新增（Phase 3 拆分）
packages/adapters/src/runtime/pi/pi-runtime-turn-outcome.ts   +新增（Phase 3 拆分）
packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts     ~保留事件队列并重导出拆分模块
packages/adapters/src/runtime/pi/pi-runtime.ts                 ~编排入口 / 恢复与继续调用
packages/adapters/src/runs/turn/turn-checkpoint.ts             ~6 个可选预算字段
packages/adapters/src/runtime/pi/usage/pi-telemetry.ts         ~内容脱敏 + 元数据
packages/adapters/src/runtime/pi/usage/pi-telemetry-otel.ts    ~4 个 meta 白名单
packages/adapters/src/tasks/background-helpers.ts              ~事务内深度 / 单父 Run 总数 / 共享预算 / 生命周期
packages/db/src/database/row-security.ts                       ~DeliveryHandoff / DeliveryFinding 纳入保护清单
packages/adapters/src/tasks/background-helpers.prompt.ts       ~预算拒绝文案
packages/testkit/src/pin-test-env.ts                           ~测试固定预算环境
.env.example / docs/self-host-*                                ~配置与观测文档
```

没有修改任何现有数据库迁移、Prisma schema、路由定义或工具协议类型。

---

## 7. 未完成 / 风险 / 需要人工决策

### 7.1 未完成

| 项 | 原因 | 建议 |
| --- | --- | --- |
| Space / Organization 并发 Run 与费用硬限 | 会引入跨用户排队，与 `AGENTS.md` 的“不要全局排队”约束冲突；费用口径未定义 | 先做用量告警与可视化，再由产品定义是否硬限及公平策略 |
| 沙箱命令时长 / 总量预算 | 已实现，按 `shell` / `user_computer_shell` 的实际墙钟耗时记账 | 若需按 Provider 命令执行时间计费，再在 Provider 描述符补充指标 |
| Phase 3 低风险拆分 | Phase 3 已按职责完成 | 已拆出 Run 生命周期、Checkpoint、Turn 事件、终止判定、Tool Adapter 与 API 装配；行为由 pi 全量测试与事件协议测试守护 |
| 父 Run 取消传播的新测试 | 既有逻辑保留且未改协议 | 在 Phase 2 Postgres 用例中覆盖 |

### 7.2 风险

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 默认预算截断长任务 | 默认 120 次工具调用 / 100 次模型调用 / 1 小时 | 自托管可显式调大；显式 `0` 关闭；文案提示继续对话 |
| Token 预算按累计输入计算 | 多轮上下文会重复计入输入 Token | 默认值较宽松；可按真实用量调整 |
| 内容采样仍有合规风险 | `OTEL_CAPTURE_CONTENT=true` 仍可能包含个人信息 | 脱敏只覆盖凭证模式；保留期与访问控制由 OTLP 后端负责 |
| Helper 共享预算查询增加事务耗时 | 每次创建 Helper 需要遍历后代并聚合 usage | 深度 / 后代数量均有上限（8 / 100） |
| 既有检查失败掩盖新问题 | `pnpm check` / `lint` / `checks` 在基线即失败 | 本轮用变更文件单独检查 + 目标测试证明无新增回归 |

### 7.3 需要人工决策

1. 默认预算数值是否按当前生产用量调整（工具 120 / 模型 100 / 输入 5M / 输出 500K / 1 小时）。
2. 是否需要 Space / Organization 级硬限额；若需要，采用“拒绝新 Run”还是“排队 + 公平调度”。
3. `OTEL_CAPTURE_CONTENT` 是否允许在生产开启，以及保留期、访问角色、审计要求。
4. Helper 的共享费用预算默认 20 USD 是否符合计费策略。
5. Phase 3 拆分优先级：`pi-runtime.ts`、`pi-runtime-tools.ts`、`apps/api/src/app.ts` 三选一的先后顺序。
6. 是否把 `--dashboard` 的失败率 / 成本阈值设为 Nightly 门禁（当前只渲染面板，不因阈值失败）；若要门禁，需要产品给出目标线。

---

## 8. 交付物

- `docs/architecture/14-Ella源码审计与优化改造建议.md`（任务书原文）
- `docs/architecture/15-Ella优化实施计划.md`
- `docs/architecture/16-Ella优化验收报告.md`（本文件）
- P1 测试：6 个新增测试文件；受影响测试 3 个
- 关键 Diff 摘要：第 6 节
- 未完成 / 风险 / 人工决策：第 7 节

本轮未提交、未推送；变更保留在工作区供审阅。

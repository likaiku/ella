# Agent V7 E5 现有实现审计：Agent Builder 配置工作台

- 审计基线：`0c962cc90`（E4 Run Revision Binding 完成提交）
- 审计日期：2026-12-01
- 审计范围：Bot 设置页、E1 配置契约、E2 Draft/Revision、E3 Compiler 与诊断 UI、Web/Mobile 复用设施
- 结论：E5 是纯 UI 阶段。E1–E3 的服务端能力与 API 已在 HEAD 真实落地；缺口全部集中在编辑体验（结构化面板、状态机、自动保存/冲突、依赖选择器、诊断与 Diff、移动端）。

## 1. 前置阶段核实（真实实现，非仅类型定义）

| 阶段 | 交付 | 证据 |
|---|---|---|
| E1 | `AgentBehaviorConfigV1Schema` 全字段契约 | `packages/contracts/src/agents/agent-config.ts`（instructions/model/capabilities/memory/interaction/safety/metadata，含模板与 `secret://` 引用拒绝） |
| E2 | Draft / 不可变 Revision / 操作幂等 | `packages/db/prisma/schema.prisma:1255-1317`（`BotDraft`、`BotRevision`、`BotRevisionOperation`）；迁移 `packages/db/prisma/migrations/20270102000000_agent_config_revisions`；仓库 `packages/db/src/bots/agent-config-repository.ts`；提交 `fba3d960c` |
| E2 API | `agentConfig.*` 10 个过程 | `packages/contracts/src/bots/bots-rpc.ts:121-149`；视图契约 `packages/contracts/src/agents/agent-config-api.ts`；路由 `apps/api/src/routes/agent-config.ts` |
| E3 | Compiler + Resolver + Preflight + 执行准备 | `packages/adapters/src/agents/agent-config-{compiler,resolver,reader,service}.ts`；提交 `2e17d94ab`；运行时按编译配置执行 `packages/adapters/src/runs/assembly/run-assembly-compiled-config.ts` |
| 授权 | 统一 `bot:manage` / `bot:run` | `packages/db/src/bots/agent-config-authorization.ts`；API 装配 `apps/api/src/bots/agent-config-services.ts:45` |
| E3 UI | 仅 JSON 文本编辑器 | `apps/web/src/pages/shell/bots/agent-config-panel.tsx`（281 行） |

## 2. 现有 Bot 设置页结构（Web）

路由 `/app/:botId`（`apps/web/src/App.tsx:336`）→ Shell 侧栏 `apps/web/src/pages/shell/side-panel.tsx:152` → `apps/web/src/pages/shell/bots/bot-panel.tsx`（844 行）：

- 头部身份：头像/名称/邮箱（:550-587）；Computer 卡片（:589）；`BotServerSettings`（:592）；`BotMcpServers`（:593）；Routines、Pages、Open work（:594-632）。
- Settings 折叠区（:635-767）：`ModelRow`（:652）、通知/语音/check-ins/cross-space/fleet 开关（:666-735）、`InstructionSettings`（:737）、`KnowledgeSection`（记忆文档，:740）、Description（:743）、`ToolsGroup`（:749）、`AgentConfigPanel`（:763，JSON 编辑器）。
- `bot-settings-sections.tsx`、`bot-mcp-servers.tsx`、`instruction-settings.tsx` 等均为直接写 `bots.update` 的旧字段编辑器。

## 3. AgentConfigPanel（E3 交付）能力与缺口

已有：读 `agentConfig.{draft,revisions,health,configDiff,dependencies}` 与 `runs.list`；写 `saveDraft`（带 `expectedRevisionCounter`）、`preflight`、`publish`/`rollback`（`requestKey`）；发布门槛 `preflight.canPublish && checkedText === text`；依赖只读列表；顶层 section 级 "changed sections"；最近 Run 链接；`useSave` 统一 pending/error。

缺口（对照 E5 文档 §4）：

- 编辑面：整份 JSON 文本，无 11 个结构化面板；无字段级控件与校验定位。
- 状态机：仅按钮 pending，无 LOADING/CLEAN/DIRTY/SAVING/SAVE_FAILED/COMPILING/COMPILE_FAILED/READY_TO_PUBLISH/CONFLICTED/READ_ONLY 区分。
- 自动保存：无防抖；每次修改需手动 "Save draft"；无离开保护。
- 并发冲突：`CONFLICT` 仅以通用错误文案出现；无"服务器版本/本地版本"对比，无显式覆盖/重载选择。
- 依赖选择器：无 Skill/MCP/Computer 选择器；无安装/可用/权限状态；MCP 无显式 allowlist 编排（尽管服务端已强制非空且受 bot assignment 限制）。
- 诊断：只渲染 `issue.message` 与 suggestion 文本；不显示 code/severity/category/path/resourceId/autoFixable，无字段定位，无阻断发布标记。
- Diff：只列出顶层变化的 section 名；无字段级、无权限敏感突出、无"配置变化≠授权生效"提示。
- 发布：无变更摘要、无权限敏感变更确认。
- 移动端：`apps/mobile` 无任何 `agentConfig` 调用（全库检索为空）；`apps/mobile/app/bot-settings.tsx`（881 行）仍通过 `bots/update` 编辑 instructions/model/voice/开关等旧字段。

## 4. 双写漂移（本次审计发现的风险）

- `mapLegacyBotConfig`（`packages/db/src/bots/agent-config-mapper.ts:35`）只在首次建 Draft 时把旧 Bot 字段映射为 `AgentBehaviorConfigV1`（instructions、model pin、disabledBuiltinTools、skills、MCP、computer、replyMode、autoSpeak、voiceId、notifyOnFinish、name、description）。
- Worker 已按发布 Revision 的编译结果执行（`run-assembly-compiled-config.ts`），不再读取这些旧字段作为运行时行为来源。
- 因此发布后继续在设置页/移动端编辑 `bot.instructions`、模型、工具、语音等旧字段**对已发布 Bot 不再生效**，但 UI 仍表现为可编辑并保存成功——这是 E5 必须收口的"第二写入路径"。

## 5. 可复用设施

- 查询层：`apps/web/src/lib/query/query.ts`（`useSpaceQueries` 自动派生 `agentConfig.*`/`skills.*`/`mcp.*`/`computers.*`/`models.*` 查询；`useSave` 统一 pending/错误/失效重读；按 user+space 分区缓存）。
- 契约来源：`skills.agentSkills.list`（可复用技能目录，`AgentSkillCatalogEntry`）；`skills.skills.list` 为 TaughtSkill（教学录音，非可安装技能目录）；`mcp.servers.list` / `mcp.servers.forBot` / `mcp.assignments.list`；`computers.list`；`models` RPC。
- 编译依赖语义：`agent-config-reader.ts` 以 `agentSkill` 表解析 SKILL、以 `mcpServer`+`botMcpServer` assignment 解析 MCP（空 allowlist 与超出 assignment 的工具均报错）、以 `computer`+`computer:use` 解析 Computer。
- UI 原语：`FieldGroup/Field/FieldLabel/OptionSelect/SectionHeading/Textarea/Disclosure`（`@ella/ui-web`）；`apps/web/src/components/ai/` 的 loading/success 组件；`InstructionSettings` 已示范 `expectedInstructions` 乐观并发 + CONFLICT + Reload 交互。
- 测试设施：`@ella/core/test-async` 的 `deferred`/`flush`；`vi.waitFor`；现有 `agent-config-panel.test.tsx`（6 例）与 `bot-settings.test.tsx`；e2e `apps/web/e2e/bots/bot-crud.spec.ts` 的 `openBotSettings`。

## 6. 结论

E5 不需要新的数据模型、API 或授权机制；需要把现有 JSON 编辑器替换为结构化工作台，把旧设置写入路径收口到 Draft，并补齐状态机、自动保存/冲突、依赖选择器、诊断/Diff 与移动端基础适配。决策记录见 [ADR：Agent Builder 配置工作台](./adr-agent-builder-workbench.md)。

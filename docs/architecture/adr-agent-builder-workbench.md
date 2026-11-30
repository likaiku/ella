# ADR：Agent V7 E5 Agent Builder 可视化配置工作台

- 状态：**Proposed**
- 日期：2026-12-01
- 基线：`0c962cc90`（E4 完成提交）
- 关联审计：[Agent V7 E5 现有实现审计](./agent-v7-e5-existing-implementation-audit.md)
- 关联 E2/E3 ADR：[Draft 与 Revision](./adr-agent-draft-revision.md)、[Config Compiler 与 Dependency Resolver](./adr-agent-config-compiler-resolver.md)
- 关联方案：[E4–E8 实施总文档](./agent-v7-e4-e8-remaining-implementation.md)

## Context

E1–E3 已落地配置契约、不可变 Draft/Revision 与 Compiler，E4 已让 Run 绑定 Revision。但编辑体验仍是 E3 的临时形态：

- `apps/web/src/pages/shell/bots/agent-config-panel.tsx` 是一个整份 JSON 的 `Textarea`，无结构化面板、无自动保存、无冲突处理。
- 设置页与移动端同时保留旧 `bots.update` 字段编辑器（instructions、model、tools、voice 等）；这些字段只在首次建 Draft 时映射一次，之后对已发布 Bot 的运行不再生效，形成"可编辑但无效"的第二写入路径。
- Compile Report、Config Diff、依赖选择器都停在最小展示层，无法支撑"改配置 → 看诊断 → 发布"的完整工作流。

E5 要在不新增配置存储、不改 Runtime、不新增授权机制的前提下，把编辑层做实。

## Decision

### 1. Builder 是独立工作台页面，取代 JSON 编辑器

- 新路由 `/app/bots/:botId/builder`，全页布局（桌面端沿用 `WindowChrome`），不放进侧栏；布局为左侧面板导航、中间配置区、右侧诊断区。
- 入口：Bot 设置面板中的 "Agent configuration" 行（显示当前 Draft/发布状态与最近 Revision），以及 Run Detail 的"查看配置"入口。
- E3 的 JSON 编辑器随本阶段删除，不保留双入口——同一 Draft 只有一个编辑界面。
- 组件边界按总文档 §4.8：`BuilderPage` + 10 个面板 + `CompileDiagnosticsPanel` + `ConfigDiffPanel` + `PublishActionBar`，目录 `apps/web/src/pages/shell/bots/builder/`。

### 2. 唯一写入路径：复用 E2/E3 API，无新表、无新端点

- 读：`agentConfig.{draft, revisions, revision, health, configDiff, dependencies}`。
- 写：`agentConfig.saveDraft`（`expectedRevisionCounter` 乐观并发）、`agentConfig.preflight`、`agentConfig.publish` / `agentConfig.rollback`（`requestKey` 幂等）。
- 不实现总文档 §4.8 的候选端点（`GET /builder`、`POST /draft/diff`、`POST /draft/reset`）：`configDiff` 已返回 draft + published，字段级差异由客户端确定性计算；reset 不在验收范围。
- 本阶段无数据库迁移，不新增列、不建第二套配置存储；Revision 仍由服务端编译产生。

### 3. 旧设置写入路径收口

- 从 Bot 设置页移除与 `AgentBehaviorConfigV1` 重叠的旧编辑器：Instructions、模型行、工具启停、语音/通知/回复模式开关。它们统一由 Builder 面板编辑 Draft。
- 仍属 Bot 的内容留在设置页：身份（头像/名称/分区）、`BotServerSettings`、MCP 连接与 assignment 管理（连接、OAuth、工具分配是 Bot 资源管理，不等同于配置引用）、Routines、Pages、Open work、记忆文档（内容不是配置）。
- Bot 级策略开关（daily check-ins、cross-space communication、fleet management）不在 E1 契约内：放进 Builder 的 Advanced 面板，仍通过 `bots.update` 保存，明确属于 Bot 而非 Revision，不冒充授权。
- Identity 面板改 Bot 名称/描述后，保存 Draft 时把 `metadata.displayName/description` 同步为 Bot 当前值（派生展示字段，不构成第二存储）。
- 移动端 `bot-settings.tsx` 的 instructions 编辑改为走 Draft（见 §9）；其余旧字段行本期不动，其"对已发布 Bot 无效"属审计已知项，作为 E5 后续清理，不在 Builder 中复制这些控件。

### 4. 页面状态机（单一派生状态）

状态由「Draft 查询 + 本地快照 + 保存/预检结果 + 冲突标记」推导，不用多个布尔散落各处：

| 状态 | 进入条件 |
|---|---|
| `LOADING` | Draft 首次读取中 |
| `READ_ONLY` | Bot 已归档，或最近一次保存/发布被 `FORBIDDEN` 拒绝（角色被撤销的降级）；本期没有独立只读角色（`bot:manage` 同时覆盖读写） |
| `CLEAN` | 本地表单与服务端已保存 Draft 一致 |
| `DIRTY` | 本地表单偏离已保存快照 |
| `SAVING` | 自动保存请求在飞行中 |
| `SAVE_FAILED` | 保存失败（网络/5xx/校验），本地编辑保留，可重试 |
| `CONFLICTED` | 保存返回 `CONFLICT`（`expectedRevisionCounter` 过期） |
| `COMPILING` | 显式 Check（preflight）在飞行中 |
| `COMPILE_FAILED` | 最近一次 preflight 为 `BLOCKED` |
| `READY_TO_PUBLISH` | `preflight.canPublish` 且预检的配置与当前已保存 Draft 一致且无未保存修改 |

- 客户端 `AgentBehaviorConfigV1Schema.safeParse` 只做即时反馈；保存、预检、发布的最终判定一律以服务端为准。
- 服务端 `FORBIDDEN` 不会只出现在前端：`authorizeBot` 每次调用都在服务端执行（`agent-config-authorization.ts`）。

### 5. 自动保存与并发冲突

- 编辑后 900ms 防抖保存；同一时刻最多一个保存在飞；飞行中的继续编辑排队为一份最新快照，结束后补发。
- 每次保存携带进入编辑时拿到的 `expectedRevisionCounter`；成功后更新基线、counter，回到 `CLEAN`。
- `CONFLICT`：立即停止自动保存，进入 `CONFLICTED`；面板显示"服务器 Draft / 本地修改"的字段级差异，提供两个显式动作——载入服务器版本（丢弃本地）或"用我的覆盖"（携带新 counter 重新保存）。绝不静默覆盖，也不自动合并。
- 离开页面（路由切换、关闭窗口）在 `DIRTY`/`SAVING`/`SAVE_FAILED` 时提示未保存内容。
- Instructions 的每次按键只更新本地表单，不触发 Compile；Compile 仅在显式 Check 与 Publish 时发生，Publish 由服务端重新编译（现有 `publish` 行为）。
- 发布门槛：`READY_TO_PUBLISH` 且用户在确认中确认权限敏感变更（见 §7）。

### 6. 面板与字段映射（schema ↔ UI 一致）

| 面板 | `AgentBehaviorConfigV1` 字段 | 数据来源/控件 |
|---|---|---|
| Identity | —（Bot 身份）；`metadata.displayName/description` 同步 | `bots.update`；头像/名称沿用现有组件；Workspace/Space/状态只读 |
| Instructions | `instructions.system`（≤64k）、`responseStyle`、`language` | 大文本编辑器；模板/`secret://` 引用由 schema 拒绝并在字段上提示 |
| Model | `model.{mode,provider,modelId,thinkingLevel,fallbackPolicy}` | `inherit`/`pinned` 切换；provider/modelId 来自 models RPC；能力（tool-calling 等）未知显示 UNKNOWN，不猜测 |
| Tools | `capabilities.builtinTools[{id,enabled}]` | `BUILTIN_TOOL_NAMES` 启停列表 |
| Skills | `capabilities.skills[{skillId,required,expectedDigest?}]` | `skills.agentSkills.list`（`AgentSkillCatalogEntry`：name/source/readOnly/availability）；TaughtSkill（`skills.skills.list`）**不得**出现在此选择器，也不显示为已安装可执行 Skill；`expectedDigest` 保留在 Draft 中由编译校验，选择器不展示原始摘要 |
| MCP | `capabilities.mcpServers[{serverId,allowedTools,required}]` | `mcp.servers.forBot` + `mcp.assignments.list`；面板**不默认全选**，新挂载 server 的 allowlist 从空开始；空 allowlist 合法（explain：表示沿用 assignment 的全部已分配工具）；allowlist 中任一工具超出 assignment 或未发现时，编译报 `MCP_TOOL_SCOPE_INVALID` 拒绝发布 |
| Computer | `capabilities.computer.{enabled,computerId,policyRef}` | `computers.list`；显示 Space、Provider、状态与可用性 |
| Memory / Knowledge | `memory.{mode,policyRef}` | 模式与策略引用；记忆文档编辑留在设置页，面板给入口，不复制编辑器 |
| Interaction | `interaction.{replyMode,autoSpeak,voiceId,notifyOnFinish}` | 现有语音 RPC 与开关 |
| Advanced | `safety.{requestedPermissions,approvalProfileRef,networkProfileRef}`；Bot 级开关 | `AUTHORIZATION_PERMISSION_KEYS` 作为 requestedPermissions 目录；Bot 级开关经 `bots.update` |

字段覆盖由机械测试保证：一张 `FIELD_PANELS` 映射表覆盖 schema 的每一个叶子键，测试遍历 schema 校验无遗漏、无多余。

### 7. Compile 诊断与权限敏感 Diff

- 右侧诊断区展示预检 `CompileReport`：按 severity（INFO/WARNING/ERROR/CRITICAL）分组，每条显示 code、描述、path、resourceId、suggestion、autoFixable；点击 path 定位到对应面板/字段；ERROR/CRITICAL 明确标记"阻断发布"。
- 许可扩大类变更在发布前必须显式确认：`safety.requestedPermissions` 新增、Computer 由关到开、新增 MCP server/tool、新增 Skill、启用 builtin tool。确认对话框列出变更项；服务端仍独立执行授权与依赖校验，确认不是授权。
- Config Diff 面板对比 Draft 与已发布 Revision 的全部契约字段（instructions/model/tools/skills/mcp/computer/memory/interaction/metadata/safety），字段级展示；权限敏感项单独高亮；固定提示"配置变化不等同于授权生效"。

### 8. Builder 不接触 Secret

- `AgentBehaviorConfigV1` 无 secret 字段；Builder 不读取、不渲染、不序列化任何 Secret、Token、Credential；instructions 中的 `secret://` 与模板插值由 schema 拒绝。
- 依赖解析的 Secret 处理留在服务端 adapter（`agent-config-reader.ts` 经 secret store），前端只拿到解析状态与名称。

### 9. 移动端基础适配

- 新屏 `apps/mobile/app/bot-builder.tsx`：读取 Draft，编辑 Instructions（Draft 路径，`expectedRevisionCounter` 冲突提示），展示最近预检诊断摘要，支持 Check 与 Publish。
- 移动端 `bot-settings.tsx` 的 instructions 编辑改为打开该屏或经 Draft 保存，不再写旧 `bot.instructions`。
- 其余面板显式 Web-only（原生面板广度留作后续），不在移动端复制不完整控件。

### 10. 实施拆分（按总文档 §9）

E5.0 本审计与 ADR → E5.1 Builder 骨架与状态机 → E5.2 Instructions/Model/Interaction → E5.3 Tools/Skills/MCP/Computer → E5.4 诊断/Diff/依赖图 → E5.5 自动保存与冲突 → E5.6 测试与体验。每步可独立提交，前置步骤是下一步的依赖。

## Considered Options

### Option A：在设置页内嵌三列工作台（拒绝）

设置页位于 Shell 侧栏，宽度无法容纳三列，且与 Routine/Pages 等无关区块混杂；全页工作台更接近总文档的 "左侧导航、中间配置、右侧诊断"。

### Option B：保留 JSON 编辑器作为"高级模式"（拒绝）

违反总文档门禁"E5 完成前不得用 JSON 编辑器替代 Builder 验收"；同一 Draft 双编辑器会引入两套本地状态与冲突语义。

### Option C：新增 Builder 专用聚合 API/表（拒绝）

`agentConfig.*` 已覆盖全部读写；新增端点或表会制造第二套配置存储，且无收益。

### Option D：独立工作台 + 复用 E2/E3 API + 旧写入收口（采纳）

改动集中在 Web/Mobile UI 与设置页清理；服务端零变更，风险与回滚范围可控。

## Consequences

### Positive

- 所有 11 个配置域在契约范围内可结构化编辑，字段与 schema 一一对应（机械测试保证）。
- 双写漂移被消除：发布后行为只由 Draft → Revision 决定，旧字段不再误导用户。
- 冲突、失败、阻断都有明确状态与恢复动作，不会静默丢改动。
- 诊断、Diff、权限敏感确认让"改了什么、会有什么后果"可解释；Secret 不进入前端。

### Negative / Risks

- 设置页移除旧编辑器会改变现有 Web/Mobile 使用习惯与 e2e 截图，需要同步更新测试与截图。
- 自动保存与冲突处理是本阶段最易出错的部分（防抖竞态、飞行中编辑、卸载），需要专门的假时钟/延迟测试。
- Mobile 仅 Instructions 主路径，模型/工具等仍需 Web 编辑；这是显式降级，需在 E5 交付说明中记录。
- 旧 Bot 字段（instructions/model 等）仍在库中且 `bots.update` 仍接受写入（旧客户端），E5 只停止由本产品 UI 写入；彻底移除列属后续阶段。

## Migration Plan

1. 无数据库迁移；E5 只新增页面与测试，删除设置页旧编辑器与 JSON 编辑器。
2. 发布顺序：先上 Builder 页面与入口，再移除设置页旧编辑器（同一提交内完成，避免出现无编辑入口的窗口）。
3. 移动端同版本发布：instructions 走向 Draft；旧字段行保留但不再作为行为来源。
4. 本地验证：Builder 单测/e2e 截图、Bot 设置与 Run Detail 回归、移动端 mock RPC 测试。

## Rollback

- 代码回滚到 E4 提交即可恢复 JSON 编辑器与旧设置编辑器；无迁移、无数据变更需要回退。
- Draft/Revision 数据不受 E5 影响，回滚后 E3 的 JSON 编辑器可继续编辑同一 Draft。

## Open Review Items

- 发布确认是否需要在服务端强制记录"用户已确认权限敏感变更"（本期为客户端确认 + 服务端独立授权校验；E8 审计阶段可加事件）。
- Diff 是否改用服务端规范化输出（本期客户端确定性字段 diff；E6 如需 release note 可复用）。
- 旧 Bot 配置列（instructions/model/voice 等）的彻底退役时间点。
- Mobile 其余面板的排期（E6 之后）。

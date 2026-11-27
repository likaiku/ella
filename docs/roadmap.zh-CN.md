# Ella 功能完善与集成路线（中文）

本文梳理当前产品已经具备的能力、与主流开源同类产品的差距，以及可以安全借鉴或集成的功能。本轮只落地了「头像 presence 动效」这一项跨端改造；其余按 P0 → P2 排期，避免一次性堆功能。

## 1. 现状盘点

已具备的产品能力：

- 多机器人、群组、私聊、频道；运行状态机（queued / leased / running / waiting_input / waiting_takeover / completed / failed / cancelled）。
- 对话流、消息回复、表情回应、消息可见性、分页；桌面端（Electron 承载 Web UI）与 Expo App。
- 工具与技能：MCP servers、技能、电脑/浏览器操作、后台 helper、审批（ask / approval / takeover）。
- 自动化：routines、webhook、tickets、boards。
- 记忆：provider-neutral 的 memory provider；历史检索（history retrieval）。
- 连接与模型：共享连接设置、模型角色、计费、余额；Docker / 远程沙箱。
- 运营：`/admin` 后台、插件安装与市场、插件开发规范（`docs/plugin-development.zh-CN.md`）。

尚未具备的高频能力：知识库、对话分支、消息收藏、提示词库。

## 2. 同类项目参考（GitHub / 官方文档）

| 项目 | 可借鉴能力 | 我们应吸收的部分 |
| --- | --- | --- |
| Open WebUI | 知识库 + RAG（向量检索、全文注入、混合 BM25/向量、重排）、社区 Prompts/Skills/Tools | 知识库的数据模型与"检索失败可回退全文"的降级策略 |
| LibreChat | 从任意消息 Fork 会话/消息分支、Prompt 保存与分享、侧栏组织（置顶/归档/搜索）、独立 RAG API（pgvector） | 会话分支的语义（复制到新会话、保留历史切点）与提示词复用入口 |
| LobeChat | 插件/工具市场、知识库、助手预设、会话分组 | 以"能力面板"渐进展示，而不是把配置堆进主界面 |
| AnythingLLM | 工作区 + 文档投喂 + 引用来源展示 | 文档引用（citation）在消息内的最小呈现 |
| OpenHands | 沙箱内长任务、执行轨迹、审批 | 已有电脑/审批能力可继续对齐其轨迹展示 |
| Dify / n8n | 可视化工作流与外部编排 | 仅作为 routine / webhook 的外部触发参考，不引入其运行时 |

原则：不复制代码与素材；只对齐行为和数据契约。所有新能力必须先有 provider-neutral 接口，供应商 SDK 只放 adapter；默认离线可跑，外部服务可选。

## 3. 差距与优先级

### P0（先做，收益最大、依赖最少）

1. **消息收藏 / 书签**
   - 价值：把"值得回看"的回复从长对话里捞出来；实现成本低。
   - 设计：`MessageFavorite(userId, messageId, threadId, createdAt)` 唯一约束；oRPC `favorites.add/remove/list`；Web 与 App 在消息操作菜单与侧栏入口暴露；后台只读统计。
   - 验收：收藏幂等、删除会话后收藏项按可见性失效、两端列表一致、离线单测通过。

2. **提示词库（Prompt library）**
   - 价值：复用高频指令；与收藏共享"保存—检索—插入"模式。
   - 设计：`Prompt`（归属用户或空间、标题、正文、标签）；composer 斜杠/快捷键插入；可与 bot 预设解耦。
   - 验收：插入不覆盖已输入内容；权限按用户/空间隔离；不把提示词正文写进分析事件。

3. **知识库 v1（上传 + 引用）**
   - 价值：让 bot 基于私有文档回答，是同类产品最常被要求的能力。
   - 设计：`KnowledgeBase` / `KnowledgeDocument` / `KnowledgeChunk`（pgvector 可选）；检索走 `KnowledgeProvider` 接口；无向量服务时回退关键词/全文检索；消息内展示引用来源。
   - 验收：未配置任何外部服务时仍可用全文检索；删除文档后不再被检索；引用可跳转到原文档；成本单独计量。

### P1（依赖 P0 的模型或 UI）

4. **对话分支（Fork / 编辑重发）**
   - 从某条消息复制历史到新会话，原会话不变；支持"从这里继续"和"只复制到此处"。
   - 与现有 run / message 表兼容：新增 `forkedFromMessageId`、`forkedFromThreadId` 元数据，不复制运行记录。
   - 验收：分支会话的消息顺序、附件、引用完整；原会话统计不变；移动端可从消息菜单进入。

5. **知识库管理界面**
   - 文档上传、处理状态（排队/解析/索引失败）、重建索引、按 bot/空间授权。
   - 后台增加：知识库列表、索引任务状态、provider 配置只读视图。

6. **提示词与收藏的组织**
   - 标签、搜索、置顶；与现有列表搜索共用 `list-search` 逻辑。

### P2（长期）

7. 知识库混合检索（BM25 + 向量 + 重排）与引用评分。
8. 会话分享/导出（脱敏后），以及收藏的批量导出。
9. 审计与配额细化：知识库存储、索引调用、检索次数的按空间配额。
10. 插件市场的前端能力声明（知识库 provider、检索 provider）与后台审核字段扩展。

## 4. 后台管理需要新增的配置

- 知识库：开关、默认检索方式（全文/向量/混合）、单文档大小与总配额、索引并发上限。
- 提示词：是否允许空间共享、最大条数、是否允许附件式提示词。
- 收藏：是否开启、是否允许跨空间可见（默认仅本人）。
- 头像 presence：睡眠阈值（默认 20 分钟）、失败摇头时长（默认 0.9 秒），只读展示默认值即可，不新增环境变量。

后台只做"配置与观测"，不承担编排；编排仍在 API / worker。

## 5. 本轮已集成：头像 presence 对齐

目标是与 open bot 的行为一致，保留 Ella 外形：

- 工作中：头像抬头/呼吸，旁边三颗 felt dot 脉冲。
- 等待用户：一颗点缓慢呼吸。
- 一轮失败：一次"摇头"后回到静止。
- 长时间无活动：闭眼并升起“z”。
- 轨道环只围绕照片头像；绘制头像不再带环。

实现位置：

- 共享推导与动效参数：`packages/core/src/avatars/avatar-presence.ts`（纯函数，含睡眠阈值、点阵、摇头、z 漂浮）。
- 活动存储记录 `getLastActiveAt`：`packages/core/src/logo-avatar-activity-store.ts`，供两端判断睡眠。
- Web：`packages/ui-web/src/avatar-presence.tsx` + `styles.css`，全部动画可被 `prefers-reduced-motion` 关闭。
- App：`apps/mobile/components/bot-avatar.tsx` 的 Reanimated 版本，复用同一组 core 采样函数；`logo-avatar.tsx` 支持睡眠时闭眼。
- 测试：core 纯函数、ui-web 渲染、mobile 渲染与时钟相关用例均已更新并通过。

## 6. 排期与验收方式

1. 先做 P0-1 收藏：新增表与迁移（只加表/列，兼容旧版本），oRPC，Web + App 入口，离线测试。
2. 再做 P0-2 提示词库：复用收藏的列表与权限模式，不引入新依赖。
3. 然后 P0-3 知识库 v1：先全文检索，再接可选向量 provider；引用展示与配额同步落地。
4. P1 分支功能单独 PR，避免与知识库耦合。
5. 每个 PR 只含一个功能；更新 `docs/` 中对应说明；不修改 `CHANGELOG.md`；不提交 `messages.po` 翻译产物。

验收基线（每个功能）：`pnpm exec turbo check`、Biome、相关 vitest 通过；桌面端与 App 的关键路径可加载；离线环境无需任何托管服务即可完成核心流程。

## 7. 明确不做

- 不直接复制 Open WebUI / LibreChat / LobeChat 的代码或资源；许可证与架构均不同。
- 不为单一模型或供应商新增环境变量；连接仍走共享设置。
- 不把知识库、收藏、提示词做成"必须有云服务"的能力；缺失时安全降级。

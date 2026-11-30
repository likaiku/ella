# Ella 架构审计与升级设计（docs/architecture）

> 源码级审计基线：`c94ba29bb`（2026-11-21）。
> 本目录只包含设计与审计文档，不包含业务代码修改。

## 阅读顺序

1. [00 项目架构审计总览](./00-项目架构审计总览.md) — 先看全貌与问题清单
2. [01 现有技术架构分析](./01-现有技术架构分析.md) — 现状
3. [02 项目源码与模块依赖分析](./02-项目源码与模块依赖分析.md) — 目录与边界
4. [03 Agent Runtime 架构分析](./03-Agent-Runtime架构分析.md) — 核心执行模型
5. [13 分阶段重构实施计划](./13-分阶段重构实施计划.md) — 要做什么
6. [14 源码审计与优化改造建议](./14-Ella源码审计与优化改造建议.md) — 按 P1/P2 排序的执行依据
7. [15 优化实施计划](./15-Ella优化实施计划.md) — 任务拆分与执行状态
8. [16 优化验收报告](./16-Ella优化验收报告.md) — 改动、测试与未完成项
9. [14 最终审计汇总报告](./14-最终审计汇总报告.md) — 历史结论与下一步

按主题：

- 多 Agent / 编排：[04](./04-多Agent协作架构设计.md)
- Agent V7（E0 审计，CURRENT）：[现有实现审计](./agent-v7-existing-implementation-audit.md)
- Agent V7（E0 ADR，PROPOSED，待评审）：[Revision 与生命周期 ADR](./adr-agent-revision-and-lifecycle.md)
- Agent V7（E2.0 审计，CURRENT）：[Draft / Revision 现有实现审计](./agent-v7-e2-existing-implementation-audit.md)
- Agent V7（E2 ADR，PROPOSED，待评审）：[Agent Draft / Revision ADR](./adr-agent-draft-revision.md)
- Agent V7（E3.0 审计，CURRENT）：[Config Compiler / Dependency Resolver 现有实现审计](./agent-v7-e3-existing-implementation-audit.md)
- Agent V7（E3 ADR，PROPOSED，待评审）：[Config Compiler / Dependency Resolver ADR](./adr-agent-config-compiler-resolver.md)
- Workflow V6（E0 审计，CURRENT）：[现有运行时审计](./workflow-v6-existing-runtime-audit.md)
- Workflow V6（E0 ADR，PROPOSED，待评审）：[Orchestration ADR](./adr-workflow-orchestration.md)
- 工具 / 插件 / MCP：[05](./05-Tool-Plugin-MCP架构设计.md)
- 技能：[06](./06-Skill系统架构设计.md)
- 电脑 / 沙箱：[07](./07-Computer-Runtime架构设计.md)
- 记忆 / RAG：[08](./08-Memory-RAG架构设计.md)
- 多模态：[09](./09-多模态Agent架构设计.md)
- 前端 Agent UI：[10](./10-前端Agent交互架构设计.md)
- 安全 / 可观测：[11](./11-企业级安全与可观测性设计.md)
- 测试 / 性能：[12](./12-测试评估与性能优化方案.md)

## 状态标记

- **CURRENT**：源码已实现并可用
- **PARTIAL**：已实现但不完整
- **MISSING**：尚未实现
- **PROPOSED**：建议新增的设计
- **DEPRECATED**：建议逐步淘汰

## 统一术语

| 术语                       | 含义                                     |
| -------------------------- | ---------------------------------------- |
| Run                        | 一次持久执行单元，唯一对外状态源         |
| Attempt                    | 一次执行尝试（租约/fence）               |
| AgentEvent                 | 版本化运行时事件信封（`version: 1`）     |
| AgentRunState              | 9 状态投影（PENDING…CANCELLED）          |
| ToolManifest               | 工具的版本化元数据                       |
| ToolRegistry / ToolRuntime | 工具解析 / 统一执行管线                  |
| SkillManifest              | 可执行技能定义                           |
| Orchestrator               | 图编排抽象（可选；本轮不引入 LangGraph） |
| MemoryRetriever            | 记忆检索接口（pgvector 混合检索）        |
| MultimodalGateway          | 统一多模态资产与处理器网关               |

## 核心原则

1. **Run 是 Agent 执行唯一状态源**：任何编排或图快照都只是内部状态。Workflow V6 ADR 提议将 `WorkflowExecution` 作为独立编排状态源、Run 作为 Agent Node 子执行状态源；在该 ADR 通过前，现有原则与实现不变。
2. **接口先行、兼容迁移**：只加不删，删除用 `-- deferred`。
3. **安全默认收紧**：外部内容不是指令；工具不绕过策略；跨租户默认拒绝。
4. **复用现有强项**：Pi Runtime、SandboxProvider、Approval、Realtime、Testkit 不重写。
5. **可回滚**：每个跨阶段能力有开关与影子模式。

## 使用约定

- 每个实施 PR 引用一个 Task ID（见 13）与对应文档章节。
- 任何标注「待验证」的结论，实施前必须先验证，不得直接假设。
- 修改接口时同步更新 03–10，保持文档间一致。

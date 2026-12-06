# Phase 0 交付报告

```text
Phase: 0 代码审计与架构确认
Implemented:
  - docs/plugin-center/audit-report.md
  - docs/plugin-center/existing-capabilities.md
  - docs/plugin-center/gap-analysis.md
  - docs/plugin-center/architecture-decisions.md
  - docs/plugin-center/phase-0-report.md
Reused Existing Modules:
  - CapabilityInstall、AgentSkill、McpServer、Connection、OrganizationIntegration*
  - ToolManifest、authorizeToolCall、gateToolCall、ExternalEffect
  - integrationsRpc.capabilities / marketplace
  - AuditEvent、Space、Organization、现有 Run / Attempt
  - 未改这些模块的代码
New Files:
  - docs/plugin-center/ 下五份 Markdown
Modified Files:
  - 无产品代码
Database Changes:
  - 无
API Changes:
  - 无
Security Changes:
  - Phase 0 本身无代码变更。随后的行级安全见文末
Tests Added:
  - 无
Tests Passed:
  - 无（本阶段按规格不写实现，也未重跑现有插件测试）
Tests Failed:
  - 无
Known Issues:
  - 工作区在审计时已有约 88 个未提交路径，结论以读到的文件为准，基线提交为 34abd2f09
  - 规格 Phase 1 的新 Registry / PluginVersion / 可执行 backend 与 D1、D2 冲突，不能按原文开工
  - V12 Publisher、签名、私有市场 ADR 仍是 Proposed
Remaining Work:
  - 不实现安装状态机、Plugin UI Host、五个官方插件
  - 展示字段 `license` 与 `permissionNote` 已接入预览，不参与授权
```

Phase 1 未开始。

## 随后完成

安装、变更部件和卸载写入现有 `AuditEvent`。单元测试确认安装审计不含连接头。PostgreSQL 用例仍要 `VERIFY_DATABASE=1`，未设置时为 NOT RUN。

## 随后完成的第一刀

`CapabilityInstall` 行级安全，迁移 `20270102310000_capability_install_rls`。策略与技能相同。`row-security.postgres.test.ts` 增加跨 Space、跨用户、另一 Organization 的负向用例。PostgreSQL 集成测试需要 `VERIFY_DATABASE=1`，本次若未跑则记为 NOT RUN。

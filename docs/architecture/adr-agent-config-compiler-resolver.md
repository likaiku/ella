# ADR：Agent V7 E3 Config Compiler 与 Dependency Resolver

- 状态：**Proposed**
- 日期：2026-11-30
- 关联审计：[Agent V7 E3 现有实现审计](./agent-v7-e3-existing-implementation-audit.md)
- 关联 E2 ADR：[Agent Draft / Revision](./adr-agent-draft-revision.md)

## Context

E3 需要把一个 Bot 的行为配置转换为可执行配置，并在发布前发现缺失、越权、不可用或版本不一致的依赖。

当前仓库已有 Pi Runtime、Model Registry、MCP Connector、Tool Gate、Secret Broker、Computer Provider、RLS 和事务设施，但 E1 配置契约与 E2 Draft / Revision 尚未实现。Run 仍按 `botId` 读取最新 Bot 行为字段，不能把它当作不可变 Revision。

因此 E3 必须同时满足两个约束：

1. 不重新发明已存在的模型、MCP、Computer、安全与运行时设施。
2. 不在缺失契约和 Revision 的情况下伪造一个只适用于演示的编译链路。

## Decision

### 1. 先补 E1 纯契约，不另造 Agent 类型

在 `@ella/contracts` 定义 `AgentBehaviorConfigV1`、Compiler 输入输出、Compile Issue / Report 和 API 请求响应。Schema 使用 strict object，拒绝未知字段；所有输入先经过 Schema 验证。

稳定规范化与 SHA-256 Digest 放在 Core 的 Node 入口，不放在 API Handler 或前端。数据库 Legacy Mapper 只负责把现有 Bot 字段映射为 V1，不把旧数据直接强转为新契约。

### 2. 补齐最小 E2 持久化，不改变现有 Run 创建语义

新增 `BotDraft`、`BotRevision`、Bot 发布指针、Draft revision counter 和发布操作记录。Revision 配置列不可变；Draft 使用乐观锁；Draft、Revision 与发布指针通过同 Space 外键关联。

E3 的 API 只提供 Draft / Revision 读写、编译、Preflight、Publish 和内部 Execution Preparation。现有 Task / Run / Attempt 的完整 Revision 绑定留给后续 E4，本 ADR 不授权重写 Pi Runtime。

### 3. Compiler 是受控编排，不直接执行外部动作

链路固定为：

```text
Draft / Revision
  → E1 Validate + Normalize + Digest
  → Dependency Resolver
  → Resource Validator
  → Compile Report
  → CompiledAgentConfig
  → Publish Preflight / Execution Preparation
```

Compiler 不创建 Run、不调用 Tool、不执行 Agent、不读取 Secret Value、不修改 Revision。它只调用显式声明的只读 Resolver 端口。

### 4. 通过窄端口复用现有资源设施

- Model：调用现有 Provider Descriptor、Pi Model Catalog 和 Runtime Model Resolver；未知能力保持 `UNKNOWN`。
- Skill：读取 `AgentSkill` 的 Space 可见性、绑定和权限；没有版本证据时返回 `UNVERSIONED`。
- MCP：读取 assignment、server revision、allowlist 和状态；执行期继续由 MCP Connector / Tool Gate 二次校验。
- Computer：检查存在性、Space、状态、Provider、绑定和当前权限；不替代 Sandbox Policy。
- Voice / Memory：没有配置时默认 disabled / existing-policy；没有真实能力证据时返回警告。

Resolver 返回资源引用和非敏感元数据，不返回 Token、Secret Value、OAuth Code 或私钥。

### 5. 缓存不是授权边界

编译缓存可以保存结构化 Report 与非敏感元数据，但任何命中都要重新验证：

- 当前调用者身份与 Space。
- 当前角色、成员关系和权限。
- 资源状态、绑定、版本与工具范围。
- 当前配置 Digest 与缓存键。

缓存不得把历史结果升级为当前授权。

### 6. Preflight 与执行准备都重新验证

Preflight 返回非持久化建议。Publish 在事务中重新编译并再次校验当前权限；Preflight 成功不代表随后发布必然成功。

Execution Preparation 面向内部 Runtime Adapter，读取 Published Revision，重新执行资源与权限校验，返回 `CompiledAgentConfig`、digest 和 Run 后续阶段需要的最小上下文。它不得复用历史 Revision 中的角色或授权结论。

### 7. 沿用现有安全边界

- Tenant 数据通过 `runAsTenant`，后台系统工作通过具名 `runAsSystem`。
- 新表注册 RLS，并增加跨 Space、跨 Bot、无 context 负向测试。
- `bot:manage` 控制配置与发布；`bot:run` 控制执行。
- `requestedPermissions` 是声明，不是授权结果。
- Subagent / delegated Run 不得通过 Dependency Resolver 提升角色或工具范围。
- MCP allow-all 或不可确定范围不得静默放大为全量允许。
- Revision、Report、日志与事件不得保存 Secret 明文。

## Considered Options

### Option A：在现有 Runtime 读取 Bot 后再附加诊断

优点：改动少。缺点：仍以可变 Bot 为执行事实，无法保证发布与执行一致，也不能提供不可变 Revision 审计。拒绝。

### Option B：为 E3 新建 Agent 表、Runtime 和权限系统

优点：表面独立。缺点：违反 V7 E0 决策，形成第二套执行和授权路径，跨 Surface 行为分叉。拒绝。

### Option C：补齐最小 E1/E2，并在现有设施上加 Compiler / Resolver（采纳）

优点：契约、持久化、安全和运行时都有单一事实源。缺点：需要迁移、Repository 和更多测试，但这是 E3 正确性的必要成本。

## Consequences

### Positive

- 发布配置可验证、可审计、可复现。
- 缺失依赖在发布前暴露，而不是运行中失败。
- 继续复用 Pi、MCP、Computer、Tool Gate、Secret Broker、RLS 和 Worker。
- Compile Report 与 Runtime Adapter 之间没有秘密传递需求。

### Negative / Risks

- 需要新增 Draft / Revision 表和迁移。
- Skill 缺少可靠内容版本，部分配置只能给出警告或按严格发布策略阻塞。
- Model 能力可能依赖账号和运行时状态，必须保持 unknown 而不是猜测。
- Preflight 与 Publish 之间存在状态变化窗口，因此 Publish 必须重新校验。
- 现有 `run-policy` 测试存在基线桩问题，验证时必须区分既有失败与本次回归。

## Implementation Scope

1. E3.0：本审计与 ADR。
2. E3.1：E1 Schema、规范化、Digest、Legacy Mapper、Compiler 骨架与 Validator。
3. E3.2：Model / Builtin Tool / Skill / MCP / Computer / Memory / Voice Resolver。
4. E3.3：最小 E2 Repository、Preflight、Publish 与内部 Execution Preparation。
5. E3.4：Web Bot 诊断页；Desktop 复用 Web；Mobile 安全降级。
6. E3.5：单元、API、PostgreSQL/RLS、Runtime Adapter 回归和最终报告。

## Rollback

- 新增 Draft / Revision 表采用只增迁移；回滚代码时停止新 API 写入，不删除历史配置。
- 发布指针切换可通过数据库事务恢复，但必须记录审计。
- Compiler 与 Resolver 可独立关闭；关闭后不改变既有 Bot 行为或 Pi Runtime 执行路径。

## Open Review Items

- Skill 版本/Digest 的长期模型。
- Published Revision 对现有 Run 的完整绑定时点。
- Compile Report 的保留期限与审计格式。
- Voice / Memory Provider 的统一 Resolver 端口。

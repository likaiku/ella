# Agent V7 E3：Config Compiler / Dependency Resolver 现有实现审计

- 状态：**CURRENT（源码审计基线）**
- 日期：2026-11-30
- 审计基线：`2c1efed8f`
- 关联 E1/E2 设计：仓库外附件 `Ella-V7-Agent-Lifecycle-Agent-Builder开发实施文档.md`
- 关联 E2 审计：[Draft / Revision 现有实现审计](./agent-v7-e2-existing-implementation-audit.md)
- 关联 E2 ADR：[Agent Draft / Revision](./adr-agent-draft-revision.md)
- 关联 E3 ADR：[Config Compiler / Dependency Resolver](./adr-agent-config-compiler-resolver.md)

> 审计在隔离工作树 `feat/v7-e3-config-compiler` 中进行。主工作树的无关未提交改动未作为证据，也未修改。

## 1. 结论

| 能力 | 状态 | 结论 |
|---|---|---|
| E1 `AgentBehaviorConfigV1` | MISSING | 只有 V7 文档中的契约草案，没有 Schema、canonicalizer、Digest 或 Legacy Adapter |
| E2 `BotDraft` / `BotRevision` | MISSING | 没有 Draft、Revision、发布指针或发布事务 |
| Bot 可变配置 | CURRENT | Run 当前按 `botId` 读取最新 Bot 行为字段 |
| Model Registry | PARTIAL | 可复用 Pi catalog、Provider Descriptor、账号连接和运行时模型解析；没有单一全局模型表 |
| Skill | PARTIAL | `AgentSkill` 有 Space 可见性与绑定关系，但没有可靠版本、Digest、启用或安装状态 |
| MCP | CURRENT | 已有 Server、Bot assignment、allowlist、revision、执行期二次校验和 Secret Broker |
| Computer | CURRENT | 已有 Provider、状态、lease/fence、home version 和运行期能力装配 |
| Tool Gate / Authorization | CURRENT | 已有实时授权、Run ceiling、审批和 fail-closed 执行边界 |
| Pi Runtime Adapter | CURRENT | 统一装配入口在 `run-assembly.ts`，但尚未消费不可变 Agent Revision |
| Audit / RLS / 事务 | CURRENT | 可复用 `AuditEvent`、RLS 注册、`withTransactionRetry`、行锁和条件更新 |
| Compile Report / Preflight / Execution Preparation | MISSING | E3 核心链路尚未实现 |

**门禁结论：**

1. E3 不能只写一个接收任意 JSON 的 Compiler；必须先补 E1 契约。
2. E3 的 Revision 输入不能默认存在；需补最小 E2 不可变配置读取与持久化接口。
3. E3 只准备执行配置，不创建第二套 Runtime、Queue 或 Authorization Engine。
4. Compiler 不读取 Secret Value，不执行 Tool，不创建 Run。
5. 编译成功不是授权成功；执行准备必须重新检查当前权限与资源状态。

## 2. E1 / E2 实际状态

未发现以下符号或模块：

- `AgentBehaviorConfigV1`
- `agent-behavior-config`
- `AgentConfigValidationError`
- `canonicalizeAgentConfig`
- `agentConfigDigest`
- Legacy Bot Mapper / Compatibility Report
- `BotDraft` / `BotRevision`
- `publishedRevisionId`
- Draft 乐观锁或 Publish 事务

当前执行链：

```text
Bot（可变行为字段）
  → Task
    → Run（model override + policy / authorization / sandbox snapshots）
      → Attempt
        → Pi Runtime Adapter
```

证据：

- Bot：`packages/db/prisma/schema.prisma:1166-1247`
- Task / Run：`packages/db/prisma/schema.prisma:1447-1547`
- Run 读取 Bot：`packages/adapters/src/runs/assembly/run-assembly-records.ts:196`
- 统一装配入口：`packages/adapters/src/runs/assembly/run-assembly.ts:22-105`

E3 最小前置实现：

1. 在 `@ella/contracts` 定义 V1 Schema 与编译结果契约。
2. 在 Core 的 Node 入口实现稳定规范化与 SHA-256 Digest。
3. 在 DB 模块实现 Legacy Bot → V1 Mapper。
4. 新增最小 `BotDraft` / `BotRevision` 模型、RLS、同 Space 外键和只读 Revision Resolver。
5. 发布事务只服务 E3 Preflight / Execution Preparation，不提前改变现有 Run 创建语义。

## 3. Model Registry 审计

可复用入口：

- Provider Descriptor：`packages/adapters/src/models/model-provider-registry.ts:22-62`
- Pi 模型目录解析：`packages/adapters/src/runtime/pi/models/pi-models.ts:225-260`
- Runtime 模型解析：`packages/adapters/src/runtime/pi/pi-runtime-models.ts:41-194`
- 视觉能力解析：`packages/adapters/src/models/model-vision.ts:120-179`

结论：

- 没有独立 Ella 模型表，模型事实由 catalog、descriptor、账号连接和运行时解析共同组成。
- E3 Model Resolver 必须调用现有 Registry / Resolver，不得按模型名称猜测能力。
- 无法确定的能力返回 `UNKNOWN`，不能默认为支持。
- Provider / Model ID 是产品数据，但共享代码不得按 vendor id 分支。

## 4. Skill 审计

模型：

- `AgentSkill`：`packages/db/prisma/schema.prisma:1972-1995`
- `TaughtSkill`：`packages/db/prisma/schema.prisma:1925-1948`
- `CapabilityInstall`：`packages/db/prisma/schema.prisma:2092-2114`

Service：

- `apps/api/src/bots/agent-skills.ts:133-324`

结论：

- `AgentSkill` 有 Space / allSpaces / availableIn 与 owner 关系，但没有版本、内容 Digest、启用或安装状态。
- `CapabilityInstall.version = 1.0.0` 是安装记录版本，不是内容版本，不能伪造为 Skill Digest。
- `TaughtSkill` 是 recording / draft / saved playbook，不是可安装执行 Skill。
- E3 Skill Resolver 对无版本证据的资源返回 `UNVERSIONED` 警告；生产发布策略可将其视为阻塞。
- 安装状态与执行授权必须分开检查。

## 5. MCP / Secret / Tool Gate 审计

可复用：

- `BotMcpServer` assignment / allowlist / server revision：`packages/db/prisma/schema.prisma:2674-2691`
- 执行期 assignment、工具权限与 revision 校验：`packages/adapters/src/mcp/mcp-connector.ts:742-878`
- Secret Broker 一次性句柄、目标绑定与原子消费：`packages/adapters/src/secrets/broker/secret-broker.ts:94-249`
- Tool Gate fail-closed：`packages/adapters/src/runs/tools/run-tool-gate.ts:171-259`

结论：

- MCP Resolver 只解析非敏感元数据，不读取 Secret Value。
- `allowAllTools=true` 不得静默转换为全量允许；返回 `REQUIRES_REVIEW`，范围不可确定时返回 `BLOCKED`。
- Compile Report 不保存 Connection Secret、OAuth Token 或完整 Tool Config。
- 执行准备不能绕过 Tool Gate。

## 6. Computer 审计

可复用：

- Computer / lease / home version：`packages/db/prisma/schema.prisma:2194-2341`
- Computer scope：`packages/db/src/computers/computers.ts:62-65`
- Provider capability：`packages/adapters/src/computers/computer-provider-descriptor.ts:112-134`
- Run 能力装配：`packages/adapters/src/runs/assembly/run-assembly-capabilities.ts:240-417`

结论：

- E3 检查存在性、Space、启用状态、Provider 和当前 Agent 绑定。
- Computer 引用不代表 OS、文件或网络访问授权。
- 执行期继续使用现有 lease、Sandbox Policy 和 Tool Gate。

## 7. API / RLS / 事务审计

- Router 使用 oRPC 嵌套 handlers：`apps/api/src/router.ts:187-217`
- Bot Repository 已有 Space 隔离、事务和 `FOR UPDATE`：`packages/db/src/bots/bot-repository.ts:332-419`
- RLS 注册表：`packages/db/src/database/row-security.ts:104-210`
- PostgreSQL 负向测试设施：`packages/db/src/database/row-security.postgres.test.ts:20-104`

新增表必须：

- 绑定 `spaceId`。
- 注册 RLS。
- 使用 tenant / system policy。
- 使用 `[botId, spaceId]` 与 Revision 同域复合外键。
- 增加无 context、跨 Space、跨 Bot、伪造 Space 的真实 PostgreSQL 测试。

## 8. 编译与执行边界

E3 实现链路：

```text
Draft / Revision
  → E1 Schema + Normalize + Digest
  → Model / Builtin Tool / Skill / MCP / Computer / Memory / Voice Resolver
  → Resource Space / Status / Permission Validator
  → Compile Report
  → BLOCKED 或 CompiledAgentConfig
  → Preflight / Execution Preparation
  → 现有 Runtime Adapter
```

硬性边界：

- Compiler 不执行 Agent、不创建 Run、不调用 Tool、不读取 Secret。
- Compiler 不修改 Revision。
- Compile Report 可以包含资源 ID、类型、状态和非敏感建议，不包含资源无权名称或凭证。
- 缓存只能保存非授权元数据；任何缓存命中都必须重新校验当前权限。
- Publish 必须重新编译，不能信任此前的 Preflight 结果。
- Execution Preparation 必须重新解析依赖，不能使用历史授权。

## 9. 建议的 E3 模块归属

| 模块 | 归属 |
|---|---|
| `AgentBehaviorConfigV1` / Compile contracts | `packages/contracts/src/agents/` |
| canonicalizer / Digest | `packages/core/src/node/agents/` |
| Draft / Revision / Mapper / Repository | `packages/db/src/bots/` |
| Compiler / Resolver 纯逻辑与端口 | `packages/adapters/src/agents/` |
| API Service / Preflight / 内部执行准备 | `apps/api/src/bots/` |
| Router contracts | 现有 `bots` 嵌套 RPC |
| 诊断 UI | 现有 Web Bot 设置页，Desktop 复用 Web，Mobile 安全降级 |

## 10. 验证记录

- 静态审计：只读检查源码与设计文档，未执行 Migration。
- Contracts 基线：`1263` 项测试通过。
- 既有失败：`packages/db/src/runs/run-policy.test.ts` 3 项失败，原因是测试桩缺少 `$transaction.isolationLevel`；与 E3 无关。
- 锁文件：隔离工作树安装依赖时发现 HEAD 的 `package.json` 与 `pnpm-lock.yaml` 已存在不一致；安装产生的锁文件改动不得混入 E3 提交。

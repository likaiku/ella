# ADR：运维任务重放（V11 D4）

- **状态**：Proposed
- **日期**：2026-12-01
- **基线**：`a5ecab562`

## 当前实现（实测）

- 执行体系：`Task → Run → Attempt`，由 `background-jobs.ts` 注册的 Job Kind 驱动，Graphile Worker 承担持久化与重试。
- 恢复能力：`run.continue`、`routine.wakeup`、`routine.retry` 等既有 handler；租约用 `withLease`。
- **不存在**：面向运维的「查询可否重放 / 提交重放 / 重放历史」接口，也没有 Run 之间的重放关联字段。

## 决策

允许授权运维人员重新执行失败的 Task / Run / Attempt，但**重放不是复制旧请求再发一次**：必须按当前权限、当前配置、当前执行策略重新检查。

调用链固定为：

```
Operator Request → 权限检查 → 重放资格检查 → 原始 Task/Run → 重放策略
→ 当前授权重新判定 → 现有 Queue/Runtime → 新的 Run/Attempt
```

不新增 Job Queue，不新增执行器。

### 术语复用现状

`RETRY` / `REPLAY` / `RESUME` 只作为**用户可见的意图标签**，三者都落到现有 Runtime 能力上，不因此新增三套机制：

- `RETRY` → 现有 Job 重试。
- `REPLAY` → 基于历史输入创建新 Run。
- `RESUME` → 仅在 Runtime 已有检查点时可用；没有检查点则明确拒绝，不假装可恢复。

### 数据模型

不新增执行表。仅在 Run 上增加 additive 字段以表达来源关系与操作人：`replayOfRunId?`、`replayedByUserId?`、`replayReason?`。审计写入现有 `AuditEvent`。

### API

沿用现有 RPC 风格：`runs.replay.eligibility`（只读）、`runs.replay.submit`、`runs.replay.history`、`runs.replay.cancel`。

**不得因为 `retryable=true` 就让客户端直接执行**：资格查询只是展示，提交时服务端重新判定。

### 安全要求

- 只能操作授权范围内的 Task；跨 Space 直接拒绝。
- 重放时重新检查权限与当前策略，不复制已过期的授权快照。
- 不复制 Secret 明文。
- 外部副作用必须在幂等键保护下执行；不确定结果不自动重放。
- 高风险工具仍走现有审批流程，不因重放而豁免。
- 限制最大重放次数与并发；记录操作人、原因、目标 Run 与新 Run。
- 失败的重放不得污染原始 Run 记录。

### 测试

`rule` 无权限不能重放（负向）；`rule` 跨 Space 被拒（负向）；`rule` 权限撤销后重放被拒（负向）；`rule` 相同幂等键不重复创建执行；`rule` 高风险工具仍触发审批；`rule` 重放全程审计；`rule` 原 Run 记录不变（负向断言）。

### 阻塞关系

阻塞 V11 Task 9（运维中心的重试入口）。依赖现有 Task/Run/Attempt，不依赖 V6。

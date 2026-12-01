# Server Remote Execution - Implementation Plan

> 状态说明：方案 A 已由用户决策 D-007 确定。设计见 [adr-server-remote-execution.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-server-remote-execution.md)。Task 0 审计已随 ADR 完成；其余任务待实现。
> 未提交的 V7/V9/V10/V11 改动与无关 BEUI/UI 改动保持不动，不混入本次工作。

## Task 0: 现状审计
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - 审计 `packages/adapter-kit/src/interfaces.ts`（SandboxProvider 契约）、`packages/db/prisma/schema.prisma` 的 `Computer` 模型、`apps/desktop/src/main/ipc/{ipc-channels,ipc}.ts`（单一通道映射 + `handleIpc`）、`apps/desktop/src/main/bot-servers/*`（`DeviceTokenCipher`、30s 超时、64 KiB 输出上限）、`packages/adapters/src/computers/host/user-device-gateway.ts`（`UserDeviceOfflineError`、`PING_INTERVAL_MS`、`STALE_AFTER_MS`）。
  - 结论：方案 A 是扩展而非新建子系统；`ComputerStatusSchema.state` 无 `offline` 成员，离线应作为读时投影而非新增枚举值。
- **Acceptance Criteria Addressed**: AC-6（现状确认部分）

## Task 1: 本地执行通道 + IPC 通道映射
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 在 `ipc-channels.ts` 注册新通道（`state` / `save` / `remove` / `run` / `cancel`），逐条声明「哪个窗口可调用」与「被拒绝时的回答」；通过 `handleIpc` 统一鉴权，不直接调用 `ipcMain.handle`。
  - 桌面端在本机执行命令并回传结构化结果；服务端只转发意图。
- **Acceptance Criteria Addressed**: AC-5, AC-6
- **Test Requirements**:
  - `rule` TR-1.1: 非本窗口页面调用返回声明的拒绝回答（负向）。
  - `rule` TR-1.2: 通道映射覆盖所有新增通道，遗漏即测试失败。
  - `rule` TR-1.3: 未在映射中声明的通道无法被调用。
- **Notes**: 复用 `handleIpc`，不新增第二个 IPC 原语。

## Task 2: 命令权限（allowlist / 工作目录 / 环境清理）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 命令类别 allowlist；`remoteRoot` + realpath 越界拒绝；清理 `SSH_AUTH_SOCK` / `SSH_ASKPASS*` 等环境变量；`BatchMode=yes`，不允许交互式提示。
  - 拒绝路径必须在发起本地进程之前完成。
- **Acceptance Criteria Addressed**: AC-3
- **Test Requirements**:
  - `rule` TR-2.1: 非 allowlist 命令被拒且未启动进程（负向）。
  - `rule` TR-2.2: `../` 与符号链接逃逸 `remoteRoot` 被拒。
  - `rule` TR-2.3: 环境变量清理后子进程看不到 SSH agent 变量。
- **Notes**: 权限判定为纯函数，便于单测。

## Task 3: 超时、取消与输出限制
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 默认 30s、上限 60min；取消必须中止本地进程而不只是丢弃结果；输出上限 64 KiB，超限截断并标记。
- **Acceptance Criteria Addressed**: AC-3
- **Test Requirements**:
  - `rule` TR-3.1: 超时后进程被终止，返回明确错误码。
  - `rule` TR-3.2: 取消后不再产生新输出，且结果为 cancelled 而非 completed。
  - `rule` TR-3.3: 超量输出被截断且带 `truncated` 标记。
- **Notes**: 用注入的 runner 测试，不依赖真实网络。

## Task 4: 离线语义与 fail closed
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 心跳 25s，静止 75s 视为 Offline；socket 关闭立即 Offline；离线时工具调用返回 `REMOTE_EXECUTION_OFFLINE`，不回退到其它 Provider。
  - 离线状态作为读时投影，不修改 `ComputerStatusSchema.state` 枚举。
- **Acceptance Criteria Addressed**: AC-1
- **Test Requirements**:
  - `rule` TR-4.1: 离线时工具调用被拒绝且错误码稳定（负向）。
  - `rule` TR-4.2: 离线不回退到其它 Provider（负向断言）。
  - `rule` TR-4.3: 心跳恢复后重新可用。
- **Notes**: 不做定时轮询，状态变化走既有通知通道。

## Task 5: 执行轨迹与审计
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2, Task 3
- **Description**:
  - 记录 Run / Attempt 关联、脱敏命令摘要、退出码、耗时、截断标记；审计不含敏感输出。
  - 复用现有 Run/Attempt 与 `AuditEvent`，不新增 trace 存储。
- **Acceptance Criteria Addressed**: AC-4
- **Test Requirements**:
  - `rule` TR-5.1: 每次执行产生一条审计记录且可追溯到 Run / Attempt。
  - `rule` TR-5.2: 审计与日志中不出现私钥或敏感输出（负向）。
  - `rule` TR-5.3: 跨 Space 执行记录不可见（负向）。

## Task 6: 只读 RPC（Provider 状态与执行历史）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 4, Task 5
- **Description**:
  - `computers.remoteExecution.status` 与 `computers.remoteExecution.history`；Web 不提供远端命令执行入口。
- **Acceptance Criteria Addressed**: AC-2, AC-4
- **Test Requirements**:
  - `rule` TR-6.1: 响应不含私钥、口令或完整输出（负向）。
  - `rule` TR-6.2: 跨 Space 查询被拒（RLS 负向）。
- **Notes**: 只读，不写状态。

## Task 7: 集成测试与收尾
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1–6
- **Description**:
  - 执行链路集成测试：工具调用 → Tool Gate → Provider 契约 → IPC → 本地进程 → 受限输出 → 审计。
  - 权限边界测试：非本窗口 IPC、离线 Provider、allowlist 外命令、目录越界。
- **Acceptance Criteria Addressed**: AC-1 ~ AC-6
- **Test Requirements**:
  - `rule` TR-7.1: 上述权限边界负向用例全部通过。
  - `rule` TR-7.2: 执行链路在注入 runner 下可确定性复现。
  - `rule` TR-7.3: `pnpm checks` 全绿。

## 依赖图

```
Task 0 (已完成) → Task 1
                    ├─→ Task 2 ─┐
                    ├─→ Task 3 ─┼─→ Task 5 → Task 6
                    └─→ Task 4 ─┘
                                  Task 7（收尾，依赖 1–6）
```

方案 B（服务端 SSH Provider）不在本计划内，需单独安全评审后再立项。

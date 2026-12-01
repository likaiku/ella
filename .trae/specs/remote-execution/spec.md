# Server Remote Execution - Product Requirements Document

## Overview
- **Summary**: 按决策 D-007，第一阶段采用**方案 A**：在现有桌面/Server 面板内扩展本地执行通道，SSH 私钥加密存储在用户本机，通过现有 Computer / Tool Provider 契约接入；桌面端关闭时标记 Provider Offline，Bot 不得使用离线的本地执行 Provider；记录 Run / Attempt 执行轨迹，并实现命令权限、超时、取消、输出限制与审计。
- **Purpose**: 让 Agent 能安全地在用户自己可控的机器上执行命令，而不把客户私钥托管到服务端。
- **Target Users**: 需要本地命令执行能力的桌面端用户；需要审计与权限边界的 Space 管理员。

## Goals
- 复用现有 `SandboxProvider` / Computer Provider 契约与桌面 IPC 单一映射，不新增执行子系统。
- 私钥只存在用户本机，服务端不持有、不传输、不备份私钥明文。
- 离线即拒绝：Provider Offline 时工具调用 fail closed，不静默回退到其它 Provider。
- 命令受 allowlist、工作目录约束、环境变量清理、输出上限、超时与取消控制。
- 每次执行产生审计记录，并可追溯到 Run / Attempt。

## Non-Goals
- 第一阶段**不实现服务端 SSH Provider**（方案 B）。
- 不新增 Agent Runtime、Job Queue、Worker Host 或 Secret Broker。
- 不把私钥上传到服务端做集中托管或轮换。
- 不实现无人值守执行；方案 B 需单独安全评审。

## Background & Context

现有资产（审计结论，详见 [adr-server-remote-execution.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-server-remote-execution.md)）：

- `SandboxProvider` 契约与 `Computer` 模型已存在，`ComputerStatusSchema.state` 没有 `offline` 成员。
- 桌面端 `apps/desktop/src/main/bot-servers/` 已实现本地加密存储 SSH 私钥（`DeviceTokenCipher`，拒绝 Linux `basic_text`）与一次性 SSH 执行（host-key pinning、30s 超时、64 KiB 输出上限）。
- IPC 只有一张映射表：`apps/desktop/src/main/ipc/ipc-channels.ts` + `handleIpc`，默认拒绝非本窗口页面调用。
- 离线检测已有 `UserDeviceOfflineError`、`PING_INTERVAL_MS = 25_000`、`STALE_AFTER_MS = 3 × PING_INTERVAL_MS`。
- 工具鉴权走 `gateToolCall` → `evaluateToolPolicy` → `authorizeToolCall`；副作用走 `ExternalEffect`；跨进程长任务用 `withLease`。

因此方案 A 是**扩展**而非新建子系统。

## Functional Requirements

- **FR-1 本地执行通道**：在现有 Server 面板内新增本地执行通道，复用 `SandboxProvider.execute`；服务端只转发执行意图，命令在本机运行。
- **FR-2 私钥本地化**：SSH 私钥仅加密存储于本机（复用 `DeviceTokenCipher`）；服务端接口不接受、不返回、不日志输出私钥或口令。
- **FR-3 离线语义**：桌面端关闭或心跳超时（>75s）即视为 Offline；离线时工具调用返回稳定错误码 `REMOTE_EXECUTION_OFFLINE`，不静默降级到其它 Provider。
- **FR-4 命令权限**：按命令类别 allowlist；工作目录限制在配置的 `remoteRoot` 内并用 realpath 校验；清理 `SSH_AUTH_SOCK` / `SSH_ASKPASS*` 等环境变量；禁止交互式 tty（`BatchMode=yes`）。
- **FR-5 超时、取消与输出限制**：默认 30s、上限 60min；支持取消（中止本地进程，不只丢弃结果）；输出上限 64 KiB，超出即截断并标记。
- **FR-6 执行轨迹与审计**：记录 Run / Attempt 关联、命令摘要（脱敏）、退出码、耗时、截断标记；审计不含命令完整输出中的敏感内容。
- **FR-7 IPC 表面**：新增通道必须在 `ipc-channels.ts` 映射中声明「哪个窗口可调用」与「被拒绝时的回答」，通过 `handleIpc` 统一鉴权。
- **FR-8 API 表面**：Web 只读查询 Provider 状态与执行历史（`computers.remoteExecution.*`），不提供远端命令执行入口。

## Non-Functional Requirements
- **NFR-1 Reuse**：不新增 Runtime / Queue / Secret Broker。
- **NFR-2 Fail closed**：离线、未授权命令、目录越界、输出超限均显式失败，不猜测。
- **NFR-3 Secrets**：私钥、口令、完整命令输出中的敏感值不进日志、审计、前端。
- **NFR-4 No Polling**：状态变化经既有通知通道推送，不做定时轮询。
- **NFR-5 Compatibility**：数据模型尽量不改；确需加列时 additive 且 previous-release-safe。
- **NFR-6 Isolation**：执行绑定具体 Space 与 Bot；跨 Space 不可见。

## Constraints
- 依据用户决策记录 §4：不重复建设 Agent Runtime / Authorization / Queue / Secret Broker；不因方案确定跳过现有代码审计。
- 格式化用 Biome；`pnpm checks` 必须通过；迁移 additive。
- 不触碰无关工作树改动；每个模块独立提交。

## Open Questions
- **OQ-1**：命令 allowlist 的默认集合由产品预置还是由用户逐条配置？默认预置最小只读集合 + 用户可按类别扩展。
- **OQ-2**：方案 B（服务端 SSH Provider）的评审触发条件——出现无人值守执行需求时单独评审，不在本规格内。

## Acceptance Criteria
- **AC-1** 桌面端关闭时工具调用被拒绝并返回 `REMOTE_EXECUTION_OFFLINE`。
- **AC-2** 服务端任何接口、日志、审计中都不出现私钥明文。
- **AC-3** 非 allowlist 命令、目录越界、超时、超量输出均被阻断。
- **AC-4** 每次执行产生可追溯审计记录，且不含敏感输出。
- **AC-5** 非本窗口页面的 IPC 调用被拒绝。
- **AC-6** 不新增第二套 Runtime / Queue / Secret Broker。

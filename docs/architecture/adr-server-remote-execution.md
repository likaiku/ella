# ADR：Server Remote Execution（D-007）Phase 1 采用方案 A

- 状态：**Accepted（用户决策 D-007）**
- 日期：2026-12-01
- 决策：D-007「Server Remote Execution」，Phase 1 = 方案 A（桌面本地执行通道）
- 范围：Phase 1。方案 B（server 侧 SSH provider）不在本 ADR 范围，需单独评审
- 关联：[Workflow V6 Orchestration ADR](./adr-workflow-orchestration.md)、[07 Computer Runtime](./07-Computer-Runtime架构设计.md)

## Context

bot 需要在自己名下的服务器上执行命令：部署、看日志、跑一次性脚本。机器和凭据属于用户，不属于我们。

现有链路已覆盖大部分：

- `SandboxProvider`（`packages/adapter-kit/src/interfaces.ts:111-299`）已定义 `provision` / `execute` / `cancelRunWork` / `isRunning` / 文件读写 / `stop` / `destroy`；`Computer` 行与 `ComputerStatus` 是既有产品面。
- 桌面 provider（`packages/adapters/src/providers/computer/desktop/desktop-computer.ts`）已声明 `runsOnUserMachine: true`，本机执行落在 `desktop-sandbox.ts`。
- 桌面 IPC 只有一个频道表 `apps/desktop/src/main/ipc/ipc-channels.ts` 与一个注册器 `handleIpc`（`apps/desktop/src/main/ipc/ipc.ts:85-109`）。
- 桌面已保存带 host key pinning 的服务器连接，私钥由系统密钥存储封存：`bot-server-store.ts`（`createBotServerStore` + `DeviceTokenCipher`）与 `bot-server-ssh.ts`（`runBotServerScript`、`RUN_TIMEOUT_MS` 30 s、`MAX_OUTPUT_BYTES` 64 KiB）。
- 本机执行工具 `user_computer_shell`（`computers/host/user-computer-tools.ts`）已声明 `risk: "L4"`、`effect: "computer_control"`，并由 `userComputerGate` 先授权再执行。

缺口只有一个：没有把一台受管服务器作为执行目标，也没有把执行迹、命令权限与离线语义写成可检查的规则。

## Decision

### 1. 为什么 Phase 1 是方案 A

- 契约与 IPC 已存在。新增执行目标只是给 `SandboxProvider` 多一个实现，并使用既有频道表；不需要新 runtime、新队列或新审批通道。
- 方案 B 要求 server 侧持有并解密客户私钥。这意味着新建 secret broker、跨租户密钥托管、轮换与吊销、break-glass 权限和泄漏爆炸半径评估，属于独立的安全边界，必须单独评审后另立 ADR。Phase 1 明确**不实现 server 侧 SSH provider**。
- 方案 A 的私钥始终留在用户自己的机器上，server 只发送 argv、cwd 与超时，只接收有上限的输出。代价是 bot 只能在这台桌面 app 在线时使用该目标，由第 6 节明确定义。

### 2. 架构与调用路径

```text
agent tool call（remote_execution 工具，与 user_computer_shell 同族）
  → Tool Gate（packages/adapters/src/runs/tools/run-tool-gate.ts）
  → Computer / Tool Provider 契约（SandboxProvider.execute → AsyncIterable<ProcessEvent>）
  → 桌面本地执行通道（user-device WebSocket → app 主进程 remote-execution.ts）
  → IPC 通道（desktop.remoteExecution.*，经 handleIpc 与频道表）
  → 本机 ssh / 本地进程
```

复用的既有原语：

- `handleIpc` + `ipcChannels`：唯一注册路径，拒绝语义集中在一处。
- `ToolManifest` 的 `risk` / `effect`（`packages/adapter-kit/src/tool-manifest.ts:91-117`）：新工具声明 `L4` + `computer_control`，不新增风险字段。
- `ExternalEffect`（`packages/db/prisma/schema.prisma:1831`）：一次执行的授权与结果记录。
- `withLease`（`@ella/db`）：跨进程的长执行持锁与 fence，不新增 lease 列。

不引入：新的执行 runtime、Graphile 队列、worker host、secret broker、第二套 Tool Approval、轮询器。执行在已有进程里直接开始，不排队等槽位。

### 3. 数据模型增量

Phase 1 不新增表，也不新增列。

- `computers.state` 继续表示电脑自身生命周期（`stopped` / `booting` / `running` / `suspended` / `error`），**不新增 `offline` 枚举值**：旧版本页面按该枚举渲染，扩枚举即破坏兼容。
- provider 离线是读时投影，不是列：既有 `UserDeviceConnection.heartbeatAt` 与 `UserDevice.lastSeenAt`（`schema.prisma:242-272`）已经记录最后活跃时间，`connected()` 返回 null 即离线。
- 执行迹复用既有记录，不建 trace store：`Run` + `Attempt`（`schema.prisma:1670-1682`，含 `fence` / `status` / `startedAt` / `finishedAt`）记一次运行，每次执行写一条 `ExternalEffect`（`kind` = 工具名，`status` = `approved` / `executing` / `completed` / `failed` / `uncertain`，`request` / `result` 只存裁剪后的 argv、cwd、退出码与有界输出摘要），并写一条 `audit_events`。
- 私钥不进 Postgres：只以 `DeviceTokenCipher` 封存在 app 的 userData（`bot-server-store.ts`），解密只发生在主进程；`available()` 为 false（Linux 无 keyring）时拒绝落盘，而不是降级到固定密钥。
- 若后续需要离线状态在心跳行被清理后仍可见，再以 additive migration 增加可空列 `computers.lastSeenAt DateTime?`；Phase 1 不加。

### 4. API 与 IPC 表面

新增频道（都进 `ipcChannels`，并在同一窗口的 preload 里具名）：

| 频道 | 可调用窗口 | 被拒绝时的回答 |
| --- | --- | --- |
| `desktop.remoteExecution.state` | `app` | `{ enabled: false, targets: [] }` |
| `desktop.remoteExecution.save` | `app` | `{ ok: false }` |
| `desktop.remoteExecution.remove` | `app` | `undefined` |
| `desktop.remoteExecution.run` | `app` | `REJECTS` |
| `desktop.remoteExecution.cancel` | `app` | `undefined` |

- `run` 没有"什么都没做"的答案，所以用 `REJECTS`：被拒绝的调用方拿到 rejection，与 handler 失败同形，页面的桥接方法本来就把失败当作未执行。
- `handleIpc` 在 handler 运行之前用 `sentFrom` 拒绝除该窗口自己的主框架页面之外的一切调用方（子框架、别的窗口、别的 origin），并做限频上报；窗口正在被另一个 server 替换时，app 页面同样被拒，得到上表的 `refused` 值。
- 同一份 handler 也服务 server 发起的执行（经 user-device WebSocket 到达主进程），两条入口调用同一个 `runRemoteExecution()`，因此权限、超时与审计只有一个执行点。
- Web UI 使用的 RPC（只读，全部走既有认证与 `handleRpcError`）：
  - `computers.remoteExecution.status`（`botId` → `{ online, lastSeenAt, targetConfigured, toolNames }`）
  - `computers.remoteExecution.executions`（`botId` → 最近执行迹，来自 `ExternalEffect` 与 `Attempt`）
- 目标与私钥的写入只走 IPC，永远不经过 server RPC；server 只读状态与迹。

### 5. 命令权限

- 命令以 `argv` 表达，不接受 shell 字符串（`desktop-sandbox.ts` 的 `directCommandArgv` 已拒绝含 NUL、`.bat` / `.cmd` 与空 argv 的输入）。
- 允许的命令类，按类登记在 `remote-execution-policy.ts`：只读（`ls`、`cat`、`tail`、`journalctl`、`systemctl status`、`docker ps`）、部署（`git fetch|pull|status|log`、`rsync`、`scp`、`systemctl restart`）、脚本（仅限 `remoteRoot` 内的 `*.sh`）。不在表内即为拒绝，不做启发式放行。
- 拒绝：`sudo` / `su`、再到第三台主机的 `ssh` / `scp`、包管理器、`curl | sh`、交互式入口（`-t`、`bash -i`、`vim`、`less`、`passwd`）。
- 工作目录约束：`cwd` 必须在目标的 `remoteRoot` 内，规范化后做前缀匹配并对 `realpath` 复核，拒绝 `..`、绝对路径逃逸与符号链接逃逸（沿用 `desktop-sandbox-paths.ts` 的判定方式）。
- 环境清洗：以 `hostCommandEnvironment`（`computers/sandbox/sandbox-command-environment.ts`）的白名单打底，再 `unsetEnv: ["SSH_AUTH_SOCK", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE"]`，避免用户 ssh-agent 里的另一把 key 被目标接受；ssh 参数固定 `BatchMode=yes`、`StrictHostKeyChecking=yes` 与只含已批准 fingerprint 的 `UserKnownHostsFile`。
- 拒绝交互提示：不分配 tty、关闭 stdin、`BatchMode=yes`；任何等待输入的进程按超时终止，不留下悬挂会话。
- 输出上限：单次执行输出截断在 `MAX_OUTPUT_BYTES`（64 KiB，既有常量）并标记 `truncated`；单帧上限沿用 `HOST_COMPUTER_MAX_BYTES`（12 MiB）。
- 超时：默认 30 s（既有 `RUN_TIMEOUT_MS`），请求值经 `boundedSandboxCommandTimeoutMs` 约束，上限 `MAX_SANDBOX_COMMAND_TIMEOUT_MS`（60 min）；超时 kill 整棵进程树，以 exit 124 结束（`streamLocalCommand` 既有语义）。
- 取消：`SandboxProvider.cancelRunWork(computer, computerId, runId)` → `desktop.remoteExecution.cancel` → `cancelOwnedProcesses(home, runId)`，只取消该 run 拥有的进程。
- 审计：每次执行都写 `ExternalEffect` 与 `audit_events`（`action`、`target`、`outcome`、`runId`）；输出先 `redactSecrets` 再落库与回显。

### 6. 离线语义

- 检测：本地执行通道是桌面 app 与 API 之间既有的 user-device WebSocket（`computers/host/user-device-gateway.ts`）。心跳 `PING_INTERVAL_MS` 为 25 s，`STALE_AFTER_MS` 为 `3 × 25 s`；`UserDeviceConnection.heartbeatAt` 超过该窗口即判离线，`UserDevice.lastSeenAt` 是最后活跃时间。
- app 关闭时 socket 断开，`connected()` 立即返回 null，不等心跳过期；崩溃或断网最多容忍 75 s 的陈旧心跳，之后同样判离线。
- fail closed：对本目标的工具调用抛 `RemoteExecutionOfflineError extends ClientError`（kind `CONFLICT`，code `REMOTE_EXECUTION_OFFLINE`），由 `handleRpcError` 翻译一次。不静默回退到其它 provider、不切换到团队电脑、不排队等 app 上线、不重试到别的目标。
- 面板显示既有 `Offline` 文案（`apps/web/src/components/computers/ComputerDeviceSettings.tsx`）；重连或前台时按 `notifications.subscribe` 的信号重读状态，不加重试轮询。

### 7. 测试计划

权限边界测试：

- `apps/desktop/src/main/ipc/ipc-channels.test.ts`（扩展）：新频道在频道表、preload、handler 三处一致。
- `apps/desktop/src/main/ipc/ipc.test.ts`（扩展）：别的窗口、子框架、别的 origin、已销毁的 frame 调用 `desktop.remoteExecution.*` 时被拒，并收到上表的 `refused` 值；`run` 得到 rejection。
- `apps/desktop/src/main/this-computer/remote-execution-permissions.test.ts`：命令不在白名单、`cwd` 逃出 `remoteRoot`、交互式命令、密钥无法解封，四种情况都拒绝且不产生进程。
- `packages/adapters/src/runs/tools/run-tools-remote-execution.test.ts`：离线 provider 的调用以稳定 code 失败，且不调用任何其它 provider。

执行链集成测试：

- `apps/desktop/src/main/this-computer/remote-execution-channel.test.ts`：工具调用 → 通道 → 注入的假 runner → 有界输出截断 → 审计记录写入。
- `packages/adapters/src/computers/host/remote-execution-offline.test.ts`：心跳过期与 socket 断开两种离线路径。
- `packages/adapters/src/computers/remote-execution.postgres.test.ts`：`ExternalEffect`、`audit_events` 与 `Run` / `Attempt` 迹的写入与查询。

全部测试离线、确定性：runner 与 ssh 由测试注入，不连真实服务器；需要数据库的用例按既有 `*.postgres.test.ts` 命名。

### 8. 延后：方案 B（server 侧 SSH provider）

方案 B **必须等单独评审通过后才能实现**，在此之前不得新增 server 侧 SSH provider、SSH 相关环境变量或持有私钥的列。评审至少要回答：

- 私钥托管：用 `KeyProvider` / `SecretStore` 还是独立 KMS？谁能解密，最小权限与 break-glass 怎么划分？
- 轮换与吊销：用户换 key、机器重装、成员离开 Space 时，server 侧副本如何失效，残留多久？
- 爆炸半径：一把 key 能到达哪些机器、哪些 Space，误用与泄漏如何限制与告警？
- 出网与隔离：server 主动连客户内网会引入 SSRF 与网络策略问题，需要独立的出网设计。
- 合规与信任：客户是否接受私钥离开自己的网络；审计需要保留到什么粒度。
- 失败语义：连接中断时副作用不确定（`uncertain`），谁来确认、是否允许重放。

## Consequences

### Positive

- 私钥不离开用户机器，Phase 1 不扩大密钥托管面。
- 复用 Computer 契约、Tool Gate、`ExternalEffect`、`audit_events` 与 IPC 单表，权限与审计只有一个执行点。
- 执行目标对产品是一个 provider 能力，不泄漏具体接入方式。

### Negative

- 只有桌面 app 在线时可用；bot 无法在无人值守时使用该目标（方案 B 的动机）。
- 需要维护命令白名单与 cwd 约束，并随部署习惯演进。
- `argv` 白名单限制了"随手写一行 shell"的灵活性，这是刻意的取舍。

### Risks and Mitigations

| 风险 | 缓解 |
| --- | --- |
| 页面或子框架伪造执行请求 | `handleIpc` 的 `sentFrom` 在 handler 前拒绝，负向测试覆盖 |
| 命令逃出 `remoteRoot` 或走符号链接 | 规范化 + `realpath` 复核，逃逸即拒绝并记审计 |
| 借用用户 ssh-agent 的其它 key | `unsetEnv` 清 `SSH_AUTH_SOCK`，固定 host key 与 `BatchMode=yes` |
| 离线时悄悄换 provider | 离线即 `REMOTE_EXECUTION_OFFLINE` fail closed，不做 fallback |
| 输出或日志泄漏凭据 | 64 KiB 截断 + `redactSecrets` 后才落库与回显 |
| 执行卡死占住进程 | 默认 30 s、上限 60 min 超时，超时 kill 进程树 |

## Review Gate

- [ ] 批准 Phase 1 只实现桌面本地执行通道，不实现 server 侧 SSH provider。
- [ ] 批准不新增表、不新增列，离线状态为读时投影。
- [ ] 批准五个 `desktop.remoteExecution.*` 频道与上表的 `refused` 答案。
- [ ] 批准命令白名单、cwd 约束、环境清洗与 64 KiB 输出上限。
- [ ] 方案 B 评审未通过前不进入实现。

## References

- `packages/adapter-kit/src/interfaces.ts:111-299`
- `packages/adapter-kit/src/types.ts:168-182`
- `packages/adapter-kit/src/tool-manifest.ts:91-117`
- `packages/adapters/src/providers/computer/desktop/desktop-computer.ts:5-24`
- `packages/adapters/src/providers/computer/desktop/desktop-sandbox.ts:286-322,905-1006`
- `packages/adapters/src/computers/host/user-device-gateway.ts:33-48,488-531`
- `packages/adapters/src/computers/host/host-computer-protocol.ts:5-13,105-111`
- `packages/adapters/src/computers/sandbox/sandbox-command-environment.ts:85-96`
- `packages/adapters/src/runs/tools/run-tools-user-computer.ts:40-90`
- `apps/desktop/src/main/ipc/ipc-channels.ts:84-133`
- `apps/desktop/src/main/ipc/ipc.ts:32-52,85-109`
- `apps/desktop/src/main/bot-servers/bot-server-store.ts:49-151`
- `apps/desktop/src/main/bot-servers/bot-server-ssh.ts:58-70`
- `packages/db/prisma/schema.prisma:242-272,1670-1682,1831-1868`
- `packages/core/src/node/sandbox-command.ts:1-27`
- `packages/core/src/primitives/client-error.ts:19-33`

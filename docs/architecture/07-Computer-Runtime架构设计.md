# 07 · Computer Runtime 架构设计

> 目标：在保留现有 16 个 sandbox provider 与成熟生命周期的基础上，统一 Computer Provider 契约、隔离策略、快照/恢复与可观测性。
> 证据：`packages/adapter-kit/src/interfaces.ts:108-281`、`packages/adapters/src/computers/*`、`packages/adapters/src/providers/computer/*`、`packages/db/prisma/schema.prisma:1951-2006`。

---

## 1. 审计结论

| 能力 | 状态 | 结论 |
| --- | --- | --- |
| Computer Manager / 生命周期 | **CURRENT** | 供给、唤醒、空闲休眠、恢复、复用、磁盘检查齐全 |
| Sandbox Provider 抽象 | **CURRENT** | `SandboxProvider` + `ComputerProviderDefinition` + 能力声明 |
| Provider 覆盖 | **CURRENT** | 16 种：none/docker/wuying/e2b/novita/daytona/createos/boat/boxd/instabox/railway/kubernetes/incus/local-vm/desktop/fake |
| 浏览器运行时 | **CURRENT** | 电脑内浏览器 + CDP + 购买/登录检查 |
| 桌面（远程） | **CURRENT** | 屏幕、鼠标键盘、observe/act |
| 桌面（用户本机） | **PARTIAL** | `this-computer`、desktop provider；跨平台能力不均 |
| 代码/终端 | **CURRENT** | `execute` 流、PTY、文件读写 |
| 屏幕流 | **CURRENT** | `connectScreen` + 控制租约 + 接管 |
| 快照/恢复 | **CURRENT** | `snapshot`、workspace export/import、Home 版本 |
| 多租户隔离 | **PARTIAL** | Space 边界 + 每电脑租约；网络/资源隔离依赖 provider |
| 网络隔离 | **PARTIAL** | 依赖 provider 的网络策略；无统一 per-tenant egress 策略 |
| 资源限制 | **PARTIAL** | 尺寸、运行时长、磁盘；无统一 CPU/内存/IO 配额 |
| 统一可观测 | **PARTIAL** | 有日志/状态；缺统一 span/指标 |

---

## 2. 总体架构与模块职责

```mermaid
flowchart TB
  subgraph API
    ROUTES["computer routes<br/>computer-provider routes"]
  end

  subgraph Manager["Computer Manager"]
    LIFE["computer-lifecycle.ts<br/>provision/start/stop"]
    IDLE["computer-idle.ts<br/>sleep/checkpoint"]
    WAKE["computer-wake.ts"]
    REC["computer-recovery.ts"]
    REUSE["computer-reuse.ts"]
    WS["computer-workspace.ts"]
    DISK["computer-disk.ts"]
  end

  subgraph Runtime["Runtime Surfaces"]
    SCREEN["screens/*<br/>connectScreen/observe/act"]
    BROWSER["screens/computer-browser.ts"]
    TERM["terminal gateway"]
    FILES["files tools"]
    CODE["shell/code tools"]
  end

  subgraph Providers["SandboxProvider (16)"]
    NONE["none"]
    DOCKER["docker"]
    E2B["e2b"]
    DAY["daytona"]
    NOV["novita"]
    WUY["wuying"]
    CREATE["createos"]
    BOAT["boat"]
    BOXD["boxd"]
    INSTA["instabox"]
    RAIL["railway"]
    K8S["kubernetes"]
    INCUS["incus"]
    VM["local-vm"]
    DESK["desktop"]
    FAKE["fake"]
  end

  subgraph Storage
    DB[("Computer / ComputerExecutionLease / AgentHome")]
    OBJ[("AgentHome 对象存储")]
  end

  ROUTES --> LIFE
  LIFE --> IDLE
  LIFE --> WAKE
  LIFE --> REC
  LIFE --> REUSE
  LIFE --> WS
  LIFE --> DISK
  LIFE --> Providers
  SCREEN --> Providers
  BROWSER --> Providers
  TERM --> Providers
  FILES --> Providers
  CODE --> Providers
  LIFE --> DB
  WS --> OBJ
```

### 2.1 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| Computer Manager | 供给、复用、唤醒、空闲、恢复、销毁 | 模型推理 |
| SandboxProvider | 隔离环境内的执行/文件/屏幕/快照 | 审批与计费 |
| Screen/Browser | 观察、输入、页面操作、购买检查 | 业务决策 |
| Terminal/Code | PTY 与命令执行 | 文件权限策略 |
| Policy/Usage | 配额、网络、资源、计量 | provider 内部实现 |
| Artifact/Home | 工作区与对象存储 | Run 状态 |

---

## 3. SandboxProvider 契约（CURRENT）

`packages/adapter-kit/src/interfaces.ts:108-281` 的接口是本次设计的基石，**不重写**，只补能力声明。

| 方法组 | 方法 | 作用 |
| --- | --- | --- |
| 描述 | `describe()` | `AdapterDescriptor<SandboxCapabilities>` |
| 供给 | `provision()`、`provisionKind?()`、`prepare()` | 创建/恢复电脑，返回 `ComputerRef` |
| 探测 | `isRunning?`、`isStopped?`、`hasMountedHome?`、`keepsHome?` | 只读探测，不启动 |
| 执行 | `execute()`、`cancelRunWork?`、`inspectBackgroundWork?` | 命令流、取消、后台任务检查 |
| 屏幕 | `connectScreen()`、`setScreenControl?`、`sendInput()` | 串流、控制权、鼠标键盘 |
| 观察/动作 | `observe()`、`act()` | 截图/DOM + 点击/输入 |
| 浏览器 | `pageBrowser?()` | 同一屏幕上的实时浏览器 |
| 终端 | `connectTerminal?()` | PTY WebSocket |
| 文件 | `listFiles`、`readFile`、`readStoppedFile?`、`writeFile` | 文件系统 |
| 工作区 | `exportWorkspace`、`importWorkspace`、`workspaceDirectories?` | 备份/恢复 |
| 快照 | `snapshot()` | provider 级快照 |
| 生命周期 | `stop()`、`destroy()`、`deleteMachine?`、`keepAlive?` | 停机/销毁/清理 |
| 计费 | `billsWhileRunning?` | 运行时长上限判断 |

**能力声明** `SandboxKindCapabilities`（`adapter-kit/src/types.ts:293-315`）包括：terminal、inPlaceUpdate、nativeShell、runsOnUserMachine、screen、serverHomeMount、storedHomeIsBackup、readStoppedFiles、maxFileBytes、sizedUsage 等。共享代码只能通过 `sandboxKindCapabilities(kind)` 读取，不得判断 provider id。

---

## 4. Computer Manager

### 4.1 职责

| 模块 | 职责 | 证据 |
| --- | --- | --- |
| `computer-lifecycle.ts` | 供给、启动、停止、状态迁移、执行租约 | `:225-245`、`:485-504` |
| `computer-idle.ts` | 空闲/计费/时长判断、挂起、checkpoint | `:47-60`、`:435-487`、`:535-627` |
| `computer-wake.ts` | 唤醒并等待就绪 | — |
| `computer-recovery.ts` | 损坏/丢失恢复 | — |
| `computer-reuse.ts` | 复用现有电脑，避免重复创建 | — |
| `computer-workspace.ts` | 服务器 Home 挂载/导入 | `:78-105` |
| `computer-disk.ts` | 磁盘测量与告警 | `:18-44` |

### 4.2 状态机（CURRENT，字符串状态）

```mermaid
stateDiagram-v2
  [*] --> stopped
  stopped --> starting: provision
  starting --> running: prepared
  starting --> quarantined: 启动失败/损坏
  running --> suspending: 空闲/超时/请求
  suspending --> stopped: checkpoint 完成
  suspending --> quarantined: 磁盘过大/损坏
  running --> stopped: stop(discardUnsaved)
  running --> running: keepAlive
  stopped --> starting: resume
  quarantined --> stopped: 人工修复
  stopped --> [*]: destroy
```

- `state` 为 `String`（`schema.prisma:1976`），常见值：`stopped/starting/running/suspending/quarantined`。
- `controlHolder`/`controlLeaseId`/`controlFence` 保证屏幕控制独占（`:1977-1983`）。
- `scope/scopeKey/homeKey` 保证「团队共享一台电脑」与「每 Bot 一个 Home」的唯一性（`:1957-1960`）。

### 4.3 空闲与计费

- `billsWhileRunning`：按分钟计费的 provider 受 `maxRunningMs` 限制。
- `sleepComputerIfIdle`：检查空闲、接管宽限、allowance；满足则 `suspending` → checkpoint → `stopped`。
- checkpoint 失败/磁盘过大：跳过保存，置 `stopped` 或 `quarantined`，避免继续运行损坏环境。

---

## 5. Browser Runtime

```mermaid
flowchart LR
  AG["Agent tool: page_browser"] --> RT["run-tools-computer.ts<br/>pageBrowserTool"]
  RT --> CB["ComputerBrowserProvider<br/>screens/computer-browser.ts"]
  CB -->|"live CDP"| SANDBOX["Sandbox pageBrowser()"]
  CB -->|"fallback"| ACT["computer_act + observe"]
  CB --> PUR["purchase_check / login_check"]
  PUR --> APP["Approval (payment/login)"]
```

- `ComputerBrowserProvider` 声明 `page/refs/keyless` 能力（`screens/computer-browser.ts:59-98`）。
- `navigate/snapshot` 优先走 live CDP；失败回退到 `computer_act`（`:100-176`）。
- 购买检查：页面不可读、对话框、购买项解析、强制审批（`:244-304`）；支付计数在 `run-tools-computer.ts:228-294`。
- Profile：`BrowserProfile` 持久化登录态；跨 Run 复用；用户可清除。

**缺口**

- 无统一「站点权限矩阵」（按域名声明读/写/提交）。
- 无网络请求拦截/响应改写（企业审计常见需求）。
- 无浏览器级录制/回放（仅屏幕录制）。

---

## 6. Desktop Runtime

| 形态 | 说明 | 状态 |
| --- | --- | --- |
| 远程桌面（provider 内 GUI） | `desktop` provider + 屏幕/输入 | CURRENT |
| 本地 VM（macOS Apple Container） | `local-vm` | CURRENT（平台受限） |
| 用户本机 | `this-computer`、desktop IPC、原生确认 | PARTIAL |
| Windows 远程桌面 | 无专门 provider | MISSING |

**目标**：把「桌面」抽象为 `ComputerSurface`：

```ts
export interface ComputerSurface {
  kind: "browser" | "desktop" | "terminal" | "files" | "code";
  available(computer: ComputerRef): Promise<boolean>;
  observe(computer: ComputerRef): Promise<SurfaceObservation>;
  act(computer: ComputerRef, action: SurfaceAction): Promise<SurfaceResult>;
}
```

现有 `SandboxProvider` 的 `observe/act/connectScreen/connectTerminal/pageBrowser` 已是其底层实现，无需重写。

---

## 7. Code Runtime

- 通过 `execute()` 运行命令；流式 `ProcessEvent`（stdout/stderr/exit）。
- 代码工具：`run-tools-computer.ts`、`run-tools-files.ts`、`run-tools-user-computer.ts`。
- 工作区：`AGENTS.md` 约定仓库根为工作目录；每 Bot 一个 Home。
- 超时/取消：`cancelRunWork` 仅取消本 Run 的命令；后台进程用 `inspectBackgroundWork`。
- 依赖安装：在电脑内执行；受网络策略与磁盘限制。

**缺口**

- 无统一「代码执行沙箱镜像」版本管理（依赖 provider 镜像）。
- 无代码级资源配额（CPU/内存/时间）统一声明，依赖 provider。
- 无「可复现环境锁」（lockfile/镜像 digest 记录）。

---

## 8. Terminal Runtime

- `connectTerminal?()` 返回 WebSocket URL + headers，绑定当前控制租约；控制释放即关闭。
- 终端是**用户交互**通道，不是 Agent 工具；Agent 用 `execute`。
- 安全：只允许控制持有者；URL 短期有效；跨 Space 拒绝。

---

## 9. 文件系统访问

| 操作 | 工具/接口 | 限制 |
| --- | --- | --- |
| 列目录 | `listFiles` | 路径必须在 Home 内 |
| 读 | `readFile`（`maxBytes`） | 大文件截断/拒绝 |
| 写 | `writeFile` | 审批按 effect |
| 停止态读 | `readStoppedFile?` | 仅支持 `readStoppedFiles` 能力的 provider |
| 导入/导出 | `exportWorkspace`/`importWorkspace` | 大小上限、流式 |
| 目录创建 | `workspaceDirectories?` | 无标准 Unix 工具时 |

---

## 10. 鼠标键盘与 observe/act

- `observe()` 返回 `ComputerObservation`（截图、分辨率、可选 DOM/可访问性树）。
- `act()` 接受 `ComputerActionRequest`（点击、输入、滚动、按键、拖拽）。
- `sendInput()` 用于实时用户输入（屏幕接管）。
- 所有动作带 `ControlLeaseRef`，fence 防止旧租约操作。
- 视觉坐标与 DPI：由 provider 归一化；工具层使用相对坐标。

---

## 11. 截图、屏幕流与核心业务流程（时序图）

```mermaid
sequenceDiagram
  participant U as 用户
  participant API as API
  participant M as Computer Manager
  participant P as Provider
  participant S as Supervisor/WebRTC

  U->>API: 请求查看电脑
  API->>M: acquireControl(computerId, user)
  M->>P: connectScreen()
  P-->>M: ScreenSession(url, token)
  M->>API: 签发短期流票据
  API-->>U: 流地址 + 控制租约
  U->>S: WebSocket/WebRTC 串流
  U->>API: 接管输入
  API->>P: setScreenControl(interactive=true)
  U->>P: sendInput(...)
```

- `screenGeneration` 防止旧画面串台（`schema.prisma:1952`）。
- 接管：`waiting_takeover` → 用户接管 → 释放后 Run 继续。
- 屏幕流不进入事件流，只发「帧可用/接管状态」事件（`computer.frame` / `computer.takeover`）。

---

## 12. Provider 矩阵

| Provider | 类型 | 屏幕 | 终端 | 浏览器 | 快照 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| none | 无隔离本机 | 视宿主 | ✓ | 视宿主 | 文件 | 仅开发/单用户 |
| docker | 本地容器 | ✓ | ✓ | ✓ | ✓ | 自托管默认 |
| e2b | 云沙箱 | ✓ | ✓ | ✓ | ✓ | 需 API key |
| daytona | 云开发环境 | ✓ | ✓ | ✓ | ✓ | 需 API key |
| novita | 云沙箱 | ✓ | ✓ | ✓ | ✓ | |
| wuying | 阿里无影 | ✓ | ✓ | ✓ | ✓ | 国内 |
| createos | 云桌面 | ✓ | ✓ | ✓ | ✓ | |
| boat | 云沙箱 | ✓ | ✓ | ✓ | ✓ | |
| boxd | 云沙箱 | ✓ | ✓ | ✓ | ✓ | |
| instabox | 云沙箱 | ✓ | ✓ | ✓ | ✓ | |
| railway | PaaS | ✓ | ✓ | ✓ | ✓ | |
| kubernetes | 集群 | ✓ | ✓ | ✓ | ✓ | 企业 |
| incus | 本地 LXD/Incus | ✓ | ✓ | ✓ | ✓ | |
| local-vm | Apple Container | ✓ | ✓ | ✓ | ✓ | macOS |
| desktop | 远程桌面 | ✓ | ✓ | ✓ | ✓ | |
| fake | 测试 | 模拟 | 模拟 | 模拟 | 模拟 | conformance |

> 具体能力以 `ComputerProviderDefinition.capabilities` 为准；表中「✓」表示该 provider 声明支持，实际以代码为准。**待验证**：各云 provider 的快照语义与恢复时长。

---

## 13. 实例生命周期

1. **请求**：API/Run 请求电脑 → 校验 Space/Bot 权限与配额。
2. **复用**：`computer-reuse` 查找同 `homeKey` 的现有电脑。
3. **供给**：`provision()` 返回 `ComputerRef`；`prepare()` 做幂等设置。
4. **挂载/恢复**：`hasMountedHome` → `importWorkspace` 或对象存储恢复。
5. **运行**：`ComputerExecutionLease` 串行化操作；心跳 `keepAlive`。
6. **空闲**：`sleepComputerIfIdle` → `suspending` → checkpoint → `stopped`。
7. **销毁**：`destroy()` + 删除 Home 对象与密钥。
8. **回收**：`deleteMachine` 清理无引用机器（`UnreferencedMachineRecords`）。

---

## 14. 快照与恢复

| 层 | 机制 | 触发 |
| --- | --- | --- |
| Provider 快照 | `snapshot()` → `SnapshotRef` | 手动/定时/升级前 |
| 工作区 | `exportWorkspace`/`importWorkspace` | 休眠、迁移 |
| Home 版本 | `ComputerHomeVersion` + 对象存储 | 每次保存 |
| 应用内 | `Computer.checkpoint` 时间 | 空闲/停止 |
| 恢复 | `restorePending` 标记不完整恢复 | 启动时 |

**不变量**

- 恢复必须幂等；`homeRevision` 防止旧副本覆盖新副本。
- 删除电脑必须删除对象与密钥，使残留不可读。
- 快照与 Run checkpoint 无关：前者是电脑磁盘，后者是 Agent 推理状态。

---

## 15. 多租户隔离

| 维度 | 现有 | 建议 |
| --- | --- | --- |
| 数据 | 所有表带 `spaceId`；`homeKey` 唯一 | 保持 |
| 电脑 | 每 Space/Scope 一个 `Computer`；执行租约 | 增加「每租户最大电脑数/总时长」 |
| 凭据 | 连接与 BotSecret 按 Space | 统一到 SecretScope（见 02） |
| 屏幕 | 控制租约 + `controlFence` | 增加审计事件 |
| 文件 | Home 路径限制 | 增加跨租户路径检查测试 |
| 对象 | 每 Home 独立密钥 | 保持 |

---

## 16. 网络隔离

- **现状**：由 provider 网络策略决定；`egress` 拒绝逻辑在 `core/primitives/egress`（用户自定义规则）。
- **缺口**：无统一 per-tenant DNS/域名 allowlist；无出站代理注入。
- **建议**：
  - 为每个 Space 生成 egress 策略（域名/端口/协议）。
  - 通过 provider 的 network policy 或 sidecar 代理执行。
  - 浏览器与代码共用同一策略；支付/登录域名单独审批。
  - 记录被拒绝的连接（审计事件）。

---

## 17. 资源限制

| 资源 | 现状 | 建议 |
| --- | --- | --- |
| 尺寸 | `Computer.size` / `runningSize` | 保持；增加 CPU/内存明细 |
| 运行时长 | `runningSince` + `maxRunningMs` | 保持 |
| 磁盘 | `diskUsedBytes`/`diskFreeBytes` | 增加配额与告警 |
| 文件大小 | `maxFileBytes` 能力 | 统一工具层校验 |
| 并发 | `ComputerExecutionLease` | 增加每租户并发上限 |
| 网络 | provider | 统一 egress 配额 |

---

## 18. 目标统一接口（PROPOSED）

现有 `SandboxProvider` 已足够；新增**能力查询与策略**，不新增 provider 分支：

```ts
// packages/core/src/computers/computer-policy.ts
export interface ComputerPolicy {
  spaceId: string;
  maxComputers: number;
  maxConcurrentRuns: number;
  maxRunningMs: number;
  allowedKinds: string[];
  egress: { mode: "allowlist" | "open"; domains: string[] };
  recording: { screen: boolean; retentionDays: number };
}

export interface ComputerRuntime {
  ensure(input: EnsureComputerInput): Promise<ComputerRef>;
  execute(ref: ComputerRef, cmd: CommandRequest, signal: AbortSignal): AsyncIterable<ProcessEvent>;
  observe(ref: ComputerRef): Promise<ComputerObservation>;
  act(ref: ComputerRef, action: ComputerActionRequest): Promise<ComputerActionResult>;
  screen(ref: ComputerRef, request: ScreenRequest): Promise<ScreenSession>;
  snapshot(ref: ComputerRef): Promise<SnapshotRef>;
  sleep(ref: ComputerRef, reason: string): Promise<void>;
  destroy(ref: ComputerRef): Promise<void>;
}
```

**约束**

- 共享代码不得 `if (kind === "e2b")`；只能读 `sandboxKindCapabilities(kind)`。
- 新 provider 必须通过离线 conformance 测试（`packages/testkit`）。
- provider 目录只放该 provider 的实现，禁止跨 provider 导入。

### 18.1 数据模型（PROPOSED，纯新增）

```prisma
model ComputerPolicy {
  id               String   @id @default(cuid())
  spaceId          String   @unique
  maxComputers     Int      @default(3)
  maxConcurrentRuns Int     @default(2)
  maxRunningMs     Int      @default(3600000)
  allowedKinds     String[]
  egressMode       String   @default("allowlist") // allowlist/open
  egressDomains    String[]
  screenRecording  Boolean  @default(false)
  retentionDays    Int      @default(7)
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt
  @@map("computer_policies")
}

model ComputerUsage {
  id          String   @id @default(cuid())
  spaceId     String
  computerId  String
  kind        String
  startedAt   DateTime
  endedAt     DateTime?
  runningMs   Int      @default(0)
  diskBytes   BigInt   @default(0)
  createdAt   DateTime @default(now())
  @@index([spaceId, startedAt])
  @@index([computerId, startedAt])
  @@map("computer_usage")
}
```

- 现有 `Computer` / `AgentHome` / `ComputerExecutionLease` 字段不变。
- 策略缺失时使用部署默认值；不阻塞供给。

### 18.2 API 设计（PROPOSED）

```ts
computer: {
  ensure: oc.input(z.object({ spaceId: z.string(), botId: z.string().optional() }))
    .output(z.object({ computerId: z.string(), state: z.string() })),
  screen: oc.input(z.object({ spaceId: z.string(), computerId: z.string() }))
    .output(z.object({ url: z.string(), token: z.string(), expiresAt: z.string() })),
  takeover: oc.input(z.object({ spaceId: z.string(), computerId: z.string(), enabled: z.boolean() }))
    .output(z.object({ ok: z.boolean() })),
  release: oc.input(z.object({ spaceId: z.string(), computerId: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  snapshot: oc.input(z.object({ spaceId: z.string(), computerId: z.string() }))
    .output(z.object({ snapshotId: z.string() })),
  destroy: oc.input(z.object({ spaceId: z.string(), computerId: z.string() }))
    .output(z.object({ ok: z.boolean() })),
}
```

- 权限：Space 成员可查看；控制/接管需租约；销毁需管理员。
- 错误：`ComputerNotFound`、`ComputerQuotaExceeded`、`ComputerBusy`、`ComputerUnavailable`、`ScreenUnavailable`。
- 票据：短期、绑定控制 fence；过期即拒绝。

---

## 19. 错误处理

| 错误 | 处理 |
| --- | --- |
| `SandboxSizeUnavailableError` | 回退标准尺寸并提示 |
| 供给失败 | 重试一次（transient），再失败 `quarantined` |
| 启动超时 | 停止并重建 |
| checkpoint 失败 | 不覆盖旧版本；标记 `restorePending` |
| 磁盘过大 | 跳过保存，`quarantined` |
| 屏幕断开 | 重连；超过阈值结束会话 |
| 执行被取消 | 清理本 Run 进程，保留电脑 |

---

## 20. 权限设计

- 使用电脑需要 Space 成员 + Bot 授权；首次使用强制询问（`docs/approvals.md`）。
- 屏幕查看/接管：仅控制持有者；管理员可强制释放（审计）。
- 文件写入、支付、登录：按 effect 审批。
- 用户本机：必须原生确认，且每次会话可撤销。
- 跨 Space 电脑：禁止。

---

## 21. 测试方案

| 类型 | 用例 |
| --- | --- |
| Conformance | 每个 provider 对同一组操作（供给/执行/文件/屏幕/快照）行为一致 |
| 生命周期 | 启动→空闲→挂起→恢复→销毁；损坏恢复 |
| 隔离 | 跨 Space 不可读；Home 路径逃逸拒绝 |
| 屏幕 | 控制租约互斥；旧 fence 输入被拒 |
| 快照 | 保存/恢复幂等；`homeRevision` 防回退 |
| 资源 | 磁盘满、超大文件、超时、并发上限 |
| 网络 | egress allowlist 拒绝与审计 |
| 浏览器 | 登录/购买审批；CDP 失败回退 |

---

## 22. 部署与迁移

- 不新增基础设施；沿用 provider 配置。
- 新增策略表（可选）：`computer_policies`、`computer_usage`。
- 迁移只加列/表；不改变现有 `Computer` 字段语义。
- 回滚：关闭新策略，使用默认值。

---

## 23. 结论

**DEPRECATED（建议逐步淘汰）**：生产多租户禁用 `none` provider；共享代码中的 provider id 分支、未引用的机器记录、以及无策略约束的无限运行时长应淘汰。

- 现有 Computer Runtime 是 Ella 的强项，**不应重写**。
- 需要补的是：统一策略（网络/资源/配额）、统一可观测、桌面/浏览器能力矩阵、以及 provider 能力的显式声明。
- 所有新增都通过 `sandboxKindCapabilities` 与 `ComputerRuntime` 接口完成，避免 provider 分支扩散。

# 05 · Tool / Plugin / MCP 架构设计

> 目标：把当前「多来源工具各自装配」升级为**统一工具生态**：一份 Manifest、一个注册中心、一条执行管线、一套权限与审计。
> 原则：内置工具、连接器、MCP、OpenAPI、技能都不绕过门禁；供应商 SDK 只出现在 `providers/`。
> 关联：Runtime 事件见 03；Agent 编排见 04；Skill 见 06；安全见 11。

---

## 1. 现状审计

### 1.1 CURRENT

| 能力 | 实现 | 证据 |
| --- | --- | --- |
| 内置工具 | `*.tool-definition.ts` + 执行处理器 | `packages/adapters/src/tools/*.tool-definition.ts` |
| 按 Run 选择工具 | 依据触发器、权限、场景过滤 | `runs/tools/run-tool-selection.ts:112-220` |
| 延迟工具目录 | `find_tool` / `use_tool` | `tools/builtin-tool-bridge.ts:16-20,89-139` |
| 工具门禁 | 只读/写入/外站/支付/未授权 | `runs/tools/run-tool-gate.ts:123-222` |
| 工具执行分发 | 按 family handler | `runs/tools/run-tools.ts:98` |
| 连接器工具 | 统一 `ConnectorTool`（name/description/inputSchema/readOnly/batch/label/route/appResourceUri） | `packages/adapter-kit/src/types.ts:327-343` |
| MCP | stdio / streamable-http / SSE、OAuth、发现、elicitation、限额、健康探测 | `packages/adapters/src/mcp/mcp-connector.ts:113-193` |
| 插件 | 解析 `plugin.json`/`mcp.json`/`SKILL.md`，GitHub 安装 | `packages/core/src/integrations/plugin-catalog.ts`、`apps/api/src/deployment-plugins.ts` |
| 类型约束 | 工具名/描述/schema 放 `*.tool-definition.ts` | `AGENTS.md`、`docs/prompts.md` |

### 1.2 PARTIAL / MISSING

- **PARTIAL**：工具元数据分散在代码、连接记录、MCP 会话中；没有统一 `ToolManifest`。
- **MISSING**：工具版本、健康状态、熔断、统一超时/重试策略、调用审计表。
- **PARTIAL**：插件只有「安装内容」，没有安装/启用/升级/回滚/卸载的生命周期。
- **MISSING**：OpenAPI 批量导入为工具（有连接器基础，但无通用导入器）。
- **MISSING**：Ella 作为 MCP Server 暴露能力（当前只是 MCP Client）。

---

## 2. 概念关系（先统一语言）

```mermaid
flowchart LR
  AG["Agent<br/>(Bot + Run)"] -->|"选择/调用"| TR["ToolRuntime"]
  TR --> REG["ToolRegistry"]
  REG --> B["内置工具"]
  REG --> C["连接器工具"]
  REG --> M["MCP 工具"]
  REG --> O["OpenAPI 工具"]
  REG --> S["Skill 工具"]
  P["Plugin"] -->|"打包"| SK["Skills"]
  P -->|"打包"| MC["MCP Server 配置"]
  P -->|"打包"| CN["Connectors"]
  SK -->|"可调用"| REG
  MC -->|"发现工具"| REG
```

| 概念 | 定义 | 不是什么 |
| --- | --- | --- |
| **Tool** | 单一、可调用、有 schema 的能力 | 不是流程，不是提示词 |
| **MCP** | 工具/资源的**协议与来源** | 不是 Agent，不是权限系统 |
| **Plugin** | 可分发的**打包单元**（Skills + MCP 配置 + Connectors + 资源） | 不是运行时，不执行任意代码 |
| **Skill** | 可复用的**过程**（多步骤、判断、验收） | 不是单个工具，不只是 Prompt |
| **Agent** | 身份 + 模型 + 工具/技能/权限的持久配置 | 不是工具集合本身 |

---

## 3. 目标总体架构与模块职责

```mermaid
flowchart TB
  subgraph Sources["工具来源"]
    B["Builtin"]
    C["Connector"]
    M["MCP Server"]
    O["OpenAPI"]
    S["Skill"]
  end

  subgraph Registry["Tool Registry"]
    MAN["ToolManifest"]
    CAT["ToolCatalogEntry<br/>(版本/状态)"]
    HEALTH["ToolHealth<br/>(熔断)"]
    GRANT["ToolGrant<br/>(Space/Bot 授权)"]
  end

  subgraph Runtime["ToolRuntime"]
    RES["resolve"]
    POL["Policy (PDP)"]
    APP["Approval"]
    EXE["execute"]
    EFF["ExternalEffect"]
    AUD["Audit / Span"]
  end

  subgraph Consumers
    A["Agent Runtime"]
    ORC["Orchestrator Node"]
    SK["Skill Engine"]
  end

  Sources --> MAN --> CAT
  CAT --> RES
  Consumers --> RES
  RES --> GRANT --> POL --> APP --> EXE --> EFF --> AUD
  EXE -.-> HEALTH
```

### 3.1 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| 来源适配器 | 把 Builtin/Connector/MCP/OpenAPI/Skill 转为 `ToolManifest` | 执行与审批 |
| ToolRegistry | 解析、缓存、版本、可见性 | 业务副作用 |
| Policy (PDP) | 基于 effect/角色/目标给出决策 | 执行工具 |
| Approval | 人工决策与过期 | 直接执行 |
| ToolRuntime | 统一执行、超时、重试、熔断、审计 | 计划与路由 |
| ExternalEffect | 幂等记录已批准副作用 | 业务展示 |

---

## 4. Tool Manifest

### 4.1 定义（PROPOSED）

```ts
// packages/core/src/tools/tool-manifest.ts
export type ToolSource = "builtin" | "connector" | "mcp" | "openapi" | "skill";
export type ToolEffect =
  | "read" | "write" | "destructive" | "external_send" | "payment" | "computer";

export interface ToolManifest {
  schemaVersion: 1;
  name: string;                 // 稳定且全局唯一，例如 "web.search"
  title: string;                // 面向用户的短名称
  description: string;          // 模型可读
  version: string;              // semver
  source: ToolSource;
  sourceId: string;             // 内置 id / connectionId / mcpServerId / plugin id
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  effect: ToolEffect;
  approval: "never" | "mode" | "always";
  idempotent: boolean;
  timeoutMs?: number;           // 默认按 effect
  maxRetries?: number;
  scopes?: string[];            // 连接器/MCP 授权范围
  tags?: string[];
  deprecated?: boolean;
  replacedBy?: string;
}
```

```ts
// packages/core/src/tools/tool-schema.ts
export interface JsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
  [key: string]: unknown;
}
```

### 4.2 规则

- `name` 使用点分命名空间：`web.search`、`files.read`、`mcp.<server>.<tool>`、`connector.<provider>.<tool>`、`skill.<name>`。
- `effect` 必须显式声明；未声明视为 `write`（最严格）。
- `approval="always"` 覆盖用户偏好；`mode` 交给审批模式；`never` 仅限纯只读且无外发。
- `idempotent=false` 的工具禁止自动重试，除非有 `effectKey`。
- `deprecated=true` 的工具仍可解析，但模型提示中隐藏，返回迁移建议。

### 4.3 Tool Schema 规范

- **子集**：JSON Schema Draft 2020-12 的 `object/properties/required/additionalProperties/enum/oneOf/anyOf/items/format/description`；禁止递归引用与远程 `$ref`。
- **大小**：单个 schema 序列化后 ≤ 16KB；工具总数超过 40 时进入延迟目录（`find_tool`/`use_tool`）。
- **命名**：属性用 `snake_case`；必填字段必须有 `description`；枚举必须有 `enum` 与说明。
- **校验**：入口用 Zod/JSON Schema 双重校验；模型输出不合法时返回可修复错误，不执行。
- **输出**：`outputSchema` 可选；有则用于结构化校验与 UI 渲染，无则按文本处理。
- **版本**：schema 破坏性变更必须升 `version`；旧版本保留 ≥ 90 天。
- **安全**：schema 中不得包含默认凭据；敏感字段标记 `writeOnly`，日志与 UI 脱敏。

```ts
export interface ToolSchema {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  strict?: boolean;   // true 时拒绝未声明字段
}
```

---

## 5. Tool Registry

### 5.1 接口

```ts
// packages/core/src/tools/tool-registry.ts
export interface ToolScope {
  spaceId: string;
  botId?: string;
  runId?: string;
  userId: string;
  surface: "chat" | "orchestration" | "skill" | "api";
}

export interface ResolvedTool {
  manifest: ToolManifest;
  invoke(args: unknown, ctx: ToolInvocationContext): Promise<ToolResult>;
  health(): Promise<ToolHealth>;
}

export interface ToolRegistry {
  list(scope: ToolScope): Promise<ToolManifest[]>;
  resolve(name: string, scope: ToolScope): Promise<ResolvedTool | undefined>;
  markHealth(name: string, health: ToolHealth): Promise<void>;
}
```

### 5.2 来源适配

| 来源 | 适配方式 | 版本 |
| --- | --- | --- |
| Builtin | 从 `*.tool-definition.ts` 生成 manifest | 代码版本 |
| Connector | `ConnectorTool` → manifest（`readOnly` → effect） | 连接器版本 |
| MCP | `tools/list` → manifest；`tools/call` → invoke | server 提供的版本 |
| OpenAPI | operation → manifest；HTTP 调用 → invoke | 文档版本（hash） |
| Skill | `SkillManifest` → `skill.<name>` 工具 | Skill 版本 |

### 5.3 缓存与失效

- 进程内缓存 manifest 列表；连接/MCP 变更发 `ToolCatalogChanged` 信号（复用 realtime topic），各实例失效。
- 不轮询；MCP server 的 `listChanged` 通知触发失效。
- 工具健康状态跨实例共享（DB），本地再有短 TTL 缓存。

---

## 6. Tool Runtime

### 6.1 核心业务流程时序图

```mermaid
sequenceDiagram
  participant A as Agent/Node
  participant R as ToolRuntime
  participant G as Registry
  participant P as Policy
  participant H as Human
  participant X as Executor
  participant D as DB

  A->>R: invoke(name, args, scope)
  R->>G: resolve(name, scope)
  G-->>R: ResolvedTool
  R->>P: decide(scope, manifest, args)
  P-->>R: allow / deny / require_approval
  alt require_approval
    R->>H: approval card
    H-->>R: approve/deny
  end
  R->>D: ExternalEffect(intent, effectKey)
  R->>X: execute(args)
  X-->>R: result / error
  R->>D: ExternalEffect(result) + ToolInvocation
  R-->>A: ToolResult
```

### 6.2 结果契约

```ts
// packages/core/src/tools/tool-result.ts
export type ToolResult =
  | { status: "ok"; content: ToolContent[]; artifacts?: ArtifactRef[]; usage?: UsageSummary }
  | { status: "denied"; reason: string; policyId?: string }
  | { status: "needs_approval"; approvalId: string }
  | { status: "error"; error: ToolError; retryable: boolean };

export interface ToolError {
  class: "transient" | "rate_limit" | "auth" | "invalid_request"
       | "tool_contract" | "permission" | "sandbox" | "cancelled";
  message: string;
  details?: unknown;
}
```

### 6.3 超时、重试、熔断

| 机制 | 规则 |
| --- | --- |
| 超时 | `manifest.timeoutMs`，缺省按 effect：read 30s、write 120s、computer 600s |
| 重试 | 仅 `idempotent=true` 或带 `effectKey`；`transient/rate_limit` 最多 2 次；尊重 `Retry-After` |
| 退避 | 指数 + 抖动；使用 `@ella/core` 的 `retry`/`pollUntil` |
| 熔断 | 连续失败 N 次（默认 5）→ `open` 60s → `half_open` 探测；状态存 `ToolHealth` |
| 并发 | 每工具/每连接可设并发上限；同一电脑操作由 `ComputerExecutionLease` 串行 |
| 取消 | 传递 `AbortSignal`；不可中断的工具至少标记 `cancelled` |

---

## 7. Plugin 生命周期

### 7.1 插件包格式（CURRENT 基础，PROPOSED 扩展）

```text
my-plugin/
  plugin.json        # 元数据、版本、作者、许可证、依赖、能力声明
  mcp.json           # 可选：MCP server 配置（命令/URL/环境变量 schema）
  SKILL.md           # 可选：技能
  skills/*.md        # 可选：技能集合
  connectors/*.json  # 可选：连接器声明
  README.md
```

```jsonc
// plugin.json (PROPOSED)
{
  "schemaVersion": 1,
  "id": "acme.research",
  "name": "Acme Research",
  "version": "1.2.0",
  "description": "Research connectors and skills",
  "license": "MIT",
  "capabilities": {
    "skills": ["deep-research"],
    "mcpServers": ["acme-search"],
    "connectors": ["acme-api"]
  },
  "requires": { "ella": ">=1.4.0" },
  "permissions": { "network": ["api.acme.com"], "files": "none" }
}
```

### 7.2 生命周期

```mermaid
stateDiagram-v2
  [*] --> Discovered: 读取源
  Discovered --> Verified: 校验（sha256/签名/许可）
  Verified --> Installed: 写入安装记录
  Installed --> Enabled: 用户启用
  Enabled --> Disabled: 用户停用
  Disabled --> Enabled
  Enabled --> Upgrading: 新版本
  Upgrading --> Enabled: 迁移完成
  Upgrading --> Disabled: 失败回滚
  Disabled --> Removed: 卸载
  Removed --> [*]
```

| 阶段 | 动作 | 产物 |
| --- | --- | --- |
| Discovered | 读取 GitHub/URL/本地 | `plugin.json` |
| Verified | hash、来源信任、许可证、权限声明 | `PluginVerification` |
| Installed | 写 `PluginInstall` + 解析能力 | 安装记录 |
| Enabled | 注册 Skills/MCP/Connectors | 工具可见 |
| Upgrading | 版本比较、迁移、保留旧版本 | 回滚点 |
| Removed | 删除注册、保留审计 | 审计记录 |

**安全边界**

- **不执行插件代码**；只解析声明并调用标准 MCP/Connector/Skill。
- 插件声明的网络域名进入 egress allowlist 审核；文件访问默认 `none`。
- 安装需要 Space 管理员；企业可配置只允许签名插件。

### 7.3 数据模型（PROPOSED）

```prisma
model PluginInstall {
  id          String   @id @default(cuid())
  spaceId     String
  pluginId    String
  version     String
  source      String   // github/url/local
  sourceRef   String
  manifest    Json
  status      String   @default("installed") // installed/enabled/disabled/upgrading/removed
  installedBy String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([spaceId, pluginId])
  @@index([spaceId, status])
  @@map("plugin_installs")
}

model PluginVersion {
  id         String   @id @default(cuid())
  pluginId   String
  version    String
  manifest   Json
  checksum   String
  createdAt  DateTime @default(now())
  @@unique([pluginId, version])
  @@map("plugin_versions")
}
```

---

## 8. MCP

### 8.1 Client（CURRENT，保持并标准化）

- 传输：stdio、streamable HTTP、SSE；OAuth 2.1 + PKCE；token 刷新。
- 生命周期：按 Run 会话、空闲回收、失败退避、连接健康探测（`mcp-connector.ts:113-193`）。
- 能力：`tools/list`、`tools/call`、`resources`、`prompts`、`elicitation`。
- 结果：大小限制、截断策略、错误映射。

### 8.2 标准化映射

| MCP | Ella |
| --- | --- |
| server | `McpServer` / `BotMcpServer` |
| tool | `ToolManifest{source:"mcp", sourceId: serverId}` |
| `tools/call` | `ToolRuntime.invoke` |
| `notifications/tools/list_changed` | `ToolCatalogChanged` |
| elicitation | `ask_user`（HITL） |
| resource | `Artifact`（只读引用） |

### 8.3 MCP Server（PROPOSED）

把 Ella 的能力以 MCP Server 暴露给外部 Agent：

- 工具：`ella.search_memory`、`ella.run_agent`、`ella.list_artifacts`。
- 鉴权：Space token + scope。
- 限制：只读优先；写操作需审批；速率限制。
- 传输：streamable HTTP；不暴露 stdio。

---

## 9. OpenAPI 工具接入（PROPOSED）

1. 用户提供 OpenAPI 3.x 文档 URL/文件。
2. 解析 `operationId`、`summary`、`parameters`、`requestBody`、`responses`。
3. 生成 manifest：`name = openapi.<host>.<operationId>`；`effect` 由 HTTP 方法推断（GET=read，POST/PUT/PATCH=write，DELETE=destructive）。
4. 认证绑定到 `Connection`（API key/OAuth/Basic）。
5. 允许用户逐条启用；默认只启用 GET。
6. 输入校验：路径/查询/体 schema；输出截断。

**风险**：文档质量差、命名冲突、破坏性操作误启用 → 必须人工确认 + effect 审核。

---

## 10. 权限控制

| 层 | 规则 |
| --- | --- |
| Space | 工具必须属于该 Space 的连接/插件/MCP |
| Bot | `ToolGrant` 决定 Bot 可见工具；默认最小集 |
| Run | 触发器/场景进一步收窄（后台、无监督） |
| 用户 | 审批与凭据归属；不能使用他人 OAuth |
| 工具 | `effect` + `scopes`；外发/支付/破坏性强制审批 |
| 编排 | 节点只能使用 `AgentProfile.tools.allow` |

```ts
// packages/core/src/tools/tool-policy.ts
export interface ToolGrant {
  spaceId: string;
  botId?: string;
  toolName: string;
  allowed: boolean;
  effectOverrides?: Partial<Record<ToolEffect, "allow" | "approve" | "deny">>;
  expiresAt?: string;
}
```

---

## 11. 版本管理

- **来源版本**：内置=代码版本；连接器/MCP/OpenAPI 记录其版本或文档 hash；插件=`PluginVersion`。
- **兼容策略**：manifest `schemaVersion`；工具 `version` 语义化；破坏性变更发新 `name` 或 `deprecated` + `replacedBy`。
- **灰度**：`ToolGrant` 可按 Space 固定版本；A/B 通过 experiments（`packages/contracts/src/experiments.ts`）。
- **回滚**：保留上一个 manifest 与执行适配器；插件回滚到 `PluginVersion`。

---

## 12. 执行日志与审计

```prisma
model ToolInvocation {
  id          String   @id @default(cuid())
  spaceId     String
  runId       String
  attemptId   String?
  toolName    String
  toolVersion String
  source      String
  argsHash    String
  argsRedacted Json?   // 敏感字段脱敏
  status      String   // ok/denied/error/timeout
  errorClass  String?
  latencyMs   Int
  costMicros  BigInt?
  effectId    String?
  createdAt   DateTime @default(now())
  @@index([spaceId, createdAt])
  @@index([runId, createdAt])
  @@index([toolName, status, createdAt])
  @@map("tool_invocations")
}
```

- 每次调用写 `ToolInvocation` + OTel span `ella.tool.invoke`（属性：tool、source、effect、status、latency、space）。
- 参数只存 hash + 脱敏副本；原始参数按保留策略短期存储（可选）。
- 审计事件 `AuditEvent` 记录「谁批准了什么工具对什么目标做了什么」。

---

## 13. API 设计（PROPOSED）

```ts
tools: {
  list: oc.input(z.object({ spaceId: z.string(), botId: z.string().optional() }))
    .output(z.array(ToolManifestSchema)),
  setGrant: oc.input(z.object({
    spaceId: z.string(), botId: z.string().optional(),
    toolName: z.string(), allowed: z.boolean(),
  })).output(z.object({ ok: z.boolean() })),
  health: oc.input(z.object({ spaceId: z.string() }))
    .output(z.array(ToolHealthSchema)),
}

plugins: {
  install: oc.input(z.object({ spaceId: z.string(), source: z.string() }))
    .output(z.object({ pluginId: z.string(), version: z.string() })),
  enable: oc.input(z.object({ spaceId: z.string(), pluginId: z.string(), enabled: z.boolean() }))
    .output(z.object({ ok: z.boolean() })),
  upgrade: oc.input(z.object({ spaceId: z.string(), pluginId: z.string(), version: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  remove: oc.input(z.object({ spaceId: z.string(), pluginId: z.string() }))
    .output(z.object({ ok: z.boolean() })),
}
```

**错误**

- `ToolNotFound`、`ToolDenied`、`ToolTimeout`、`ToolCircuitOpen`、`ToolSchemaInvalid`、`PluginVerificationFailed`、`PluginVersionConflict`。
- 全部继承 `ClientError`，由 `rpc-errors.ts` 统一翻译。

---

## 14. 测试方案

| 类型 | 用例 |
| --- | --- |
| 契约 | 每个工具 manifest 通过 schema 校验；name 唯一；effect 必填 |
| 一致性 | 同一 manifest 在 builtin/connector/MCP 三种来源的行为一致（conformance） |
| 门禁 | read 无需审批、write 按模式、payment/external 强制；拒绝即不执行 |
| 幂等 | 同一 `effectKey` 重放只执行一次 |
| 超时/重试 | 429 带 Retry-After；5xx 退避；4xx 不重试 |
| 熔断 | 连续失败打开、半开恢复 |
| 插件 | 安装→启用→升级→回滚→卸载；签名失败拒绝 |
| MCP | 断线重连、list_changed、elicitation、结果过大 |
| OpenAPI | 生成 manifest、只读默认、认证绑定 |
| 安全 | 跨 Space 不可见；OAuth 凭据隔离；SSRF/egress |

---

## 15. 部署与迁移

- 新增表：`tool_catalog_entries`（可选，缓存用）、`tool_grants`、`tool_invocations`、`tool_health`、`plugin_installs`、`plugin_versions`。
- 迁移全部为新增，可空/默认值；不删除现有连接器表。
- 开关：`TOOL_REGISTRY_ENABLED`；先影子模式（只读比较旧选择与新 registry 结果），再接管。
- 回滚：关闭开关，继续使用现有 `run-tool-selection`。
- 部署复杂度：无新增服务；熔断状态在 DB（多实例一致）。

---

## 16. 结论

**DEPRECATED（建议逐步淘汰）**：无 Manifest 的工具定义、Run 层直接调用 provider、以及任何「插件执行任意代码」的做法；统一由 Registry/Runtime 与声明式插件取代。

1. 先统一 **Manifest + Registry**，再统一执行管线；不要一次性替换所有工具。
2. MCP/Connector/内置工具都成为「来源适配器」，执行、审批、审计只有一份。
3. 插件是**声明式分发**，不是代码执行；这既满足扩展性，也守住安全边界。
4. 与 03/04 的接口保持一致：`ToolRuntime.invoke()` 是唯一入口，`ToolResult` 是唯一返回契约。

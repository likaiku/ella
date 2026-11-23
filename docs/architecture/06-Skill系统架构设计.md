# 06 · Skill 系统架构设计

> 目标：把 Skill 从「提示词/步骤文本」升级为**可执行、可版本化、可授权、可组合、可分发**的 Skill Engine，同时保持安全边界：不执行任意代码。
> 关联：工具契约见 05；编排见 04；Run 状态/检查点见 03。

---

## 1. 现状审计

### 1.1 CURRENT

| 能力 | 实现 | 证据 |
| --- | --- | --- |
| Skill 存储 | `AgentSkill`（space/bot 作用域、名称、描述、内容、用法） | `packages/db/prisma/schema.prisma`（AgentSkill） |
| 技能提示 | `core/src/skills/agent-skill.ts` 生成 `<agent_skills>` 提示 | `packages/core/src/skills/agent-skill.ts` |
| `/` 调用 | 输入 `/` 选择技能，注入内容 | `packages/core/src/skills/skill-mention.ts` |
| 教学录制 | `taught_skill` + `teach_recording`，从一次执行提炼步骤 | `core/src/skills/teach-playbook.ts`、`teach-recording.ts` |
| 技能工具 | `skill_read/create/update/delete` | `packages/adapters/src/tools/skill-tools.ts:22-27` |
| 分发基础 | Plugin 可包含 `SKILL.md`、`skills/*.md` | `docs/build-a-plugin.md` |

### 1.2 PARTIAL / MISSING

- **PARTIAL**：Skill 内容主要是自然语言步骤；执行依赖模型「照着做」，没有确定性。
- **MISSING**：Skill Manifest、输入/输出 schema、步骤类型、执行器、运行记录、版本、权限、组合、发布。
- **MISSING**：Skill 运行的可恢复性（当前只是普通消息/Run）。
- **MISSING**：Skill 的验收与回归测试。

---

## 2. 设计定位

| 问题 | 结论 |
| --- | --- |
| Skill 是 Prompt 模板吗？ | **不是**。Prompt 只是 Skill 的一个步骤类型；Skill 是可执行的**过程定义**。 |
| Skill 是工具吗？ | 不是。工具是单步能力；Skill 是多步过程，可被注册为 `skill.<name>` 工具供 Agent 调用。 |
| Skill 是工作流吗？ | Skill 是**单 Agent 可复用的过程**；Workflow/编排是**多 Agent 的图**。Skill 可作为编排节点，也可以调用子 Skill。 |
| 谁执行 Skill？ | Skill Engine 把步骤翻译为 `ToolRuntime.invoke()` / 子 Run / 结构化模型调用；执行仍落在 Run 上。 |

---

## 3. 总体架构与模块职责

```mermaid
flowchart TB
  subgraph Authoring["创作"]
    UI["技能编辑器 / 教学录制 / 导入"]
    MAN["SkillManifest"]
  end

  subgraph Registry["Skill Registry"]
    DEF["SkillDefinition"]
    VER["SkillVersion（不可变）"]
    GRANT["SkillGrant"]
  end

  subgraph Engine["Skill Engine"]
    LOAD["加载/校验"]
    PLAN["编译为 StepPlan"]
    EXEC["Step Executor"]
    CKPT["Checkpoint（复用 Run）"]
    CHECK["Checks / 验收"]
  end

  subgraph Runtime["执行能力"]
    TR["ToolRuntime"]
    AR["AgentRuntime"]
    HITL["Approval / Input"]
    ART["Artifact"]
  end

  UI --> MAN --> DEF --> VER
  VER --> LOAD --> PLAN --> EXEC
  EXEC --> TR
  EXEC --> AR
  EXEC --> HITL
  EXEC --> ART
  EXEC --> CKPT
  EXEC --> CHECK
  GRANT --> EXEC
```

### 3.1 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| Authoring | 手写/教学录制/导入生成 Manifest | 执行 |
| SkillRegistry | 校验、作用域、版本、发布 | 工具实现 |
| SkillEngine | 编译 StepPlan、调度步骤、检查点 | 模型/工具内部 |
| StepRunner | 调用 ToolRuntime / AgentRuntime / HITL | 权限决策 |
| Checks | 验收与回归 | 修改产物 |
| Artifact | 输出产物与引用 | 业务逻辑 |

---

## 4. Skill 定义规范与 Manifest

### 4.1 定义（PROPOSED）

```ts
// packages/core/src/skills/skill-manifest.ts
export interface SkillManifest {
  schemaVersion: 1;
  name: string;                 // 稳定 id，例如 "customer-research"
  title: string;
  description: string;
  version: string;              // semver
  whenToUse: string;            // 模型选择依据
  category?: string;
  inputs: SkillInput[];
  outputs: SkillOutput[];
  steps: SkillStep[];
  tools: string[];              // 允许调用的工具（必须存在于 ToolRegistry）
  permissions: {
    effects: ToolEffect[];      // read/write/external_send/payment/computer
    requiresApproval: boolean;
  };
  checks?: SkillCheck[];        // 验收
  resources?: SkillResource[];  // 附带文件（带 sha256）
  compatibility?: { ella?: string };
  author?: string;
  license?: string;
}
```

```ts
export interface SkillInput {
  name: string;
  type: "string" | "number" | "boolean" | "json" | "file" | "url";
  required: boolean;
  description: string;
  default?: unknown;
}

export interface SkillOutput {
  name: string;
  type: "text" | "json" | "file" | "artifact";
  description: string;
}

export type SkillStep =
  | { id: string; kind: "tool"; tool: string; args: JsonTemplate; save?: string; onError?: ErrorPolicy }
  | { id: string; kind: "agent"; profile: string; prompt: string; save?: string; outputSchema?: JsonSchema }
  | { id: string; kind: "llm"; prompt: string; outputSchema: JsonSchema; save: string }
  | { id: string; kind: "condition"; if: JsonCondition; then: string[]; else?: string[] }
  | { id: string; kind: "parallel"; steps: string[]; join: "all" | "any" }
  | { id: string; kind: "human"; question: string; options?: string[]; save?: string }
  | { id: string; kind: "artifact"; from: string; name: string; mime: string }
  | { id: string; kind: "subskill"; skill: string; args: JsonTemplate; save?: string }
  | { id: string; kind: "emit"; event: string; payload: JsonTemplate };

export interface ErrorPolicy {
  retry?: { max: number; backoff: "exponential" | "retry_after" };
  fallback?: string;            // step id
  onFailure: "fail" | "skip" | "ask";
}
```

### 4.2 示例

```yaml
schemaVersion: 1
name: customer-research
title: 客户调研报告
version: 1.0.0
description: 调研目标公司并输出带引用的报告
whenToUse: 当用户要求调研某公司、行业或竞品并输出报告时
inputs:
  - { name: company, type: string, required: true, description: 公司名 }
  - { name: depth, type: string, required: false, default: standard }
outputs:
  - { name: report, type: artifact, description: Markdown 报告 }
  - { name: sources, type: json, description: 来源列表 }
steps:
  - id: search
    kind: tool
    tool: web.search
    args: { query: "{{company}} 公司 业务 融资 产品", limit: 10 }
    save: searchResults
  - id: read
    kind: tool
    tool: web.read
    args: { urls: "{{searchResults.topUrls}}", maxPages: 5 }
    save: pages
  - id: extract
    kind: llm
    prompt: |
      从以下页面提取公司概况、产品、客户、融资、风险。只使用页面内容，保留来源链接。
      {{pages}}
    outputSchema:
      type: object
      properties:
        summary: { type: string }
        products: { type: array, items: { type: string } }
        risks: { type: array, items: { type: string } }
        sources: { type: array, items: { type: string } }
      required: [summary, sources]
    save: profile
  - id: report
    kind: llm
    prompt: |
      基于 {{profile}} 写一份 800 字中文报告，每个结论后标注来源。
    outputSchema:
      type: object
      properties:
        markdown: { type: string }
    save: reportDraft
  - id: publish
    kind: artifact
    from: "{{reportDraft.markdown}}"
    name: "{{company}}-research.md"
    mime: text/markdown
tools: [web.search, web.read]
permissions:
  effects: [read]
  requiresApproval: false
checks:
  - { kind: containsSources, min: 3 }
  - { kind: maxWords, value: 1200 }
```

---

## 5. Skill 加载机制与注册中心

### 5.1 接口

```ts
// packages/core/src/skills/skill-registry.ts
export interface SkillScope {
  spaceId: string;
  botId?: string;
  userId: string;
}

export interface SkillDefinition {
  id: string;
  scope: "space" | "bot" | "user" | "plugin";
  source: "authored" | "taught" | "imported" | "plugin";
  manifest: SkillManifest;
}

export interface SkillRegistry {
  list(scope: SkillScope): Promise<SkillDefinition[]>;
  get(name: string, scope: SkillScope, version?: string): Promise<SkillDefinition | undefined>;
  resolveForAgent(scope: SkillScope): Promise<SkillManifest[]>; // 注入提示
  publish(definition: SkillDefinition): Promise<{ version: string }>;
}
```

**加载顺序**

1. 内置 Skill（代码内，只读）。
2. 插件 Skill（`PluginInstall` 启用）。
3. Space/Bot 自定义 Skill。
4. 用户个人 Skill。
5. 教学录制生成（默认草稿，需确认后发布）。

**校验**

- Manifest schema（Zod）。
- 工具存在且 `effect` 在 `permissions.effects` 内。
- 引用的 step id 存在；无环（子 Skill 递归深度 ≤ 3）。
- 资源 hash 匹配。

---

## 6. 执行器与核心业务流程

### 6.1 执行模型

- 一次 Skill 执行 = 一个 **Run**（`trigger = "skill"`，`skillName/skillVersion` 写入 Run 元数据）。
- 执行计划编译为 `StepPlan`，按拓扑顺序执行；`parallel` 生成子步骤并发。
- 每个步骤结束写 `SkillRunStep` + Run checkpoint；崩溃后从最近步骤恢复。
- 步骤结果保存在 `SkillRun.variables`（结构化），大对象写 `Artifact`。

```ts
// packages/core/src/skills/skill-executor.ts
export interface SkillRunInput {
  runId: string;
  skill: SkillManifest;
  inputs: Record<string, unknown>;
  scope: ToolScope;
}

export interface SkillRunState {
  runId: string;
  stepId: string;
  status: "pending" | "running" | "done" | "failed" | "waiting";
  variables: Record<string, unknown>;
  startedAt: string;
  finishedAt?: string;
}

export interface SkillExecutor {
  start(input: SkillRunInput): Promise<SkillRunState>;
  resume(runId: string, answer?: unknown): Promise<SkillRunState>;
  cancel(runId: string, reason: string): Promise<void>;
}
```

### 6.2 核心业务流程时序图

```mermaid
sequenceDiagram
  participant A as Agent/User
  participant E as SkillEngine
  participant R as Run
  participant T as ToolRuntime
  participant L as LLM (AgentRuntime)
  participant H as Human
  participant D as DB

  A->>E: run(skill, inputs)
  E->>R: 创建 Run(trigger=skill)
  E->>D: SkillRun(started)
  loop 每个 step
    E->>D: checkpoint(step)
    alt tool
      E->>T: invoke(tool, args)
    else llm
      E->>L: run(structured output)
    else human
      E->>H: ask
      R-->>E: waiting_input
    else parallel
      E->>E: 并发子步骤
    end
    E->>D: SkillRunStep(result) + variables
  end
  E->>E: checks
  E->>D: SkillRun(completed)
  E-->>A: outputs + artifacts
```

### 6.3 错误处理

| 错误 | 策略 |
| --- | --- |
| 工具 transient/rate_limit | 按 `ErrorPolicy.retry` 重试 |
| 工具 contract/permission | `onFailure: fail` 或 `ask` |
| LLM 输出不符合 schema | 重试 1 次并附错误；仍失败则 `fail` |
| 人工拒绝 | 步骤 `failed`，按策略终止 |
| 子 Skill 失败 | 传播或 fallback |
| 步骤超时 | 按 transient 处理一次，再失败 |

---

## 7. 与 Agent / Tool / Workflow 的关系

| 关系 | 说明 |
| --- | --- |
| **Skill 与 Agent 的关系** | Agent 通过系统提示看到可用 Skill 摘要；调用时要么注入完整步骤（轻量），要么启动 `skill.<name>` 工具（推荐）。Skill 使用 Agent 的模型、工具权限、电脑，不另建身份。 |
| **Skill 与 Tool 的关系** | Skill 的每个 `tool` 步骤都走 `ToolRuntime.invoke()`；Skill 不能直接访问 provider。Skill 自身可注册为一个工具（`effect` 取步骤并集，`approval` 取最严格）。 |
| **Skill 与 Workflow 的关系** | Skill 是单 Agent 过程；Workflow 是多 Agent 图。Skill 可作为编排节点（`AgentProfile` 指定 skill），Workflow 也可调用 `skill.<name>` 工具。 |
| **Skill ↔ Plugin** | 插件是分发单元；Skill 是内容。插件安装后可启用其中 Skill。 |
| **Skill ↔ Memory** | Skill 可声明 `memory.read`/`memory.write` 作用域；记忆写入需去重与来源标记（见 08）。 |

---

## 8. 组合

- **串行**：步骤顺序。
- **并行**：`parallel` + `join`。
- **条件**：`condition` 基于变量/工具结果。
- **子 Skill**：`subskill` 调用已发布版本；禁止动态拼装未知 Skill。
- **嵌套深度**：≤ 3；总步骤 ≤ 50；总预算继承 Run。
- **冲突**：同一 Skill 被编排并行调用时，写操作需 `effectKey` 去重。

---

## 9. 数据模型与版本管理

- `SkillVersion` 不可变；发布新版本产生新行。
- `SkillDefinition` 指向 `latest` 与 `pinned` 版本；Bot 可固定版本。
- 运行记录写 `skillVersion`，保证可复现。
- 破坏性变更：`major` 升级；保留旧版本 ≥ 90 天。
- 迁移：新增 `skill_versions` 表；`AgentSkill` 保留为提示投影。

```prisma
model SkillDefinition {
  id        String   @id @default(cuid())
  spaceId   String
  botId     String?
  name      String
  scope     String   // space/bot/user/plugin
  source    String
  latestVersion String
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@unique([spaceId, botId, name])
  @@map("skill_definitions")
}

model SkillVersion {
  id         String   @id @default(cuid())
  skillId    String
  version    String
  manifest   Json
  checksum   String
  status     String   @default("published") // draft/published/yanked
  createdAt  DateTime @default(now())
  @@unique([skillId, version])
  @@map("skill_versions")
}

model SkillRun {
  id          String   @id @default(cuid())
  spaceId     String
  runId       String
  skillId     String
  skillVersion String
  status      String
  variables   Json?
  startedAt   DateTime @default(now())
  finishedAt  DateTime?
  @@index([spaceId, startedAt])
  @@index([runId])
  @@map("skill_runs")
}

model SkillRunStep {
  id        String   @id @default(cuid())
  skillRunId String
  stepId    String
  status    String
  input     Json?
  output    Json?
  error     Json?
  latencyMs Int?
  createdAt DateTime @default(now())
  @@unique([skillRunId, stepId])
  @@map("skill_run_steps")
}
```

---

## 10. 权限

| 层 | 规则 |
| --- | --- |
| 创建 | Space 成员；Bot 级 Skill 需 Bot 管理权限 |
| 发布 | Space 管理员；插件 Skill 需插件启用 |
| 运行 | 用户必须能使用 Skill 所需全部工具（取交集） |
| 效果 | `permissions.effects` 是上限；步骤实际 effect 超出则拒绝发布 |
| 审批 | `requiresApproval` 或任一工具需要审批 → 运行前/步骤前审批 |
| 数据 | Skill 只能读当前 Space/Bot 可见数据；跨 Space 默认拒绝 |
| 企业 | 可禁止用户创建 `write/payment` 类 Skill；可要求签名 |

---

## 11. 自定义 Skill 创建

### 11.1 路径

1. **手写**：编辑器填写 Manifest（表单 + YAML 高级模式）。
2. **教学录制**：从一次成功 Run 提取步骤 → 生成草稿 Manifest（工具调用、参数模板、检查）→ 用户确认。
3. **导入**：`SKILL.md`/插件/URL → 解析为 Manifest；无法解析的步骤标记为 `llm` 或 `human`。
4. **AI 生成**：用户描述目标 → Planner 生成 Manifest → 校验 → 试运行 → 发布。

### 11.2 草稿与试运行

- `status=draft` 不进入 Agent 提示。
- 试运行使用沙箱数据/只读工具；记录差异。
- 发布前必须通过 `checks` 与工具存在性校验。

---

## 12. 发布与分发

| 方式 | 说明 |
| --- | --- |
| Space 内共享 | 发布到 Space，成员可用 |
| Bot 固定 | 绑定到 Bot，随 Bot 导出 |
| 插件 | 打包 `SKILL.md`/`skills/*`，随插件安装 |
| 市场 | 可选：签名 + 审核 + 版本索引（Phase 7） |
| 导出/导入 | `skill.json` + 资源，可跨实例迁移 |

**签名（PROPOSED）**：发布时对 manifest + resources 计算 sha256，使用 Space 密钥签名；安装时校验。

---

## 13. API 设计（PROPOSED）

```ts
skills: {
  list: oc.input(z.object({ spaceId: z.string(), botId: z.string().optional() }))
    .output(z.array(SkillSummarySchema)),
  get: oc.input(z.object({ spaceId: z.string(), name: z.string(), version: z.string().optional() }))
    .output(SkillManifestSchema),
  create: oc.input(z.object({ spaceId: z.string(), botId: z.string().optional(), manifest: SkillManifestSchema }))
    .output(z.object({ name: z.string(), version: z.string() })),
  update: oc.input(z.object({ spaceId: z.string(), name: z.string(), manifest: SkillManifestSchema }))
    .output(z.object({ version: z.string() })),
  publish: oc.input(z.object({ spaceId: z.string(), name: z.string(), version: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  run: oc.input(z.object({ spaceId: z.string(), name: z.string(), inputs: z.record(z.unknown()) }))
    .output(z.object({ runId: z.string() })),
  versions: oc.input(z.object({ spaceId: z.string(), name: z.string() }))
    .output(z.array(SkillVersionSummarySchema)),
}
```

**错误**

- `SkillNotFound`、`SkillManifestInvalid`、`SkillToolMissing`、`SkillEffectNotAllowed`、`SkillCycleDetected`、`SkillVersionConflict`。
- 运行错误映射到 Run 错误；不吞掉工具错误。

---

## 14. 测试方案

| 类型 | 用例 |
| --- | --- |
| Manifest | schema、工具存在、effect 上限、无环、资源 hash |
| 执行 | 串行/并行/条件/子 Skill；每步变量传递 |
| 恢复 | 步骤间杀进程；人工等待后恢复；重放不重复副作用 |
| 失败 | 工具 4xx/5xx、LLM 不符合 schema、人工拒绝、超时 |
| 权限 | 用户缺少工具权限时拒绝运行；跨 Space 不可见 |
| 组合 | 子 Skill 深度限制；并行冲突；总预算 |
| 回归 | 每个发布 Skill 有固定输入的 golden run |

---

## 15. 部署与迁移

- 新增依赖：无（复用 ToolRuntime/AgentRuntime）。
- 新增表：`skill_definitions`、`skill_versions`、`skill_runs`、`skill_run_steps`、`skill_grants`。
- `AgentSkill` 保留；新表通过 `skillId` 关联，避免破坏现有 `/` 调用。
- 开关：`SKILL_ENGINE_ENABLED`；先双写（Skill 内容 + Manifest），再读 Manifest。
- 回滚：关闭开关，回到提示注入模式；已运行记录保留。

---

## 16. 结论

**DEPRECATED（建议逐步淘汰）**：仅把 Skill 作为 Prompt 文本注入的路径保留兼容，但不再扩展；新 Skill 一律使用 `SkillManifest` 与可执行步骤。

1. Skill 必须**可执行**：步骤引用工具/子 Run/结构化模型调用，有输入输出、检查与恢复。
2. Skill 不执行任意代码：步骤类型受限，权限取工具并集，审批继承现有门禁。
3. Skill 是 Agent 的「可复用过程」，Workflow 是「多 Agent 图」；两者通过 `skill.<name>` 工具与编排节点互操作。
4. 版本不可变、运行可复现、发布可分发，才能形成企业级技能资产。

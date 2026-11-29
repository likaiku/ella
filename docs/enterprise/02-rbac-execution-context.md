# Phase 2：RBAC、ABAC 与 Agent Execution Context

> 状态：审计完成，实施设计已确定。基线：`20b46e160`。
> 对应实施文档：§21 Phase 2（1164–1174 行）、§22 模块边界、§23 执行规则。
> 本 Phase 不复制 Agent Runtime，不新增消息平台，不新增模型供应商，不修改 E2E 平台。

## 1. 目标与验收边界

Phase 2 在现有 Organization、Space、Bot、Routine、Connector、Approval、Pi Runtime 与 Worker 之上，增加统一的组织级授权层：

1. 角色、权限、部门与成员关系进入数据库和服务层，前端只提交意图。
2. API 与 Tool Router 共用同一个 Policy Engine；权限判断不得散落在 Handler 或组件中。
3. 每个 Run 在首次 claim 时冻结授权 ceiling；执行期间只允许 `当前权限 ∩ Run ceiling`。
4. 子 Agent 从父 Run 继承并只能进一步收窄权限，不能重新获得更高权限。
5. 越权 Tool Call 在审批和幂等副作用之前被拒绝，并留下可关联的 allow/ask/deny 审计。
6. Web、Desktop、Mobile 继续共用 `@ella/contracts` 与同一 API，不产生权限分叉。

验收重点是：越权 Tool Call 无法执行、拒绝不可被审批绕过、运行中撤权立即生效、审计可追踪。角色/部门管理界面只承担配置入口，服务端始终重新计算权限。

## 2. 当前代码审计

### 2.1 已有

- **Workspace 身份解析**：`packages/db/src/spaces/workspace.ts:79-106` 的 `resolveWorkspace` 已统一解析 Organization、Space、Member 与 SpaceMember，并验证请求 Space 与用户归属。
- **基础角色字符串**：`Member.role` 与 `SpaceMember.role` 已区分 owner/admin/member 等身份；平台 `AdminGrant` 是独立的平台管理授权。
- **执行隔离**：`packages/db/src/database/row-security.ts:20-27` 的 tenant context 与 87 张业务表 RLS 已覆盖跨 Space 数据访问。
- **运行期身份复核**：`packages/adapters/src/runs/lifecycle/run-attempt.ts:521-574` 会取消已离开 Space 的成员所启动的 Run。
- **审批快照**：`packages/adapter-kit/src/tool-policy.ts:6-37` 冻结 approval mode 与审批规则；`packages/db/src/runs/run-policy.ts:230-259` 在 run/user/bot/status/lease/fence 均匹配时写入。
- **Tool Call 统一入口**：`packages/adapters/src/runs/tools/run-tool-gate.ts:376-640` 已按 manifest → approval floor → approval/review → `ExternalEffect` 幂等 claim → 执行/审计的顺序处理工具调用。
- **效果幂等**：`ExternalEffect` 的 effect key 在副作用前 claim，已能防止审批重放导致重复写入。
- **子 Agent 限制**：现有 depth、并发、token、cost、time 与 tool selection 限制可复用。

### 2.2 部分已有

- **角色判断**：`packages/db/src/spaces/organization-members.ts:34-73`、`space-members.ts` 与部分 API Handler 已有 owner/admin 判断，但表达分散，尚未形成统一权限决策。
- **工具策略**：`packages/adapters/src/runs/tools/tool-policy.ts:27-103` 会拒绝未知效果、未解析目标和无策略工具，但只看冻结的审批规则，不看 RBAC/ABAC。
- **委派来源**：`packages/adapters/src/runs/lifecycle/run-origin.ts:15-66` 与 `background-helpers.ts:202-216` 验证同 bot/Space/user 的来源链；来源正确不等于权限受限。
- **审计**：`packages/adapters/src/runs/tools/run-tool-audit.ts` 已记录 policyVersion、manifestVersion、request hash、destination、decision 与 effect；尚未记录授权策略版本、角色/部门快照和拒绝来源。

### 2.3 缺失

- Permission、Role、RolePermission、Department、MemberRole、MemberDepartment 数据模型。
- 稳定的 `resource:action` 权限目录与 owner/admin/member/guest 默认矩阵。
- 统一的 Policy Engine 请求/决策 contract，以及 pure evaluator。
- `WorkspaceContext.roleIds/departmentIds/effectivePermissions/policyVersion`。
- Run 级授权快照与不可扩张 ceiling；当前 `runs.policySnapshot` 只是审批策略。
- 每次 Tool Call 的实时权限重算、撤权与资源归属检查。
- 子 Agent 的显式授权继承/降权链。
- 拒绝 Tool Call 的强制可追踪审计语义。
- Organization、Member、Space、SpaceMember、Invitation 及授权骨架表的 RLS 覆盖。

### 2.4 冲突与不能直接复用的点

- `runs.policySnapshot` 冻结后不随审批设置变化，这是正确的审批一致性语义；Phase 2 不能把“实时撤权”塞进该快照，必须新增独立的授权快照。
- `organizationRole()` 把非 owner/admin 值映射为 member，不能直接用作授权结果；guest 必须保持受限语义。
- `parentBotId` 只表示创建来源，不是委派授权链；不能据此继承权限。
- `runAsSystem` 仍是后台服务绕过 tenant context 的机制。Phase 2 只允许在明确的组织解析、授权解析、审计写入和事务内使用，不能在 API Handler 中用它绕过 Policy Engine。
- 旧 `app_rls_version()` 兼容策略已经删除；本 Phase 不恢复旧的宽泛版本门控，新增骨架表策略必须同时兼容尚未部署新设置的旧进程。

## 3. 权限模型

### 3.1 权限键

权限键使用稳定的 `resource:action`，不使用展示文案，也不包含供应商名称。首批目录：

| 权限键                        | 含义                       | 默认可用 scope         |
| ----------------------------- | -------------------------- | ---------------------- |
| `organization:read`           | 读取组织信息               | organization           |
| `organization:manage`         | 修改组织设置               | organization           |
| `organization:delete`         | 删除组织                   | organization，仅 owner |
| `organization:members:manage` | 管理组织成员与角色         | organization           |
| `space:read`                  | 读取 Space                 | space                  |
| `space:manage`                | 修改 Space 设置            | space                  |
| `space:members:manage`        | 管理 Space 成员            | space                  |
| `bot:create`                  | 创建 Bot                   | space                  |
| `bot:manage`                  | 修改 Bot                   | own/space              |
| `bot:delete`                  | 删除 Bot                   | own/space              |
| `bot:run`                     | 启动 Bot                   | own/space              |
| `routine:manage`              | 修改 Routine               | own/space              |
| `routine:run`                 | 启动 Routine               | own/space              |
| `connection:manage`           | 管理连接                   | own/space              |
| `connection:use`              | 使用连接执行               | space                  |
| `computer:manage`             | 管理 Computer              | space                  |
| `computer:use`                | 使用 Computer              | space                  |
| `tool:use`                    | 调用无副作用工具           | space                  |
| `tool:execute`                | 调用有副作用工具           | space                  |
| `tool:approve`                | 批准自己有权批准的工具调用 | own/space              |
| `approval:decide`             | 处理审批                   | own/space              |
| `audit:read`                  | 读取组织审计               | organization           |

scope 是授权约束，不是 UI 文案：

- `own`：资源的 `ownerUserId` 必须等于请求用户。
- `space`：资源必须属于当前 Space。
- `organization`：资源必须属于当前 Organization。
- `department`：资源 `departmentId` 必须属于用户所在部门集合。
- `any`：只允许平台级主体使用，组织自定义角色不能授予。

### 3.2 默认角色矩阵

系统角色按 Organization 播种，key 为 `owner/admin/member/guest`。现有 `Member.role` 继续作为兼容身份输入；系统角色权限由服务端目录决定，自定义角色通过 MemberRole 追加。

| 能力                          | owner | admin              | member | guest |
| ----------------------------- | ----- | ------------------ | ------ | ----- |
| 组织读取/设置/成员管理        | 是    | 是（删除仅 owner） | 否     | 否    |
| Space 设置/成员管理           | 是    | 是                 | 否     | 否    |
| 创建 Bot                      | 是    | 是                 | 是     | 否    |
| 管理自己的 Bot/Routine/连接   | 是    | 是                 | 是     | 否    |
| 运行自己的 Bot/Routine        | 是    | 是                 | 是     | 否    |
| 管理 Space 内他人 Bot/Routine | 是    | 是                 | 否     | 否    |
| 使用连接/Computer             | 是    | 是                 | 是     | 是    |
| 调用无副作用工具              | 是    | 是                 | 是     | 是    |
| 调用有副作用工具              | 是    | 是                 | 是     | 是    |
| 审批/决定审批                 | 是    | 是                 | 仅 own | 否    |
| 读取审计                      | 是    | 是                 | 否     | 否    |

硬约束由 Policy Engine 执行：`organization:delete` 永远要求 owner；自定义角色不能覆盖 owner-only 动作。角色权限取并集，但 scope 不会自动扩大。

### 3.3 数据模型

新增：

- `authorization_permissions(key, description, createdAt)`：稳定权限目录。
- `authorization_roles(id, organizationId, key, name, kind, createdAt, updatedAt)`：系统角色与自定义角色。
- `authorization_role_permissions(roleId, permissionKey, scope, updatedAt)`：角色权限。
- `authorization_departments(id, organizationId, parentId, name, createdAt, updatedAt)`：组织内部门树。
- `authorization_member_roles(memberId, roleId, organizationId, createdAt)`：成员附加角色。
- `authorization_member_departments(memberId, departmentId, organizationId, createdAt)`：成员部门。
- `authorization_policy_states(organizationId, version, updatedAt)`：单调递增授权版本。
- `runs.authorizationSnapshot`：Run 授权 ceiling。

所有 join 通过 `(id, organizationId)` 复合外键保证角色/部门与 Member 同组织；部门父节点同样受同组织复合外键约束。迁移只新增表、列、索引和外键，不删除旧 role 字段。

## 4. Policy Engine

### 4.1 分层与依赖

- `packages/contracts/src/authorization/`：权限键、scope、subject/resource/request/decision、角色/部门 DTO 与 Zod schema。
- `packages/core/src/authorization/`：纯函数 `evaluateAuthorization`，不访问数据库，不读环境变量。
- `packages/db/src/authorization/`：读取有效角色/部门/权限、校验资源归属、维护 policy version、冻结/读取 Run 授权快照。
- `apps/api/src/routes/`：只做输入解析、调用 Policy Engine、映射 `ClientError`；不得手写 owner/admin 分支。
- `packages/adapters/src/runs/tools/`：在 Tool Call gate 中调用实时授权，不直接查询权限表。

### 4.2 决策 contract

```ts
type AuthorizationSubject = {
  userId: string;
  organizationId: string;
  spaceId: string;
  organizationRole: string;
  spaceRole: string;
  roleIds: string[];
  departmentIds: string[];
  permissions: { key: PermissionKey; scope: AuthorizationScope }[];
};

type AuthorizationResource = {
  type: string;
  id?: string;
  organizationId: string;
  spaceId?: string;
  ownerUserId?: string;
  departmentId?: string;
};

type AuthorizationRequest = {
  action: PermissionKey;
  resource: AuthorizationResource;
  runId?: string;
  toolName?: string;
};

type AuthorizationDecision = {
  allowed: boolean;
  reasonCode:
    | "allowed"
    | "permission_missing"
    | "scope_mismatch"
    | "resource_mismatch"
    | "membership_revoked"
    | "owner_required";
  policyVersion: number;
  roleIds: string[];
  departmentIds: string[];
};
```

决策顺序固定为：主体/组织/Space 归属 → owner-only 不变量 → 权限键存在 → scope/ABAC 条件 → 资源归属。失败时不得继续尝试其他授权路径。

## 5. Run 固定执行上下文

### 5.1 请求上下文

`WorkspaceContext` 增加：

- `roleIds`
- `departmentIds`
- `effectivePermissions`
- `policyVersion`

`resolveWorkspace` 仍负责身份与 Space 归属；授权 resolver 在同一 Organization 边界内读取有效权限。API middleware 只负责传递不可信客户端无法伪造的上下文。

### 5.2 Run authorization snapshot v2

新增 `runs.authorizationSnapshot`，与现有 `runs.policySnapshot` 分离。快照包含：

- `version: 2`
- `organizationId/spaceId/actorUserId/botId`
- `roleIds/departmentIds/effectivePermissions`
- `policyVersion`
- 可选的 `delegatedFromRunId/parentBotId`
- `capturedAt`

首次 claim 时，在现有 lease/fence 条件下冻结；恢复、审批重放与 takeover 复用。手工 retry 创建新 Run，重新冻结。

### 5.3 实时授权

每次 Tool Call 的有效权限为：

```text
当前有效权限
∩ Run 固定 ceiling
∩ 子 Agent 从父 Run 继承的 ceiling
∩ 当前审批策略
```

实现要求：

1. 读取当前主体权限与 policy version；成员已移除时直接拒绝。
2. 读取并校验 Run authorization snapshot 的 org/Space/user/bot 绑定。
3. 对本次动作同时检查当前权限和快照 ceiling。
4. 拒绝先于 approval；审批只能允许执行，不能扩大权限。
5. 后续策略放宽不能突破已冻结 ceiling；撤权或降权立即生效。
6. 授权数据库不可用时 fail closed，不得退化为仅审批通过。

## 6. 子 Agent 继承与降权

- 只在 `delegatedFromRunId` 来源链验证成功后继承。
- 子 Run ceiling = 父 Run ceiling ∩ 创建时父主体当前权限 ∩ helper tool selection 所隐含权限。
- 父 Run 不存在、来源不一致、快照缺失或无法验证时，helper 创建失败。
- `parentBotId` 不参与授权。
- helper 不能重新冻结出比父 Run 更宽的 approval 或 authorization 快照。
- 审计同时记录 parent run、parent bot、child run 与继承到的 policy version。

## 7. 审批、审计与 RLS

### 7.1 审批优先级

`deny > require approval/review > allow`。授权拒绝不生成可批准的 ExternalEffect，不进入执行器。现有审批卡片、重放绑定和幂等 claim 保持不变。

### 7.2 审计

Tool 审计增加：

- `authorizationPolicyVersion`
- `authorizationSnapshotVersion`
- `roleIds/departmentIds` 或快照引用
- `delegatedFromRunId/parentBotId`
- `reasonCode`
- `authorizationSource: live | frozen_ceiling | child_ceiling`
- allow/ask/deny 的 request hash 与 destination

普通 deny 必须写入 `audit_events`；若审计存储不可用，按安全敏感动作处理为 fail closed。不得把 Secret、完整 prompt、连接凭据或敏感 payload 写入 metadata。

### 7.3 RLS

- 新授权表启用 RLS：组织成员可读当前组织目录；写操作只允许 owner/admin，服务层仍先调用 Policy Engine。
- `organization/member/spaces/space_members/invitation` 使用现有 `app.space_id/app.user_id` 派生当前组织，不要求旧进程设置新变量，保证滚动部署兼容。
- 新进程额外传递 `app.authorization_policy_version` 供审计/诊断；它不是绕过开关。
- 后台解析与审计仍使用受控 `runAsSystem`，事务内 bypass 不泄漏到事务外。
- 所有跨组织与跨 Space 查询必须有 Postgres 负向测试。

## 8. API 与前端边界

服务端提供角色、部门、成员角色/部门分配的 list/create/update/delete/assign/unassign API。所有写操作统一经过 Policy Engine：

- owner 可管理组织角色、部门与成员授权。
- admin 可管理自定义角色/部门，但不能删除组织或提升自己为 owner。
- member/guest 无授权管理入口。

Web 与 Mobile 使用同一 contracts。角色/部门配置放在组织设置的渐进披露区域；不在聊天、工具执行页面常驻权限说明。Desktop 通过现有 Web UI 获得相同能力。任何前端隐藏按钮都不作为安全边界。

## 9. 测试计划

### 9.1 纯 Policy Engine

- owner/admin/member/guest 默认矩阵。
- own/space/organization/department scope 正反向。
- 自定义角色不能获得 owner-only 权限。
- 未知权限键拒绝。
- 资源组织/Space/owner 不匹配拒绝。
- 多角色取并集但不扩大 scope。

### 9.2 数据库与迁移

- 迁移可重复执行，系统角色/权限目录幂等。
- 跨组织角色/部门分配被复合外键拒绝。
- policy version 在角色、权限、部门、成员分配变化时递增。
- Workspace context 不泄露其他组织角色/部门。
- 骨架表与授权表 RLS 正反向测试。

### 9.3 Run/Tool

- 越权 Tool Call 在 approval 与 ExternalEffect claim 前拒绝。
- 审批通过不能绕过 deny。
- 运行中降权/撤权后下一次调用拒绝。
- 后续放宽权限不突破 Run ceiling。
- resume/replay/takeover 复用 ceiling。
- helper ceiling 只能等于或小于父 Run。
- 伪造 `delegatedFromRunId` 或跨 Space helper 被拒绝。
- deny 审计失败时敏感动作不执行。

### 9.4 回归

- 现有 approval policy、sandbox policy、幂等、恢复与子 Agent 限制测试保持通过。
- API 对 owner/admin/member/guest 的角色/部门管理与越权负向测试。
- 不运行维护机上的完整 Desktop Playwright；Web/Mobile 验证按现有 CI 与本地可运行范围执行。

## 10. 迁移、发布与回滚

1. 先备份；迁移通过 dry-run，确认 Organization 与 Member 数量及归属后再执行。
2. 只做 additive migration：新表、新索引、新外键、`runs.authorizationSnapshot` 可空列。
3. 幂等插入权限目录、每个 Organization 的四个系统角色与默认 RolePermission；不覆盖已存在的自定义配置。
4. 旧版本继续读取 `Member.role/SpaceMember.role` 与旧 `policySnapshot`；新版本逐步切换授权路径。
5. 滚动发布期间新旧 API 共存；RLS 不依赖旧进程尚未设置的新会话变量。
6. 回滚应用版本不回滚数据：停止新授权写入，保留新表与快照，旧版本按原 role 字符串运行；已冻结的 v2 快照对旧版本不可见但不影响执行。
7. 只有在确认新版本完全下线后，才可单独执行删表/删列迁移；该迁移必须标记 deferred 并遵循仓库两版本兼容规则。

## 11. 实施顺序

1. contracts 权限目录与 Policy Engine 纯函数及单测。
2. Prisma 模型、additive migration、授权 resolver 与 policy version。
3. `WorkspaceContext` 扩展与请求装配。
4. Run authorization snapshot 冻结/读取。
5. Tool Call 实时授权、审批优先级与 deny 审计。
6. helper/子 Agent ceiling 继承与降权。
7. 角色/部门/成员分配 API 与共享前端入口。
8. 骨架表 RLS 与 Postgres 负向测试。
9. 全量相关测试、Biome、仓库 checks；按 Phase 单独提交，不推送。

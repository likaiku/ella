# Phase 1：Workspace 与企业身份边界

本文对应《Ella 企业级 AI Workforce Platform 开发实施文档》§21 Phase 1，以及 Phase 0 审计
`docs/enterprise/00-current-code-audit.md` §14–§16 的结论。Phase 0 已完成源码盘点，本阶段只做
"收口与补齐"，不重建租户模型、不复制 Agent Runtime。

## 1. 范围与结论

| 文档要求 | 本次交付 |
|---|---|
| 引入 Workspace / Tenant / WorkspaceMember，优先兼容现有模型 | 映射到既有 `organization` / `spaces` / `member` / `space_members`，新增 `Organization.kind` 区分个人与企业，不新建同义表 |
| 新用户自动拥有 Personal Workspace | 保留 `bootstrap-user.ts` 的引导，补事务边界之外的幂等性与跨用户冲突防护 |
| 企业创建、邀请、加入、离职 | 创建/邀请/加入已存在；新增 `organizations.leave`（成员自助离职） |
| 所有业务 API 接入 Workspace Resolver | 新增唯一解析入口 `resolveWorkspace`，请求上下文携带 `WorkspaceContext`；`Actor` 保持线上兼容 |
| 现有数据安全归属迁移 | `organization.kind` 增加列并回填；其余归属列（`spaceId`/`organizationId`）已存在，无需搬数据 |
| Workspace RLS 与负向集成测试 | 业务表 RLS 已覆盖；骨架表缺口记录在 §7，并补组织级负向测试 |

验收：个人空间与企业空间的数据互不可见；企业 A 的成员无法作用于企业 B；切换空间后客户端不
残留旧空间数据。前端只做展示，授权一律在服务端完成。

## 2. 现状代码路径（Phase 0 已定位，Phase 1 已收口）

- 请求会话与租户解析：`apps/api/src/app/mount-http.ts:504`（`requestSession`）→
  `resolveWorkspace`（`packages/db/src/spaces/workspace.ts`）；`x-ella-space-id` 只作为选择
  目标，成员关系以数据库为准。`requireMembership`（`packages/db/src/database/scope.ts:31`）
  保留为薄封装，返回 `ResolvedWorkspace.actor`。
- 租户上下文：`asTenant`（`apps/api/src/routes/context.ts:82`）→ `runAsTenant`
  （`packages/db/src/database/row-security.ts:29`）；`signedIn` 对每个已登录过程包一层
  `asTenant`（`context.ts:619`），RPC context 携带解析出的 `workspace`
  （`context.ts:107`）。
- 角色字符串：`member.role`（owner/admin/member/guest）与 `space_members.role`
  （owner/member）。解析收敛到 `packages/db/src/spaces/roles.ts` 的
  `isOwnerRole` / `organizationRole`，billing 与组织成员模块从同一处导入。
- 个人空间引导：`packages/db/src/account/bootstrap-user.ts`，由 Better Auth
  `session.create.before` 调用（`packages/auth/src/index.ts:805`），整体在
  `runAsSystem("provision a workspace for an admitted session")` 内执行。
- 组织生命周期 RPC：`apps/api/src/routes/organizations.ts`，全部在
  `runAsSystem("<reason>")` 下执行；空间级离职复用 `leaveSpace` /
  `leaveOrganizationSpaces`（`packages/db/src/spaces/space-members.ts`）。
- RLS：87 张业务表已启用（`ROW_SECURITY_MODELS`，`row-security.ts:104`）；骨架表
  `organization`/`member`/`spaces`/`space_members`/`invitation` 未启用（见 §7）。

## 3. 领域模型映射

| 文档实体 | 现有模型 | 说明 |
|---|---|---|
| Workspace（personal \| enterprise） | `organization` + `Organization.kind` | 企业可含多个 Space；个人只有一个默认 Space |
| Tenant（企业法律/计费主体） | `organization` | Phase 1 不拆出独立计费主体 |
| WorkspaceMember | `member`（组织成员）+ `space_members`（数据边界成员） | 两层成员关系保持不变 |
| Space（数据/执行边界） | `spaces` | 所有业务表仍以 `spaceId` 隔离 |
| Invitation | `invitation` | 组织邀请；Space 邀请另有 `space_invites` |

`Organization.kind`：`personal` | `enterprise`，默认 `enterprise`。个人组织由引导流程显式写入
`personal`；历史数据按 slug 前缀 `user-` 回填。个人空间不变量保持不变：组织与其默认 Space
同 id（`createOrganizationWithDefaultSpace`），但新代码不再依赖"同 id"推断类型，一律读取
`kind`。

## 4. Workspace Resolver

新增 `packages/db/src/spaces/workspace.ts`：

```ts
export type WorkspaceKind = "personal" | "enterprise";

export interface WorkspaceContext {
  workspaceId: string;      // 数据边界：Space id
  organizationId: string;   // 租户：Organization id（文档 tenantId）
  workspaceType: WorkspaceKind;
  membershipId: string;     // space_members.id
  organizationRole: "owner" | "admin" | "member" | "guest";
  spaceRole: string;        // 原样保留 owner/member
}
```

解析步骤（对应文档 §4.3）：

1. Better Auth 会话已由 `readSession` 校验（`mount-http.ts:504` 起）。
2. `x-ella-space-id` 只作为"用户选择的目标"：给了它就必须在 `space_members` 中命中同一
   `(spaceId, userId)`，否则 `IsolationError`。缺省时沿用既有打开规则：会话 pin → 最近完成
   的 Run 所在组织 → 该组织第一个未删除的默认 Space。
3. 一次 `space_members.findUnique` 同时取 Space、`space_members.role`、
   `spaces.organizationId`、`organization.kind` 与当前用户的 `member.role`；不存在的
   membership 就是拒绝。
4. 解析整体包在 `runAsSystem("resolve the workspace a request opens")` 内，因为它在租户上下文
   建立之前读取骨架表；RPC 的授权仍由 `asTenant` 之后的事务与显式检查完成。
5. 拒绝时沿用 `IsolationError` → RPC 层 401/404 语义；客户端无法用参数覆盖上下文。
6. 构建 `WorkspaceContext` 注入 RPC context（`context.workspace`），Handler、领域服务、
   Worker Job 复用同一结构。角色/部门/权限快照属于 Phase 2，本阶段不伪造 `roleIds`、
   `departmentIds`。

`Actor`（`packages/contracts/src/ids.ts`）是线上契约，本次不改字段，避免 126 个文件的
夹具改动；组织与角色信息走服务端上下文。新增 RPC 返回值使用显式字段（见 §5、§8）。

## 5. 身份生命周期

### 5.1 个人 Workspace 引导（加固）

- slug 由截断 id 改为完整用户 id（`user-<userId>`），消除不同用户撞 slug 的可能。
- `createOrganizationWithDefaultSpace` 显式接收 `kind`：引导传 `personal`，企业创建传
  `enterprise`；不再从 id 或 slug 推断。
- 唯一冲突后重读组织时，引导完成后必须确认该组织属于当前用户（存在 `member` 行且
  `role` 含 `owner`），否则视为数据异常并报错，绝不并入他人组织。
- 各步骤仍按唯一冲突收敛（组织 → 成员 → 默认 Space → 默认 Space 成员 → MEMORY.md → 通知
  偏好）；引导不写成单事务，因为并发收敛依赖逐语句冲突恢复，而 PostgreSQL 中唯一冲突会中止
  整个事务。崩溃留下的半成品在下次登录时由同一 slug 继续补齐，结果幂等。
- 引导整体包在 `runAsSystem("provision a workspace for an admitted session")` 内：它发生在
  租户上下文建立之前，且只写当前用户自己的行。

### 5.2 企业生命周期

| 动作 | RPC | 服务端规则 |
|---|---|---|
| 创建 | `organizations.create`（已有） | 每用户最多 10 个；`kind = enterprise`；同时建默认 Space |
| 邀请 | `organizations.invitations.create`（已有） | owner/admin；7 天有效、单次使用、频率限制 |
| 加入 | `organizations.invitations.accept`（已有） | 邮箱匹配 + 已验证邮箱；邀请 id 即凭证 |
| 离职 | `organizations.leave`（新增） | 见下 |

`organizations.leave`：

- 输入 `{ organizationId }`，返回 `{ ok: true, activeSpaceId }`，让三端都能确定性地跳转到
  用户仍可打开的 Space。
- 个人空间不可离职（`kind = personal` 返回 400）。
- 非成员或组织内仅为 guest 视为不存在（`IsolationError`）。
- 组织 owner 不可直接离职：先删除组织（当前没有转让 RPC，返回 400）。
- 在该组织中仍是某个 Space 的 owner 时不可离职：先移交或删除该 Space（沿用
  `SpaceOwnerCannotLeaveError`），并且这项检查在第一个 Space 退出之前完成，避免半退出。
- 其余情况逐个 Space 以 `leaving: true` 退出（复用 `departSpace`：内容移交给 Space owner、
  取消未完成 Run、清理由个人持有的凭据与偏好），最后删除 `member` 行、清除会话上的
  `activeOrganizationId` pin，并发布组织/成员变更信号。
- 设备凭证与组织级连接器按用户维度存在（无组织级连接器，Phase 3 才引入），因此不随离职删除；
  个人 Workspace 不受影响。

## 6. 数据迁移

迁移目录：`packages/db/prisma/migrations/20261231210000_organization_kind/migration.sql`。

```sql
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'enterprise';
UPDATE "organization" SET "kind" = 'personal'
WHERE "kind" = 'enterprise' AND "slug" LIKE 'user-%';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organization_kind_check') THEN
    ALTER TABLE "organization"
      ADD CONSTRAINT "organization_kind_check" CHECK ("kind" IN ('personal', 'enterprise'));
  END IF;
END $$;
```

- 只增列与约束，无删除、无重写，兼容仍在运行的上一版本（默认值补齐新行）。
- 幂等：`ADD COLUMN IF NOT EXISTS`、回填条件带 `kind = 'enterprise'`、约束先查
  `pg_constraint`，重复执行结果不变。
- dry-run（发布前在备库执行，只读）：

```sql
SELECT "kind", count(*) FROM "organization" GROUP BY 1;
SELECT count(*) FROM "organization" WHERE "slug" LIKE 'user-%' AND "kind" = 'enterprise';
```

- 备份：发布前对 `organization` 做 `pg_dump -t organization` 逻辑备份。
- 回滚：先 `ALTER TABLE "organization" DROP CONSTRAINT "organization_kind_check";`，再
  `ALTER TABLE "organization" DROP COLUMN "kind";`（Prisma schema 同步回退）。旧代码不读取
  该列，回滚无数据兼容问题；回滚后无法再区分个人与企业组织，因此与代码回滚一起执行。

## 7. RLS 与隔离边界

- 业务表：`ROW_SECURITY_MODELS` 覆盖现有 87 张表，租户策略为
  `spaceId = app.space_id`（或 `userId = app.user_id`），系统策略走
  `app_rls_bypass()` + 派生密钥；无上下文时零行、写入被拒。
- 骨架表（`organization`/`member`/`spaces`/`space_members`/`invitation`）尚无 RLS：所有组织
  管理 RPC 已包在 `runAsSystem("<reason>")` 内，授权由服务端显式检查（成员关系、owner/
  admin 角色）。
- 本阶段不启用骨架表 RLS。原因：`requireMembership` 在租户上下文建立之前解析成员，Better
  Auth 的首会话钩子与账号删除钩子也在无上下文时读写这些表；直接开启会让滚动发布中仍运行的
  上一版本在这几秒内无法解析成员（违反仓库的迁移兼容规则）。可行方案是带
  `app_rls_version()` 门控的两阶段发布（新版本设置版本号，旧版本保持放行，下一版本再撤除
  放行分支），但门控期间"无上下文即零行"的保证不成立，需要与 Phase 2 的 Policy Engine
  一起设计权限快照后再落地。此处记录为明确缺口，不静默降级。
- 负向测试矩阵（本阶段已补齐）：
  - 企业 A 的成员调用 `organizations.members.list` / `setRole` / `remove` /
    `invitations.create` / `invitations.cancel` / `rename` / `remove` 指向企业 B → 拒绝，
    且 B 的成员行与邀请不变（`apps/api/src/spaces/organizations.postgres.test.ts`
    "refuses every organization action from outside it"）。
  - 个人空间的数据读取不因用户同时属于企业而扩大；企业空间读取不包含个人空间数据
    （同一测试中的 `spaces.list` 断言）。
  - 退出企业后，该企业的 Space 不再出现在列表与 Workspace Resolver 中
    （"lets a member leave an enterprise organization, losing its Spaces everywhere"）。
  - 离职后仍持有该组织的 Space owner 角色时被拒绝，且拒绝前后成员关系与 Space 成员行不变
    （"refuses to leave a personal workspace, an owned organization or an owned Space"）。
  - 离线单元测试覆盖离职规则本身：个人空间、owner、guest/非成员、Space owner 的拒绝，以及
    只按目标组织查询 Space、只删除该组织的成员关系（`packages/db/src/spaces/organizations.test.ts`）。
  - 需要数据库的用例由 `VERIFY_DATABASE` 门控，CI 的 PostgreSQL 任务执行；本地无数据库时
    只运行单元测试。

## 8. 对外契约

- `OrganizationList.organizations[].kind: "personal" | "enterprise"`：Workspace Switcher 用
  于分区与标签；旧客户端忽略该字段。
- `organizations.leave`：`{ organizationId } → { ok: true, activeSpaceId }`。客户端据此选择
  仍可打开的 Space 并回到收件箱；设置项与成员列表刷新走现有实时信号，不新增轮询。
- Web、Desktop、Mobile 共用同一 RPC（`@ella/contracts`），不产生多端授权分叉。

## 9. 权限矩阵（Phase 1）

| 动作 | owner | admin | member | guest |
|---|---|---|---|---|
| 重命名/删除组织 | ✓ | ✗ | ✗ | ✗ |
| 邀请/取消邀请 | ✓ | ✓ | ✗ | ✗ |
| 改角色/移除成员 | ✓ | ✓（不能动 owner） | ✗ | ✗ |
| 离职 | ✗（删除组织） | ✓（须先移交其 Space） | ✓（须先移交其 Space） | ✗（非成员语义） |
| 查看组织与成员 | ✓ | ✓ | ✓ | 仅所在 Space |

## 10. 审计事件

- 新增 `organization.member.left`：actor = 离职用户，target = user，`organizationId` 同组织。
- 既有 `organization.created` / `organization.renamed` / `organization.member.removed` /
  `organization.deleted` 保持不变。
- 离职的 Space 退出沿用 `afterSpaceDeparture` 的既有事件，不重复记录。

## 11. 回滚策略

- 代码：回滚本阶段提交即可；`kind` 列可保留（旧代码不读），或按 §6 删除。
- 数据：离职是不可逆的用户操作，但只删除成员关系与个人在该空间的私有行，Space 内容已移交给
  Space owner，与既有"移除成员"语义一致；需要恢复时按成员关系重新邀请。
- 信号：新增的 `organization.member.left` 只写审计，回滚后不再产生，历史记录保留。

## 12. 与后续阶段的边界

- Phase 2：Policy Engine 与权限快照、部门、角色表、`WorkspaceContext` 的
  `roleIds`/`departmentIds`、骨架表 RLS 的版本门控落地。
- Phase 3：组织级连接器与 Secret Broker（离职时撤销组织级授权连接）。
- 电商写操作与客服自动发送在 Phase 1/2 的隔离与授权完成之前不开发（文档 §25）。

# ADR：企业身份与角色模板（V11 D1 / D2）

- **状态**：Proposed
- **日期**：2026-12-01
- **基线**：`a5ecab562`
- **范围**：V11 企业管理的身份认证与权限模板

## D1 SAML 2.0 与企业身份认证

### 当前实现（实测）

| 项 | 现状 | 位置 |
|---|---|---|
| OIDC 登录 | 已实现：discovery、授权 URL、nonce 校验、id token 校验、subject 绑定 | `packages/auth/src/oidc.ts:11-261` |
| SAML | **不存在** | — |
| SCIM 2.0 | 已实现用户同步与组→角色映射 | `packages/auth/src/directory.ts:31-174`、`directory-groups.ts:30-144` |
| 账号停用 | SCIM/运维停用会清理 session 与访问能力 | `apps/api/src/account/account-status.ts:26-121` |

### 决策

采用统一 Identity Provider Adapter，SAML 与 OIDC 只是两个实现；SAML 只做身份认证，不直接授予任何 Ella 内部权限。

- 新增 `EnterpriseIdentityProvider`：`spaceId`、`providerType`（`SAML`/`OIDC`）、`issuer`、`entityId?`、`metadataUrl?`、`certificateRef?`、`enabled`、`enforced`、时间戳。
- 敏感材料（私钥、客户端密钥、证书材料）只通过现有 Secret 体系引用，不进入普通 JSON 配置。
- 不长期存储 SAML Assertion。
- 登录后统一走「外部身份 → 现有 User → Workspace Membership → 现有 Session」。

### 安全要求

必须验证签名、有效期、Audience、Destination、InResponseTo；必须防重放与 XML Signature Wrapping；限制允许算法；外部身份映射冲突时拒绝；登录与绑定写审计。**严禁仅凭 Assertion 中的邮箱自动授予管理员**。

### 数据模型 / 迁移

纯增量表 + RLS 注册；无列变更。迁移 previous-release-safe。

### 测试

`rule` SAML 错误签名拒绝；`rule` 过期 Assertion 拒绝；`rule` 重复 Assertion 拒绝；`rule` 非成员无法登入企业空间；`rule` 禁用 SSO 后按策略恢复；`rule` 企业 SSO 不影响个人登录。OIDC 现有测试回归。

### 阻塞关系

Task 3（SSO 实现）依赖本决策；不阻塞 V11 其它任务。

## D2 企业角色模板与自定义角色

### 当前实现（实测）

- 系统角色 `owner/admin/member/guest` 及权限列表：`packages/core/src/authorization/roles.ts:3-99`。
- 自定义角色、部门、角色权限、成员角色关联：`AuthorizationRole`、`AuthorizationRolePermission`、`AuthorizationMemberRole`、`AuthorizationDepartment`（`schema.prisma:669-781`）。
- 权限 key 为受控枚举 `AuthorizationPermissionKeySchema`，自定义角色不能授予 owner-only 与平台权限（`authorization.ts:64-65`）。

### 决策

**不新建角色实体**。现有 `AuthorizationRole` 已能表达自定义角色与权限集合；本决策只补「模板」层。

- 模板 = 一组权限 key 的命名集合（Owner / Admin / Security Admin / Developer / Operator / Analyst / Billing Admin / Member / Viewer），不落库为第二套权限来源。
- 创建自定义角色时从模板复制权限，之后独立演进；**模板更新不得静默扩大已存在的企业角色权限**。
- 权限只能从现有 Permission Catalog 选择，不接受前端自由提交任意字符串。

### 安全规则

最后一个 Owner 不可删除；普通管理员不可移除 Owner；修改自身权限需额外限制；角色权限变更审计；权限变更后后续请求与 Worker 执行按现有授权策略重新校验；Marketplace 安装角色不得获得额外权限。

### 测试

`rule` 模板映射正确；`rule` 跨 Space 不可访问角色；`rule` 不能删除最后一个 Owner（负向）；`rule` 权限变更审计落库；`rule` 现有权限与 RLS 测试回归。

### 阻塞关系

阻塞 V11 Task 4（角色模板 UI 与 API）。

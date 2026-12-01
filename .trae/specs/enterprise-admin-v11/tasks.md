# Enterprise Admin / Billing / SSO / Operations V11 - Implementation Plan

> 状态说明：V11.0 审计已完成（见 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/enterprise-admin-v11/spec.md)）。结论：RBAC、SCIM 2.0（含组同步）、OIDC SSO、成员停用与会话撤销、用量幂等记录、Stripe 账单、append-only 审计、平台管理权限与健康端点均已存在，V11 只补 10 个缺口（G1–G10），不重建权限引擎、审计或队列。
> 未提交的 V7/V9/V10 改动与无关 BEUI/UI 改动保持不动，不混入本次工作。

## Task 0: V11.0 企业模型 / 权限 / 计量 / 审计 / 监控审计
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - 审计 `packages/db/prisma/schema.prisma`、`packages/core/src/authorization`、`packages/contracts/src/{authorization,admin}`、`packages/db/src/{authorization,account,billing}`、`packages/auth/src`、`apps/api/src/{routes,app,http,billing,account}`、`apps/worker/src`、`packages/adapter-kit/src/{background-jobs,payments}.ts`、`apps/web/src/pages/settings`。
  - 已存在能力与缺口 G1–G10 已写入 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/enterprise-admin-v11/spec.md)。
  - 关键结论：OIDC 已实现（issuer/audience/nonce/expiry），**无 SAML**；SCIM 2.0 已挂载并含组→角色同步；停用成员经 `deactivateAccount` 撤销会话与设备；`UsageRecord` 以 `callId @unique` + `skipDuplicates` 幂等；`BillingAuditEvent.amountMicros` 与 `ModelCreditLot` 已是 micros，但 `Payment.amount`/`SpendingLimit.amount` 是 `Int`；`AuditEvent` append-only；运维只有 `/health` 与 `/internal/health`，无队列/告警 API。
- **Acceptance Criteria Addressed**: AC-1 ~ AC-8（现状确认部分）

## Task 1: V11.1 企业概览聚合
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 新增只读 RPC `organization.overview`：按 `organizationId` 聚合成员数、活跃成员、Agent 数、Agent/Workflow 运行量、知识文档数、渠道消息量、Token/模型用量（`UsageRecord`）、费用、失败率、健康状态。
  - 每个指标带 `source` 标注；无数据源的指标返回 `unavailable`，不返回 0。
  - 查询走 RLS 与组织授权，不跨组织。
- **Acceptance Criteria Addressed**: AC-1, NFR-2
- **Test Requirements**:
  - `rule` TR-1.1: 指标可由独立构造的 fixture 手算核对。
  - `rule` TR-1.2: 跨组织不可见（PostgreSQL 负向）。
  - `rule` TR-1.3: 缺失数据源返回 `unavailable`，不返回 0。
- **Notes**: Agent/Workflow/渠道指标在对应系统未落地时返回 `unavailable`。

## Task 2: V11.1 组织与成员管理
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 补 RPC：成员邀请与过期、加入与退出、禁用成员、角色分配、Space 分配、成员活动记录。
  - 离职处理编排：禁用账号（复用 `deactivateAccount`）→ 列出其创建的 Agent / Workflow / 资源 → 撤销或提示重新分配连接授权；不删除审计记录。
  - 所有成员变更写审计。
- **Acceptance Criteria Addressed**: AC-1, AC-3
- **Test Requirements**:
  - `rule` TR-2.1: 禁用成员后不能新建会话或执行（负向）。
  - `rule` TR-2.2: 离职流程不删除审计记录（负向断言）。
  - `rule` TR-2.3: 跨组织成员操作被拒（RLS 负向）。
- **Notes**: 不新增成员模型；复用 `Member` / `Invitation` / `SpaceMember`。

## Task 3: V11.2 角色模板与权限
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2
- **Blocked By**: OQ-2 未决（内置模板 vs 文档示例）
- **Description**:
  - 新增 9 个企业角色模板常量（`OWNER`/`ADMIN`/`SECURITY_ADMIN`/`BILLING_ADMIN`/`AGENT_MANAGER`/`KNOWLEDGE_MANAGER`/`WORKFLOW_MANAGER`/`AUDITOR`/`MEMBER`），映射到现有 `AuthorizationPermission` key；仅作默认模板，最终授权仍由现有权限系统判断。
  - 提供一次性「应用模板」到组织自定义角色的能力（幂等，写审计）。
  - 不修改 `resolveAuthorizationContext` / `buildAuthorizationSubject` 的决策语义。
- **Acceptance Criteria Addressed**: AC-1
- **Test Requirements**:
  - `rule` TR-3.1: 角色权限矩阵用独立手写 fixture 断言（不反向用实现生成期望值）。
  - `rule` TR-3.2: 重复应用模板不产生重复角色（幂等）。
  - `rule` TR-3.3: 模板不能授予超出该角色声明的权限（负向）。
- **Notes**: 不新建第二套权限引擎。

## Task 4: V11.3 按组织的 SSO 配置与策略
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Blocked By**: OQ-1 未决（SAML 是否首期）
- **Description**:
  - 新增 `OrganizationSsoConfig`（`organizationId` 唯一、`protocol`、`issuer`、`clientId`、`scopes`、`domainAllowlist`、`enforceSso`、`status`、`updatedBy`、`updatedAt`），`secrets` 经 Secret Broker 引用，不存明文。
  - 复用 `packages/auth/src/oidc.ts` 的 discovery / nonce / id_token 校验；把部署级配置改为可按组织解析。
  - 登录域名限制与强制 SSO 策略在登录路径生效；登录失败写审计。
  - SAML 若纳入首期（OQ-1），新增独立解析器并强制校验签名、Issuer、Audience、Expiration、Assertion 约束。
- **Acceptance Criteria Addressed**: AC-2, NFR-6
- **Test Requirements**:
  - `rule` TR-4.1: 伪造签名 / 过期 assertion / 错误 audience / 重放 nonce 四类负向用例全部被拒。
  - `rule` TR-4.2: 开启 `enforceSso` 后密码登录被拒（负向）。
  - `rule` TR-4.3: 非允许域名的登录被拒。
  - `rule` TR-4.4: SSO 配置读写不返回 client secret 明文。
- **Notes**: 不自行接受未签名或未验证的身份声明。

## Task 5: V11.4 SCIM 幂等、审计与执行阻断
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - 复用 `directory.ts` / `directory-groups.ts`；补齐幂等测试（重复 POST/PUT/PATCH 与重复组同步）。
  - 禁用用户触发 `settleDirectoryChange()` → 会话撤销 + 权限失效 + 后续执行阻断；写审计。
  - 属性映射与组映射的失败要显式报错，不静默丢弃。
- **Acceptance Criteria Addressed**: AC-3
- **Test Requirements**:
  - `rule` TR-5.1: 同一 SCIM 请求重复提交只产生一次变更（幂等）。
  - `rule` TR-5.2: 禁用后新 Run 被阻断（负向）。
  - `rule` TR-5.3: 组同步产生/撤销角色授予且写审计。
- **Notes**: 不新增 SCIM 实现，`@better-auth/scim` 保持唯一入口。

## Task 6: V11.5 Usage Event 与 Metering 版本
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - `UsageRecord` additive 增加 `meteringRuleVersion String?`；`quantity` 语义统一为 micros 整数。
  - 保证事件幂等（沿用 `callId @unique` + `skipDuplicates`），可追溯到 Run / Task / Bot / Provider / Model。
  - 支持延迟到达补算（按 `callId` 更新而非新增）与账期归档（只读查询按账期窗口）。
- **Acceptance Criteria Addressed**: AC-4, NFR-3, NFR-4
- **Test Requirements**:
  - `rule` TR-6.1: 重复上报同一事件只落一条记录。
  - `rule` TR-6.2: 延迟到达的成本更新同一记录，不新增。
  - `rule` TR-6.3: 累计金额无浮点误差（用整数 micros 断言）。
- **Notes**: 迁移 additive；不新增第二套计量管线。

## Task 7: V11.6 Billing Ledger 与账单调整
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 6
- **Blocked By**: OQ-3 / OQ-5 未决（金额精度迁移、发票来源）
- **Description**:
  - 新增账本明细模型（`organizationId`、账期、`usageRecordId` 引用、`amountMicros BigInt`、规则版本）与调整/退款记录（`reason`、`actorUserId`、`amountMicros`、`createdAt`），不可直接改历史用量事件。
  - 发票按 OQ-5 决定自建或镜像支付提供方对象。
  - 金额统一 micros；`Payment.amount` / `SpendingLimit.amount` 的迁移按 OQ-3 分阶段（additive + backfill + 双读）。
  - 所有调整写审计。
- **Acceptance Criteria Addressed**: AC-5, NFR-5
- **Test Requirements**:
  - `rule` TR-7.1: 账单合计 = 用量明细 + 调整 + 退款，由 fixture 手算核对。
  - `rule` TR-7.2: 直接修改历史用量事件被拒（负向）。
  - `rule` TR-7.3: 每次调整产生审计记录，且可追溯操作者。
  - `rule` TR-7.4: 迁移前后金额一致（backfill 校验）。
- **Notes**: 迁移 previous-release-safe；删除列用 `-- deferred`。

## Task 8: V11.7 Quota / Budget 并发与耗尽行为
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 6
- **Description**:
  - 复用 `SpendingLimit` / `ModelCreditLot`；补齐 Workspace / 用户 / Agent / Workflow / 单次 Run / 模型上限与告警阈值。
  - 并发扣减用数据库原子操作（条件更新或事务），禁止先读后写。
  - 耗尽行为显式配置：阻断 / 降级 / 等待 / 审批；默认阻断并返回明确错误码。
- **Acceptance Criteria Addressed**: AC-6
- **Test Requirements**:
  - `rule` TR-8.1: 并发扣减不超卖（PostgreSQL 并发测试）。
  - `rule` TR-8.2: 额度耗尽按配置行为执行，不静默放行。
  - `rule` TR-8.3: 告警阈值触发一次，不重复轰炸。
- **Notes**: 不新增第二套配额系统。

## Task 9: V11.8 审计中心与脱敏
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 2, Task 3
- **Description**:
  - 扩展审计查询：登录与认证、成员权限变化、Agent 发布、Workflow 发布、Connector 授权、Secret 轮换、高风险 Tool 调用、人工审批、数据导出、计费变更、管理员操作。
  - 按查看者权限做字段级脱敏；受控导出写审计。
  - 保持 `AuditEvent` append-only：普通管理员无修改路径。
- **Acceptance Criteria Addressed**: AC-1, AC-7, NFR-5
- **Test Requirements**:
  - `rule` TR-9.1: 低权限查看者看不到敏感字段（负向）。
  - `rule` TR-9.2: 导出产生审计记录。
  - `rule` TR-9.3: 无修改/删除审计记录的 API 路径（负向断言）。
- **Notes**: 复用现有 `AuditLog` 页面，不新建审计存储。

## Task 10: V11.9 运维中心与告警
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 1, Task 9
- **Blocked By**: OQ-4 未决（是否允许重放外部副作用任务）
- **Description**:
  - 新增只读运维 RPC：Task/Run/Attempt 状态、Worker 健康、队列积压、失败与超时任务、Agent 运行时延、Tool 调用成功率、Connector 健康。
  - 故障处理：查看失败任务、安全重试、取消任务、重新授权、Trace 跳转；错误详情脱敏。
  - 重试严格受限：外部副作用只在原幂等键保护下重试；默认禁止任意重放（OQ-4）。
  - 告警：队列积压、Worker 离线、错误率、Provider 不可用、费用异常、配额接近上限、Connector 授权过期、Webhook 失败、Workflow 长时间等待审批。
- **Acceptance Criteria Addressed**: AC-8, NFR-6
- **Test Requirements**:
  - `rule` TR-10.1: 运维响应不含 Secret 或他人对话内容（负向）。
  - `rule` TR-10.2: 无权限管理员不能重放外部副作用任务（负向）。
  - `rule` TR-10.3: 告警在阈值跨越时触发一次，恢复后复位。
  - `rule` TR-10.4: Worker 离线与队列积压可由独立 fixture 构造并断言。
- **Notes**: 复用 `BackgroundJob` 与 Worker health 文件，不新增监控管线。

## Task 11: V11.10 企业后台集成与前端
- **Status**: `pending`
- **Priority**: low
- **Depends On**: Task 1–10
- **Description**:
  - 按文档 §10 导航结构扩展企业后台：企业概览、组织管理（企业信息/成员/组织结构/邀请）、权限与安全（角色权限/SSO/SCIM/安全策略）、Agent/知识/工作流/渠道/集成管理入口、用量与计费（概览/账单/订阅/预算）、审计中心、运维中心。
  - Web / Desktop / Mobile 共用 contracts 与 API；文案最小化；无裸 ID 上屏；复用 `SectionHeading` / `FieldGroup` / `OptionSelect`。
- **Acceptance Criteria Addressed**: 全部 UI 相关
- **Test Requirements**:
  - `rule` TR-11.1: 新增屏幕有 web 测试覆盖打开路径。
  - `rule` TR-11.2: 截图经 `ux-declutter` 复核。
  - `rule` TR-11.3: 页面不渲染凭证或明文 Secret（负向）。
- **Notes**: 每个 UI 改动需 CI E2E 截图；不在 feature PR 里运行 `intl:extract`。

## Task 12: 端到端与安全测试
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2–10
- **Description**:
  - 覆盖文档 §11：角色权限矩阵、企业成员隔离、SSO 登录与失败、SCIM 幂等、成员禁用后会话撤销、用量重复上报、账单计算精度、账单调整审计、Quota 并发扣减、审计脱敏、管理员越权、Worker 监控与告警。
- **Acceptance Criteria Addressed**: AC-1 ~ AC-8
- **Test Requirements**:
  - `rule` TR-12.1: 管理员越权与企业隔离负向用例全部被拒。
  - `rule` TR-12.2: 金额与用量精度用整数 micros 断言，无浮点容差。
  - `rule` TR-12.3: `pnpm checks` 全绿。
- **Notes**: e2e 交 CI；不跑桌面 e2e。

## 依赖与阻塞汇总
- **OQ-1** 阻塞 Task 4（SAML 是否首期）。
- **OQ-2** 阻塞 Task 3（角色模板形态）。
- **OQ-3 / OQ-5** 阻塞 Task 7（金额精度迁移与发票来源）。
- **OQ-4** 阻塞 Task 10（是否允许重放外部副作用）。
- 主线：Task 1 → 2 → 3 → 4/5/6 可并行 → 7 → 8 → 9 → 10 → 11；Task 12 收尾。

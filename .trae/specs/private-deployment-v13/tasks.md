# Private Deployment / Open Platform V13 - Implementation Plan

> 状态说明：V13.0 审计已完成（见 [spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/private-deployment-v13/spec.md) 的 Background & Context）。审计结论：Docker Compose 编排、镜像校验、部署健康检查、主机加固、备份演练、Postgres 升级校验、`ObjectStorage`（S3 + Azure Blob）、`openai-compatible` 自定义端点、oRPC 契约与入站 Webhook 均已存在；V13 只补 10 个真实缺口 G1–G10，不重建上述资产。
> 未提交的 V7/V9/V10/V11/V12 改动与无关工作树改动保持不动，不混入本次工作。

## Task 0: V13.0 部署依赖与运行架构审计
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - 审计 `infra/compose/*`（40+ 脚本与 Compose 文件）、`infra/systemd/*`、`infra/updater/*`、`apps/api/src/env.ts`、`apps/api/src/http/health.ts`、`packages/adapter-kit/src/interfaces.ts` 的 `ObjectStorage`、`packages/adapters/src/storage/*`、`packages/adapters/src/providers/object-storage/{s3,azure-blob}`、`packages/adapters/src/models/*`、`packages/contracts/src/rpc/app-contract.ts`、`apps/api/src/app/mount-http.ts`、`apps/api/src/webhooks/webhook.ts`、`apps/api/src/rpc-errors.ts`、`docs/self-host-*.md`。
  - 缺口 G1–G10 已写入 spec 的「缺口」表；已有能力以表格固化为复用基线。
  - 关键结论：无 Kubernetes/Helm 清单；配置校验只覆盖 API；迁移互斥未证明；无出站 Webhook 订阅、无版本化 Open API 与 SDK；`ObjectStorage` 缺预签名与 MIME 校验；能力描述无显式 UNKNOWN；无分布式追踪；无开发者平台。
- **Acceptance Criteria Addressed**: AC-1 ~ AC-9（现状确认部分）

## Task 1: DeploymentConfig Schema 与启动前检查（G1）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 在 `packages/contracts` 定义 `DeploymentConfig` 契约（app / database / storage / queue / auth / observability），带 `configVersion`。
  - 新增启动前检查脚本，覆盖所有组件而非仅 API；缺失或非法项一次性列出并以非零码退出。
  - 配置分级与覆盖顺序写入文档：平台默认 → 部署环境 → Workspace → 用户 → Agent 行为。
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule` TR-1.1: 缺少必填项时检查脚本非零退出并列出全部缺失项（不是只报第一个）。
  - `rule` TR-1.2: 非法值（URL 格式、协议枚举）被拒并给出字段路径。
  - `rule` TR-1.3: `DeploymentConfig` 不含 Secret Value 字段（负向断言）。
- **Notes**: 复用 `loadEnv` 语义，不新写第二套环境解析。

## Task 2: Kubernetes 清单与部署拓扑（G2）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 1
- **Description**:
  - 在 `infra/k8s/` 提供最小清单：API / Worker / Web 的 Deployment、Service、PVC、ConfigMap、Secret 引用、readiness/liveness。
  - 拓扑文档说明网络访问方向、服务依赖、持久化、扩缩容与故障恢复；不新增服务边界。
- **Acceptance Criteria Addressed**: AC-1, AC-9
- **Test Requirements**:
  - `rule` TR-2.1: 清单通过 `kubectl apply --dry-run=client` 等价的静态校验（离线可跑）。
  - `rule` TR-2.2: readiness 与 liveness 指向真实存在的健康端点。
  - `rule` TR-2.3: 清单中没有明文 Secret（负向）。
- **Notes**: OQ-1 决定原始清单还是 Helm；默认原始清单。

## Task 3: 受控迁移与备份恢复（G3）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 迁移只经单一入口执行并持有迁移锁；多实例启动时不得并发迁移。
  - 升级前强制备份；失败时给出前向修复方案与回滚边界；与既有 `upgrade-postgres.sh` 校验流程衔接。
  - 定义并记录 RPO/RTO 与演练步骤。
- **Acceptance Criteria Addressed**: AC-3, AC-4
- **Test Requirements**:
  - `rule` TR-3.1: 两个进程同时尝试迁移，只有一个执行，另一个等待或退出（负向并发测试）。
  - `rule` TR-3.2: 未备份时迁移入口拒绝执行。
  - `rule` TR-3.3: 备份演练脚本可重复执行且产出校验记录。
- **Notes**: 遵守 previous-release-safe 迁移约束，删列首行 `-- deferred`。

## Task 4: ObjectStorage 扩展（G7）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 0
- **Description**:
  - 在 `ObjectStorage` 契约上补预签名临时访问、文件大小上限、MIME 校验、生命周期与删除策略、访问审计。
  - 私有对象默认不可公开读；临时 URL 有明确有效期且可撤销。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-4.1: 超出大小上限的上传被拒且不留残片。
  - `rule` TR-4.2: MIME 与内容不匹配被拒（用魔数校验，不信扩展名）。
  - `rule` TR-4.3: 预签名 URL 过期后不可访问（负向）。
  - `rule` TR-4.4: 两个存储实现（S3 / Azure Blob）通过同一契约测试套件。
- **Notes**: 契约测试放共享位置，两个 provider 各自实现，不复制用例。

## Task 5: 模型 Provider 能力三态（G8）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 0
- **Description**:
  - 能力描述引入显式 `UNKNOWN`，覆盖 chat / streaming / tool calling / structured output / image / audio / video / context window / reasoning。
  - 未声明即 UNKNOWN；UNKNOWN 在需要该能力的功能上 fail closed 并说明原因，不因接口相似假设兼容。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-5.1: 未声明 tool calling 的 provider 不会收到工具定义（负向）。
  - `rule` TR-5.2: 未声明 structured output 时调用被拒绝并给出 UNKNOWN 原因。
  - `rule` TR-5.3: 已声明能力的行为与现状一致（回归）。
- **Notes**: 不改动现有 provider 注册表结构，只补能力语义。

## Task 6: 版本化 Open API 与 API Key（G5）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 在现有 oRPC 契约上提供版本前缀入口；统一限流、幂等键、游标分页、稳定错误码与 Request ID。
  - API Key 具备最小 Scope、可撤销、可轮换；授权复用现有策略判定。
- **Acceptance Criteria Addressed**: AC-6
- **Test Requirements**:
  - `rule` TR-6.1: 无 Scope 的 Key 调用被拒（负向）。
  - `rule` TR-6.2: 撤销后的 Key 立即失效（负向）。
  - `rule` TR-6.3: 同一幂等键重复请求返回同一结果且不重复产生副作用。
  - `rule` TR-6.4: 不存在绕过现有权限判定的旁路接口（负向断言）。
- **Notes**: OQ-2/OQ-3 决定前缀形态与 Key 模型。

## Task 7: TypeScript SDK（G6）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 6
- **Description**:
  - 新包复用 `@ella/contracts` 类型；统一错误处理、超时、重试与请求追踪。
  - 客户端不打包任何服务端 Secret 或管理员凭证。
- **Acceptance Criteria Addressed**: AC-7
- **Test Requirements**:
  - `rule` TR-7.1: 构建产物中不含服务端 Secret 或私钥（负向扫描）。
  - `rule` TR-7.2: 超时与重试行为可确定性复现。
  - `rule` TR-7.3: 错误对象携带稳定错误码与 Request ID。
- **Notes**: 仅 TypeScript 首期；不新增第二套类型定义。

## Task 8: 出站 Webhook 平台（G4）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 6
- **Description**:
  - 订阅管理、HMAC 签名、事件 ID、时间戳防重放、重试与退避、失败记录、Secret 轮换。
  - 事件源：Run 开始/完成/失败、Workflow 完成、审批请求/完成、知识同步、连接器健康变化、用量阈值。
  - 投递幂等；出站目标复用现有 SSRF 防护。
- **Acceptance Criteria Addressed**: AC-8
- **Test Requirements**:
  - `rule` TR-8.1: 签名错误 / 时间戳过期 / 重放请求全部被拒（负向）。
  - `rule` TR-8.2: 同一事件重复投递只产生一次业务效果。
  - `rule` TR-8.3: 指向内网或元数据地址的目标被拒。
  - `rule` TR-8.4: 投递失败进入可查询的失败记录并按退避重试。
- **Notes**: 不新建队列，复用现有 Worker 与备份任务机制。

## Task 9: 开发者平台（G10）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 8
- **Description**:
  - Manifest 校验、本地调试、测试环境、兼容性检查；与 V12 共用同一 Package 与发布机制。
- **Acceptance Criteria Addressed**: AC-1, AC-6
- **Test Requirements**:
  - `rule` TR-9.1: 非法 Manifest 在提交前被拒并给出字段级原因。
  - `rule` TR-9.2: 不存在第二套 Package 发布路径（负向断言）。
- **Notes**: 与 V12 Task 2 共用，不重复实现。

## Task 10: 可观测性补强（G9）
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 1, Task 2
- **Description**:
  - 结构化日志、Metrics、队列与 Worker 监控、数据库连接池、Provider 延迟与错误率；允许接入企业自有监控。
  - 敏感数据脱敏；分布式追踪按现有 provider-neutral 接口接入，缺失时显式降级。
- **Acceptance Criteria Addressed**: AC-9
- **Test Requirements**:
  - `rule` TR-10.1: 日志与指标中不出现 Token、连接串、Secret（负向）。
  - `rule` TR-10.2: 健康 / 就绪 / 存活三类检查语义不同且可区分。
  - `rule` TR-10.3: 追踪未配置时系统正常运行并显式标注未启用。

## 依赖图

```
Task 0 (已完成)
  ├─→ Task 1 配置 Schema
  │     ├─→ Task 2 K8s 清单 ─┐
  │     ├─→ Task 3 迁移/备份  │
  │     └─→ Task 6 Open API ──┼─→ Task 7 SDK
  │                            └─→ Task 8 Webhook ─→ Task 9 开发者平台
  ├─→ Task 4 存储扩展
  └─→ Task 5 模型能力三态
                          Task 10 可观测性（依赖 1、2）
```

## 与其它模块的边界
- **V12**：Task 9 复用 V12 的 Package 发布机制，不新建发布路径。
- **V10**：连接器健康事件是 Task 8 的事件源之一。
- **V11**：用量阈值事件来自 V11 的计量与预算；运维中心与 Task 10 共享指标来源。
- **V6**：Workflow 完成事件是 Task 8 的事件源之一。

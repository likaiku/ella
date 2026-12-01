# Private Deployment / Open Platform V13 - Product Requirements Document

## Overview
- **Summary**: 把 Ella 从 SaaS 产品扩展为支持私有化 / 混合部署与开发者扩展的平台：部署配置 Schema 与启动前检查、容器与编排规范、受控迁移与备份恢复、自有对象存储与模型 Provider、版本化 Open API、TypeScript SDK、出站 Webhook 平台、开发者平台，以及监控 / 升级 / 安全 / 灾备基线。
- **Purpose**: 让企业能在自有基础设施上稳定运行 Ella，并让开发者在现有权限与运行链路上扩展它。
- **Target Users**: 企业运维与平台团队；连接器 / 插件开发者；需要在私有网络内接入自有模型与存储的企业。

## Goals
- 从干净环境可按文档完成部署，配置错误在启动前暴露。
- 迁移只有一个受控入口，多实例不会并发执行迁移。
- 企业可使用自己的对象存储与模型 Provider，未知能力显式标记而非假设兼容。
- Open API 复用现有权限体系，不建立绕过授权的旁路。
- SDK 不在客户端打包服务端凭证。
- 出站 Webhook 具备签名、幂等、重试与失败记录。
- 私有化部署具备可演练的备份恢复与升级边界。

## Non-Goals
- 不改变 Ella 核心领域模型与 Agent Runtime 的基本执行路径。
- 不为部署而制造新的服务边界；部署拓扑按仓库实际服务拆分。
- 不新建第二套权限、Secret Broker、队列或包发布机制（与 V12 Marketplace 对接）。
- 不在本规格内决定托管版定价或商业条款。

## Background & Context

### 已有能力（审计结论）

| 能力 | 位置 | 状态 |
|---|---|---|
| Docker Compose 生产编排 | `infra/compose/docker-compose.prod.yml`、`docker-compose.images.yml`、`docker-compose.topology.yml` | 已有 |
| 镜像构建与发布校验 | `infra/compose/Dockerfile`、`publish-image.smoke.sh`、`check-image.sh` | 已有 |
| 部署入口与滚动健康检查 | `infra/compose/deploy-main.sh`（失败摘除容器） | 已有 |
| 主机加固与防火墙 | `harden-host.sh`、`firewall-change.sh`、`check-host.sh`、`restrict-computer-egress.sh` | 已有 |
| 备份与演练 | `backup-prod.sh`、`backup-drill.sh`、`pitr.sh`、`pitr-agent.sh`、systemd timer | 已有 |
| Postgres 升级校验 | `upgrade-postgres.sh`（dump/restore 后比对权限、策略、序列、行数，不一致拒绝切换） | 已有 |
| 运行时配置加载 | `apps/api/src/env.ts` 的 `loadEnv`（缺失关键项抛错） | 已有，仅覆盖 API |
| 健康检查 | `apps/api/src/http/health.ts`，由 `mount-http.ts` 挂载 | 已有 |
| 对象存储抽象 | `packages/adapter-kit/src/interfaces.ts` 的 `ObjectStorage`；S3 与 Azure Blob 实现 | 已有 |
| 自有模型端点 | `openai-compatible` 支持自定义 `baseUrl` 与 `allowPrivateEndpoint` | 已有 |
| 能力声明 | 连接级 `acceptsImages`/`reasoning`/`contextWindow`/`maxTokens`/`thinkingLevel`；未声明不假设支持 | 已有 |
| 公共 RPC | oRPC 契约 `packages/contracts/src/rpc/app-contract.ts`，挂载 `/rpc/*` | 已有 |
| 入站 Webhook | `apps/api/src/webhooks/webhook.ts`（`/api/v1/bots/:botId/webhook`，bearer + idempotency） | 已有 |
| 错误模型 | `apps/api/src/rpc-errors.ts`（稳定错误码） | 已有 |
| 自托管文档 | `docs/self-host-*.md` 系列、`docs/deployment/`、`docs/enterprise/` | 已有 |

### 缺口

| ID | 缺口 | 影响 |
|---|---|---|
| G1 | 无统一 `DeploymentConfig` Schema 与跨组件启动前检查；只有 API 侧 `loadEnv` | 配置错误在运行期才暴露（验收 AC-2 不满足） |
| G2 | 无 Kubernetes / Helm 清单，只有 Compose + systemd | 企业级编排需要自建 |
| G3 | 迁移入口未证明多实例互斥（无迁移锁） | 多副本同时启动可能并发迁移 |
| G4 | 无出站 Webhook 订阅平台（只有入站 webhook 与内部 realtime） | 企业无法订阅 Run / Workflow / 审批事件 |
| G5 | 无版本化 Open API、API Key、统一限流 / 幂等 / 分页契约 | 外部集成只能复用会话凭证 |
| G6 | 无 SDK 包 | 开发者需手写调用 |
| G7 | `ObjectStorage` 无预签名临时访问、MIME 校验、生命周期、访问审计 | 私有对象分发与合规缺口 |
| G8 | 能力描述是连接级布尔集合，无显式 UNKNOWN 三态 | 「接口格式相似即完全兼容」的风险仍在个别路径 |
| G9 | 无分布式追踪；监控文档存在但未与部署清单绑定 | 私有化排障依赖日志 |
| G10 | 无开发者平台（Manifest 校验 / 本地调试 / 测试环境） | V12 发布流程缺上游工具 |

## Functional Requirements

- **FR-1 部署配置 Schema**：定义 `DeploymentConfig` 契约，覆盖 app / database / storage / queue / auth / observability；提供启动前检查脚本，缺失或非法即失败退出；配置带版本号，变更写审计。
- **FR-2 配置分级**：平台默认 → 部署环境 → Workspace → 用户 → Agent 行为，覆盖顺序与优先级显式定义；Secret Value 不得进入普通配置、Agent Revision 或日志。
- **FR-3 编排规范**：在现有 Compose 基础上补齐 Kubernetes 清单（Deployment / Service / PVC / ConfigMap / Secret 引用 / readiness / liveness），拓扑说明网络方向、依赖、持久化、扩缩容与故障恢复。
- **FR-4 受控迁移**：迁移只经单一入口执行，带迁移锁；升级前备份；失败给出前向修复与回滚边界；遵守「上一版本代码在迁移后仍可运行」的既有约束。
- **FR-5 备份与灾备**：明确数据库、对象存储、配置的备份；Secret 由受控密钥机制单独备份；定义 RPO/RTO 与演练记录；不得把普通数据库备份等同于完整灾备。
- **FR-6 存储扩展**：在 `ObjectStorage` 上补预签名临时访问、文件大小限制、MIME 校验、生命周期与删除策略、访问审计；私有对象默认不可公开读。
- **FR-7 模型 Provider 扩展**：企业模型网关 / 私有部署 / 兼容端点均经现有 provider 契约接入；能力描述支持显式 UNKNOWN；不因接口相似假设工具调用或结构化输出可用。
- **FR-8 Open API**：版本化路径、认证（API Key 或会话）、授权复用现有策略、统一限流与幂等键、游标分页、稳定错误码与 Request ID、弃用策略。
- **FR-9 SDK**：TypeScript SDK 复用 `@ella/contracts` 类型；统一错误处理、超时、重试、请求追踪；不得在客户端包含服务端 Secret。
- **FR-10 Webhook 平台**：订阅管理、HMAC 签名、事件 ID、时间戳防重放、重试与退避、失败记录、Secret 轮换；投递幂等。
- **FR-11 开发者平台**：Manifest 校验、本地调试、测试环境、兼容性检查，与 V12 发布流程共用同一 Package 机制。
- **FR-12 可观测性**：结构化日志、Metrics、健康 / 就绪 / 存活检查、队列与 Worker 监控、连接池与 Provider 延迟错误率；允许接入企业自有监控；敏感数据脱敏。

## Non-Functional Requirements
- **NFR-1 Reuse**：不新增第二套权限、Secret Broker、队列或包发布机制。
- **NFR-2 Fail fast**：配置、迁移锁、Provider 能力缺失均在启动或调用前显式失败。
- **NFR-3 Isolation**：部署级与 Space 级隔离不被运维入口绕过。
- **NFR-4 Secrets**：Token、私钥、连接串不出现在配置接口、日志、SDK 或 Webhook 载荷。
- **NFR-5 Compatibility**：迁移 additive、previous-release-safe；删列首行 `-- deferred`。
- **NFR-6 Portability**：不绑定单一云厂商；存储与模型均为 provider-neutral 接口。

## Constraints
- 部署拓扑按仓库实际服务拆分（Web / API / Worker / PostgreSQL / 对象存储 / 沙箱 / 可选模型网关），不新造服务边界。
- 格式化用 Biome；`pnpm checks` 必须通过。
- 不触碰无关工作树改动；每个模块独立提交。

## Open Questions
- **OQ-1**：Kubernetes 清单位于 `infra/k8s/`，还是作为 Helm chart 发布？默认原始清单 + 文档，避免维护两套模板。
- **OQ-2**：Open API 是在现有 `/rpc/*` 之上加版本前缀，还是另建 REST 子集？默认复用 oRPC 契约并加 `/api/v1/rpc` 前缀，不重写契约。
- **OQ-3**：API Key 作为新模型，还是复用现有 Bot Webhook bearer？需确认长期凭证的撤销与轮换路径。
- **OQ-4**：出站 Webhook 与 V12 / V10 的事件源共用一套事件目录，还是各自发布？默认共用。
- **OQ-5**：RPO/RTO 目标由产品给出还是由企业自定义？默认给出参考值并允许覆盖。

## Acceptance Criteria
- **AC-1** 从干净环境按文档完成部署。
- **AC-2** 配置错误在启动前被发现并给出可读原因。
- **AC-3** 数据库迁移具备受控执行机制，多实例不并发迁移。
- **AC-4** 备份与恢复经过实际演练并有记录。
- **AC-5** 企业可使用自有对象存储与模型 Provider，未知能力显式降级。
- **AC-6** Open API 遵循现有授权体系，无绕过接口。
- **AC-7** SDK 不泄露服务端凭证。
- **AC-8** Webhook 签名、防重放与重试通过测试。
- **AC-9** 私有化部署具备监控、升级与灾备说明。

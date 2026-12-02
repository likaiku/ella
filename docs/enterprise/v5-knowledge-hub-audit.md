# Ella V5 E0 — 企业知识空间与权限感知 RAG 现状审计

> 类型：只读源码审计
>
> 基线 Commit：`c42a71af522f2bd37fa5467ee2fe5ce0cd1337bb`
>
> 分支：`main`；本地与 `origin/main` 在该基线一致
>
> 审计日期：2026-11-30
>
> 方法：直接阅读 HEAD 的 Schema、迁移、Repository、Runtime、部署配置与测试；全仓检索用于证明能力缺失。工作区未跟踪的分享目录、清单和疑似 secret 文件不读取、不纳入证据。
>
> 边界：本文不修改 Prisma Model、Migration 或业务代码。建议项均为 PROPOSED，不表示已经实现。关联决策见 [v5-knowledge-hub-adr.md](v5-knowledge-hub-adr.md)。

## 1. 结论摘要

1. **Organization / Space / V3 Authorization：CURRENT**。组织成员、Space 成员、Policy、Run Authorization Snapshot、实时权限与冻结上限取交集、委派权限收窄均已存在。
2. **Memory：CURRENT，但不是企业知识**。`MemoryDocument` / `MemoryRevision` 是 Space 级 Agent Markdown 记忆；内置 search 只是子串匹配，外部 Semantic Memory Provider 检索的是用户/机器人记忆，不具备企业文档、ACL Projection、Chunk 或 Citation 语义。
3. **Artifact / Upload / Storage：CURRENT，可作为显式导入入口**。Base64 RPC 上传、MIME/大小校验、SHA-256、版本族、幂等 nonce、加密本地/对象存储与删除补偿已存在；没有独立 `File` / `Upload` 表，也没有文档正文解析。
4. **Embedding / Vector / pgvector：MISSING**。没有 Embedding Provider、向量字段、向量索引、`CREATE EXTENSION vector`、HNSW/IVFFlat 或 pgvector 运行环境验证。架构文档中的 `MemoryEmbedding` 与 RRF 明确是 PROPOSED。
5. **Search：PARTIAL**。历史消息 PostgreSQL FTS 在排序和 LIMIT 前过滤可见范围，可作为 Hybrid Retrieval 的局部参考；它不等于企业知识全文检索。当前没有企业 Chunk、向量召回、RRF、通用 Rerank 或 Citation。
6. **Parser / Normalizer / Chunker：PARTIAL / MISSING**。有文本文件读取与 Readability HTML 正文提取；PDF 仅上传/预览，XLSX 仅格式识别，DOCX/PPTX 无正文解析；统一 Normalized Document、版本化 Chunker、检索评测均缺失。
7. **Worker / Job Queue：CURRENT，可复用**。生产使用 Graphile Worker，支持事务内入队、job key、max attempts、延迟、命名队列、取消未执行任务、lease/fence 与 tenant context。现有交付语义是 at-least-once，不是 exactly-once；运行中取消不是通用队列能力。
8. **Authorization Action Registry：PARTIAL**。没有独立 Action Registry；`request.action` 直接使用 `AuthorizationPermissionKey`。当前没有 `knowledge:*` 权限。
9. **RLS：CURRENT，但 V5 需要扩展**。`ROW_SECURITY_MODELS` 与真实 PostgreSQL 跨租户测试存在；RLS 上下文是 `spaceId + userId`，不是显式 Organization + Space。`SpaceMemoryConfig` 未注册 RLS，是现有缺口。
10. **企业 Knowledge Domain：MISSING**。没有 KnowledgeSpace、Source、Document/Version、Chunk、ACL Grant、Ingestion Job、Index Profile 或 Citation 表及调用链。

## 2. E0 验收项逐项映射

| E0 要求                                           | 结论              | 直接证据                                                                                                                              |
| ------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 当前 HEAD / 分支                                  | CURRENT           | `git rev-parse HEAD`、`git branch --show-current`；`c42a71af5…` / `main`                                                              |
| 全仓 Memory 检索                                  | CURRENT           | `packages/db/prisma/schema.prisma`、`packages/memory/src/index.ts`、`apps/api/src/routes/memory.ts`、`packages/adapters/src/memory/*` |
| Artifact / File / Upload                          | CURRENT / MISSING | Artifact 完整；没有 `model File` 或 `model Upload`；上传是 oRPC Base64                                                                |
| Embedding / Semantic Memory Provider              | PARTIAL / MISSING | 五个 Semantic Memory Provider 存在；Embedding Provider 不存在                                                                         |
| Vector / Search                                   | MISSING / PARTIAL | 没有向量实现；历史 FTS 与 Space 搜索存在                                                                                              |
| Parser / Normalizer / Chunker / Rerank / Citation | PARTIAL / MISSING | HTML/文本局部提取存在；企业 Pipeline 与 Citation 不存在                                                                               |
| Worker / Job 注册、重试                           | CURRENT           | `background-jobs.ts`、`background-job-handlers.ts`、`wakeup.ts`                                                                       |
| Lease / 幂等 / 取消 / Service Context             | CURRENT / PARTIAL | `withLease`/`assertLeaseHeld`、`clientNonce`、`asOwner`；无通用运行中取消                                                             |
| Authorization Action Registry                     | PARTIAL           | Zod permission enum + DB permission seed；没有独立 Action Registry                                                                    |
| RLS Registry                                      | CURRENT / PARTIAL | `ROW_SECURITY_MODELS` + 真实 PG 测试；上下文不含显式 organizationId                                                                   |
| PostgreSQL / 扩展 / pgvector 部署                 | PARTIAL / MISSING | 普通 PostgreSQL 18/16 镜像；没有 vector 扩展或镜像配置                                                                                |
| 审计与 ADR 文件                                   | CURRENT           | 本文与 `v5-knowledge-hub-adr.md`                                                                                                      |
| ADR 前不新增 Schema / Migration                   | CURRENT           | E0 工作区只有两份新文档；没有业务/Schema 改动                                                                                         |

## 3. MemoryDocument / MemoryRevision / SpaceMemoryConfig

### 3.1 Schema 与隔离

| 模型                | 当前语义                               | 隔离与约束                                                                                                                     |
| ------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `MemoryDocument`    | Space 级 Agent Markdown 正文           | `spaceId`、`userId`、可选 `botId`；`(spaceId, scope, botId, path)` 唯一；RLS 按 Space；content 字段加密                        |
| `MemoryRevision`    | 文档历史正文与来源                     | `documentId + revision` 唯一；`sourceRunId` / `sourceThreadId`；随父文档级联；RLS 经父文档；content 字段加密                   |
| `SpaceMemoryConfig` | Space 的 Semantic Memory Provider 配置 | `spaceId` 唯一，含 `userId`、provider、settings、`secretId`、default scope；**未注册自身 RLS**；关联 Secret 受 Secret RLS 保护 |

证据：

- `packages/db/prisma/schema.prisma:2116`、`:2136`、`:2543`。
- `packages/db/src/database/row-security.ts:104-210`：MemoryDocument / MemoryRevision 在 Registry，SpaceMemoryConfig 不在。
- `packages/db/src/encryption/content-encryption.ts:59-115`：MemoryDocument / MemoryRevision.content 加密。
- 初始/演进迁移：`0001_init`、`20260819054109_add_workspace_memory_config`、`20260823200000_generalize_workspace_memory_provider`、`20260830200000_space_scope_names_and_user_credentials`。

### 3.2 完整读写链

```text
Web / Mobile / Agent
  → apps/api/src/routes/memory.ts
      list / budget / update / remove / exportMarkdown
      providerConfig / connectProvider / updateProvider
      setDefaultScope / disconnectProvider
  → MarkdownMemoryStore.read / search / commit / remove
  → prisma.memoryDocument.findMany / create / update / deleteMany
  → prisma.memoryRevision.create（commit 时追加）
```

- `read`：按 `spaceId + scope + botId? + path?` 读取，按更新时间与 path 排序。
- `search`：先读 Space 内文档，再在内存执行 `content.toLowerCase().includes(query)` 或 path 匹配；固定 `score: 1`。
- `commit`：Serializable 事务，`expectedRevision` 乐观并发检查；更新正文、递增 revision、追加 `MemoryRevision`，记录来源 Run/Thread。
- `remove`：删除 MemoryDocument，历史 Revision 级联删除。
- `exportMarkdown` / `importMarkdown`：面向 user scope；`importMarkdown` 未发现生产 API 调用。
- Provider 配置：`findSpaceMemoryConfig()` 读取；`persistMemoryProviderConfig()` 在 Serializable 事务中 upsert 配置并替换 Secret；SpaceMemoryProviderResolver 解密凭证并构造 Provider。
- Agent Runtime：`remember`、`save_shared_memory` 写 Markdown；`recall_memory`、`reflect_memory`、`forget_memory` 走 Semantic Provider；`readAgentMemory()` 将 bot/user Memory 放入 Prompt。

证据：`packages/memory/src/index.ts:19-177`、`apps/api/src/routes/memory.ts`、`packages/db/src/bots/memory-config.ts`、`apps/api/src/integrations/memory-provider-config.ts`、`packages/adapters/src/memory/memory-provider-factory.ts`、`packages/adapters/src/runs/tools/run-tools-memory.ts`、`packages/adapters/src/memory/memory-context.ts`。

### 3.3 Semantic Memory Provider

当前 Provider：`supermemory`、`serenity`、`honcho`、`hindsight`、`mnemoverse`，注册于 `packages/adapters/src/memory/memory-providers.ts`。

这些 Provider 支持 recall/save/forget/reflect 等 Agent Memory 语义，通过 space/bot/container/bank/domain 等命名空间限域。部分 Provider 有相似度或远端 rerank，但这不是企业知识 Rerank、企业 ACL 或知识 Citation。**不得把这些 Provider 等同于企业 Knowledge Provider，也不得重建第二套 Memory Provider。**

### 3.4 结论

- **CURRENT**：Memory CRUD、revision 乐观锁、来源追踪、内容加密与 Space RLS。
- **PARTIAL**：search 仅子串；SpaceMemoryConfig 无自身 RLS；单个 Memory 是小型 Markdown 事实笔记，不具备组织知识、版本发布、Chunk 和 ACL。
- **MISSING**：企业 Knowledge Domain 与检索。
- **决策边界**：不把 `MemoryDocument` 直接改造成企业知识文档；不默认把 Memory 或 Semantic Memory 导入企业知识库。

## 4. Artifact / Upload / File / Storage

### 4.1 数据模型

没有独立 `File` 或 `Upload` Prisma Model。文件资产统一为 `Artifact`：

- 归属：`spaceId`、`userId`、可选 `botId` / `groupId` / `runId`。
- 元数据：name、description、mimeType、size、SHA-256 hash、storageKey。
- 版本：rootArtifactId、version、standalone。
- 幂等：`(spaceId, userId, clientNonce)` 唯一。
- 其他：meetingSessionId、时间戳。
- Space 级联；Bot SetNull；Group 级联；版本族有额外唯一约束与索引。

证据：`packages/db/prisma/schema.prisma:2343`；版本/nonce/standalone/meeting transcript 相关迁移。

### 4.2 上传与幂等调用链

```text
Web / Mobile / Agent attachment
  → contracts/artifacts-rpc.ts
  → apps/api/src/routes/content.ts: artifacts.create
  → apps/api/src/content/artifacts.ts: createOwnedArtifact()
      MIME 推断与 allowlist
      Base64 解码、大小与空内容校验
      clientNonce 重放查询
  → storeOwnedArtifact()
      ArtifactStore.put（同步加密写入）
      SHA-256
      withResolvedArtifactVersion()（advisory lock / 冲突重试）
      事务内再次 nonce 检查 + Artifact.create
  → Artifact DTO
```

- 默认上传限制 10 MiB、默认最多 4 个附件。
- 这是 oRPC Base64 JSON 流程，不是 multipart。
- DB 写入失败会补偿删除已写入 blob；重放命中会清理重复 blob。
- 读取与删除在 content route 中按 Bot / Group / Space 可见性授权。
- 删除版本族使用行锁防止并发新增版本，并按子版本到 root 顺序删除。

证据：`packages/contracts/src/artifacts/artifacts-rpc.ts`、`packages/contracts/src/threads/attachments.ts`、`apps/api/src/routes/content.ts`、`apps/api/src/content/artifacts.ts`、`packages/db/src/artifacts/artifact-versions.ts`。

### 4.3 Storage 实现

| 实现                      | 当前行为                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `LocalArtifactStore`      | `root/artifacts/<spaceId>/<id>`；0600、`O_NOFOLLOW`；配置 content keys 时加密写入；拒绝跨 Space key；支持临时文件清理和迁移重写 |
| `ObjectArtifactStore`     | S3 兼容 / Azure 等对象存储；内容始终密封；配置对象存储时强制 content encryption keys                                            |
| `DeploymentArtifactStore` | 按 storage key 路由 local/object，并兼容会议 transcript 虚拟文件                                                                |

证据：`packages/adapters/src/storage/artifacts.ts`、`packages/adapters/src/storage/artifact-store-factory.ts`。

### 4.4 Meeting Transcript

`MeetingSession.transcript` 默认私有；显式共享后，可生成 `text/plain`、`standalone=true`、`storageKey=meeting-transcript:<id>` 的虚拟 Artifact。直接 transcript API 和虚拟 blob 读取都会再次校验共享状态。它可以成为**显式授权**的 V5 Source，但不能因会议发生就自动进入企业知识库。

### 4.5 结论与缺口

- **CURRENT**：上传、版本、幂等、加密、对象存储、删除补偿、会议 transcript 私有/共享边界。
- **PARTIAL**：MIME 依赖声明，没有文件头/magic-byte 验证；ZIP/RAR/7z 仅作为不透明附件保存；Artifact get/delete 主要按 Space 授权，而非具体 Bot/Group 所有权。
- **MISSING**：企业导入流程、Parser、Normalized Document、Chunk、索引任务与来源 ACL。
- Agent import 的 ZIP 安全解析在 `packages/core/src/agent-import/archive.ts`，不能误认为 Artifact 上传已复用。

## 5. Embedding / Vector / Search / Parser

### 5.1 Embedding 与 Vector：MISSING

全仓未发现：

- `EmbeddingProvider` / `embedDocuments` / `embedQuery` 实现。
- Embedding 模型、维度、距离度量、批处理、限流、NaN/维度校验、usage 记录。
- Prisma vector 字段或 `Unsupported("vector")` 的实际 Knowledge/Memory 实现。
- `CREATE EXTENSION vector`、HNSW、IVFFlat、`<=>` / `<#>` 等向量索引。
- `VectorIndexProvider` 实现。

`packages/contracts/src/models/openai-compatible-ui.ts` 只识别 `/embeddings` URL 后缀，不是 Embedding 客户端。聊天模型目录还明确排除 embedding/rerank 模型。`docs/architecture/08-Memory-RAG架构设计.md` 的 `MemoryEmbedding`、pgvector 与 RRF 均标为 PROPOSED，不能算已交付能力。

### 5.2 现有 Search：PARTIAL

| 路径                                           | 能力                                                                                               | V5 可用性                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `apps/api/src/content/search.ts`               | Space 内 Bot、Group、Artifact 名称、Message、Routine、链接搜索                                     | 产品搜索基础，不是企业文档正文检索                         |
| `packages/db/src/history/history-retrieval.ts` | PostgreSQL `to_tsvector('simple', …) @@ plainto_tsquery`；GIN 索引；加密消息使用 blind-index token | 可复用 FTS 与“先过滤后排序/LIMIT”模式，不是企业 Chunk 索引 |
| `MarkdownMemoryStore.search`                   | 内存子串匹配                                                                                       | 仅 Agent Memory                                            |
| Semantic Memory Providers                      | 远端 recall / rank                                                                                 | 仅用户与机器人记忆                                         |

历史 FTS 的 `visible()` 条件位于检索 SQL 的 WHERE 中，早于排序和 LIMIT；这对 V5 的 ACL pre-filter 有参考价值，但不能直接套用到不存在的企业 Chunk 表。

### 5.3 Parser / Normalizer / Chunker / Rerank / Citation

- **TXT/MD：PARTIAL**。`workspace-file-tools.ts` 可限量读取 UTF-8 文本，但不是文档入库 Parser。
- **HTML：PARTIAL**。`keyless-http-web.ts` 使用 Readability + jsdom 提取网页正文，限制元素数量、不执行脚本、不加载资源；可用于后续网页 Source，但不是统一 Parser Registry。
- **CSV：PARTIAL**。`d3-dsv` 只服务绘图解析，不是知识摄取。
- **PDF：PARTIAL**。有上传白名单与预览，没有正文解析。
- **XLS/XLSX：PARTIAL**。有 MIME/扩展名识别，没有工作簿/单元格抽取。
- **DOCX/PPTX：MISSING**。没有正文解析依赖或实现。
- **Normalized Document / Chunker：MISSING**。没有保留 heading、page、table、slide、timestamp 的结构化中间模型，也没有版本化分块策略。
- **RRF / 通用 Rerank：MISSING**。Semantic Memory Provider 的局部排序不算企业混合检索。
- **Citation：MISSING**。没有 query/run/thread/document/version/chunk/aclVersion/snippetHash 引用记录，也没有打开时重新授权。
- **Retrieval Evaluation：MISSING**。有 Agent 行为回归框架，没有企业检索 golden set 与 nDCG/MRR/Recall@K 等指标。

## 6. Worker / Job / Lease / Idempotency / Cancel

### 6.1 队列与注册

```text
apps/worker/src/index.ts
  → WAKEUP_DRIVER === "memory"
      InMemoryJobQueue（仅单进程测试/开发语义）
  → 否则 RunJobPublisher(prisma, GraphileJobPublisher(pool, prisma), runs)
  → createBackgroundJobHandlers()
  → Graphile host / task list
```

- 生产使用 Graphile Worker；`migrateJobQueue()` 在 migration 阶段安装/升级 schema。
- `BackgroundJobPayloads` / Zod schema / 稳定 key 在 `packages/adapter-kit/src/background-jobs.ts`。
- 路由在 `background-job-handlers.ts`，包含 run、routine、computer、skill、messaging、secret cleanup、meeting、memory retention 等。
- `enqueueIn()` / `enqueueManyIn()` 通过 `graphile_worker.add_job(s)` 与业务事务原子提交。
- 支持 runAt、jobKey、maxAttempts、named queue、keepExisting、`unsafe_dedupe`。
- 命名队列用于同一实体串行化，例如 meeting/calendar/messaging。

### 6.2 重试与恢复

- Graphile 负责 attempts 与指数退避；`RetryJobLaterError` 可设置下次运行时间。
- `keepExisting` 会区分未锁、已耗尽和允许替换的锁，避免重置已耗尽任务或覆盖活跃任务。
- 停止 worker 时先 drain；超时任务交还队列。最后尝试失败由 give-up 流程报告与清锁。
- InMemory queue 不是生产替代：单进程且失败不重试。

### 6.3 Lease

`packages/db/src/database/leases.ts` 已直接核验：

- `takeLease` 用 PostgreSQL 行冲突与过期条件原子取得 lease，fence 来自同一序列。
- TTL 每五分之一续租；续租失败/onRenew 失败会 abort `lease.signal`。
- `releaseLease` 只删除当前 fence。
- `assertLeaseHeld` 在事务内以 `FOR SHARE` 检查 key、fence、expiresAt，保护写入直到事务结束。
- `withLease` 在工作结束时释放；调用方 abort 但工作不响应 signal 时，不会提前释放。
- `leases.postgres.test.ts` 覆盖竞争、崩溃过期、失去租约、陈旧 fence、abort 与慢查询。

### 6.4 幂等与取消

- **幂等**：Artifact `clientNonce` 是业务重放保护；Graphile jobKey 是队列去重；二者不能提供副作用 exactly-once。Provider 允许时必须使用业务幂等键。
- **取消**：`cancel(key)` 只删除尚未运行的 keyed job。运行中取消依赖 AbortSignal、领域状态与 Provider，不是通用队列 API。
- **Service Context**：worker 进程以具名 `runAsSystem("worker process")` 启动；单租户 handler 使用 `asOwner()` 先做窄系统查询，再恢复 `{spaceId,userId}` tenant context 执行实际工作。
- **组织上下文缺口**：当前 DbContext 没有显式 organizationId；部分后台 handler 仍在 system scope。V5 Ingestion 必须有 organization/space owner resolver 和受限 Service Context，不能在业务 handler 随意 bypass。

### 6.5 结论

- **CURRENT**：Graphile、事务入队、重试、job key、named queue、lease/fence、asOwner、durable backup 模式。
- **PARTIAL**：没有通用运行中取消；现有 backup 模式是 at-least-once；没有组织级 DbContext。
- **MISSING**：Knowledge Ingestion 任务、阶段 checkpoint、source cursor、DAG/分片恢复、Poison job 策略、组织级 backlog 指标与恢复测试。
- V5 应复用现有队列，不新建队列系统，也不复制 `attempts` / `nextAttemptAt` / `leaseExpiresAt` 等手写调度列。

## 7. Authorization Action Registry 与 RLS Registry

### 7.1 Authorization

- Contracts：`AuthorizationScope` 为 own/space/organization/department/any；`AuthorizationPermissionKey` 是 action 枚举。
- Policy：`evaluateAuthorization()` 先校验 resource organization/space，再校验 owner-only、permission key、scope；`any` 始终拒绝。
- Context：同时要求有效 Member 与 SpaceMember，并校验 membership organization。
- Run Snapshot v2：冻结 organization、space、actor、bot、roleIds、departmentIds、effectivePermissions、policyVersion。
- Delegated Run：验证 parent chain，并将当前权限与 parent ceiling 取交集。
- Tool Gate：实时权限与冻结上限同时检查，并在 claim 事务内再次授权。
- **Action Registry：PARTIAL**。没有独立 Action Registry；Zod enum、数据库 `authorization_permissions` seed、迁移、`roles.ts` 与 Web/Mobile 标签映射分散维护。当前没有 `knowledge:*` action。

证据：`packages/contracts/src/authorization/authorization.ts`、`packages/core/src/authorization/policy.ts`、`permissions.ts`、`roles.ts`、`packages/db/src/authorization/context.ts`、`packages/db/src/runs/run-authorization.ts`、`packages/adapters/src/runs/tools/tool-authorization.ts`。

### 7.2 RLS

- Registry：`ROW_SECURITY_MODELS`，位于 `packages/db/src/database/row-security.ts`。
- Context：`runAsTenant({spaceId,userId})` / `runAsSystem(reason)`；连接设置 `app.space_id`、`app.user_id`、`app.rls_bypass` / key、policy version。
- Runtime role：`ella_app`、`NOBYPASSRLS`，只授予必要 DML。
- MemoryDocument、MemoryRevision、Artifact、Organization、Member、Space、SpaceMember、Authorization 与组织集成表等已注册。
- **SpaceMemoryConfig 未注册**。
- 真实 PG 测试：`row-security.postgres.test.ts` 与 `organization-row-security.postgres.test.ts` 覆盖无 context、跨租户、跨组织、manager/member 差异和写保护；测试还断言数据库 RLS 表集合与 Registry 一致。
- **V5 扩展点**：RLS 目前只可信传递 Space/User；组织级 KnowledgeSpace（`spaceId = null`）必须增加可信 Organization 上下文或等价的服务端绑定，并用真实 PostgreSQL 验证。仅靠 vector filter 或 API Route 检查不够。

## 8. PostgreSQL 与 pgvector 部署结论

| 环境           | 当前镜像                    | 状态                                    |
| -------------- | --------------------------- | --------------------------------------- |
| 开发 Compose   | `postgres:18`               | CURRENT，普通镜像                       |
| 生产 Compose   | digest 固定的 `postgres:18` | CURRENT，且 entrypoint 强制 PG_MAJOR=18 |
| images Compose | digest 固定的 `postgres:16` | PARTIAL，与生产版本漂移                 |
| CI action      | `postgres:18-alpine`        | CURRENT                                 |
| Testcontainers | `postgres:18-alpine`        | CURRENT                                 |

仓库没有 pgvector 镜像、安装步骤、扩展 migration 或可用性探测。当前工作环境没有可用 Docker，因此未执行真实 `CREATE EXTENSION vector` / HNSW / ACL-filtered recall 验证。

结论：

- PostgreSQL 版本基线：CURRENT（生产 18，images 16 是待修正漂移）。
- pgvector 扩展、安装、备份恢复与带 ACL 过滤的索引能力：**MISSING / 未验证**。
- E4 必须增加环境门禁：版本、扩展版本、权限、dimension、索引构建、ACL pre-filter recall、备份恢复与性能测试。门禁不通过时不得把 pgvector 标为可用，也不得 silently 退化为无向量检索。

## 9. 测试证据与本次执行边界

现有可复用测试：

- Memory：`packages/memory/src/index.test.ts`、`run-tools-memory.test.ts`、`memory-tools.test.ts`。
- Memory/Artifact RLS 与加密：`row-security.postgres.test.ts`、`content-encryption.postgres.test.ts`。
- Artifact：`apps/api/src/content/artifacts.test.ts`、`artifacts.postgres.test.ts`、`artifact-versions.test.ts`、`storage/artifacts.test.ts`。
- Authorization：contracts/core/db/run snapshot/tool authorization 单测。
- 真实 PostgreSQL RLS：`row-security.postgres.test.ts`、`organization-row-security.postgres.test.ts`。
- Queue / Lease：`wakeup.postgres.test.ts`、`leases.postgres.test.ts`、`tenant-jobs.postgres.test.ts`。

E0 是只读审计，本次不运行会生成缓存或报告的测试，不修改测试文件；以上说明的是现有覆盖，不是本次新通过的测试结果。后续实现必须运行对应单测与真实 PostgreSQL 集成测试。

## 10. 遗留风险与后续门禁

| 风险                                   | 等级 | 后续要求                                                                    |
| -------------------------------------- | ---- | --------------------------------------------------------------------------- |
| 把 Memory 当企业知识                   | 高   | 新建独立 Knowledge Domain；禁止直接扩 MemoryDocument                        |
| pgvector 未安装/未验证                 | 高   | E4 环境门禁与真实 PG 测试                                                   |
| 组织级 RLS 缺显式 Organization Context | 高   | E2 增加可信上下文与复合约束，真实跨组织测试                                 |
| ACL Projection 成为权限事实来源        | 高   | V3 + Knowledge ACL 为权威；投影只优化，版本落后 fail-closed                 |
| 禁止全库 TopK 后过滤                   | 高   | 先构造服务端 ACL filter / 允许 ID 集，再向量与全文召回                      |
| Agent 自报权限过滤条件                 | 高   | Tool 输入只允许业务选择器；服务端重建全部权限上下文                         |
| Source 使用个人 OAuth Token            | 高   | 只允许组织 Integration Credential / Secret Broker，并校验 Grant、状态与过期 |
| Parser 恶意文件 / Zip Bomb             | 高   | MIME + 文件头、大小/页数/压缩比/递归限制；隔离 Worker/Sandbox               |
| JobKey 被误当 exactly-once             | 中   | 业务幂等键 + 版本状态机 + 可重试删除                                        |
| `SpaceMemoryConfig` 无 RLS             | 中   | 单独修复并加入 Registry/真实 PG 覆盖，不阻塞 V5 Domain 设计                 |
| images Compose PG16 漂移               | 中   | 统一部署基线并验证扩展兼容性                                                |
| 普通 Postgres 上加密正文无法直接 FTS   | 高   | E4 明确 tokenized lexical projection；不得为检索泄露明文或复制无 ACL 索引   |

## 11. V5 可复用 / 必须新增清单

### 可复用

- Organization / Space / Member / SpaceMember 与复合外键模式。
- V3 Policy、Run Snapshot、delegated intersection、实时复核与 Tool Gate。
- RLS Registry、runtime role、真实 PostgreSQL 测试模式。
- Artifact Store、加密、版本族、clientNonce、advisory lock、删除补偿。
- Graphile Job Publisher、事务入队、jobKey、RetryJobLater、named queue、lease/fence、asOwner。
- 现有 Secret Store / Secret Broker / Organization Integration Credential / Grant。
- 历史 FTS 的前置可见性过滤、Readability HTML 提取、Safe Fetch、Agent eval 框架。

### 必须新增

- KnowledgeSpace / Source / Document / immutable Version / Chunk / ACL Grant / Ingestion / Index Profile / Citation Contracts。
- `knowledge:*` permission actions、Knowledge ACL Resolver、服务端 Retrieval Filter Builder。
- 显式 Organization 的 RLS Context、组织级 Repository 与真实 PostgreSQL 隔离测试。
- Parser Registry、PDF/DOCX/TXT/MD/HTML/CSV/XLSX/PPTX 解析、Normalizer、版本化 Chunker。
- Embedding Provider、VectorIndexProvider、pgvector 环境门禁、批量向量化、索引 Upsert/Delete。
- Hybrid Retrieval、ACL pre-filter、RRF、可选 Rerank、Token Budget、Citation 重新授权。
- Source cursor / webhook / 增量同步、删除传播、ACL Projection Reconciliation。
- `search_enterprise_knowledge` 等 Tool，复用现有 Tool Gate。
- 检索质量 golden set、权限回归、性能/成本基线、灰度与回滚演练。

## 12. E0 完成判定

E0 要求的只读审计、CURRENT/PARTIAL/MISSING 标记、完整 Memory 读写链、Artifact/上传/存储、Embedding/Vector/Search/Parser、Worker/Job/Lease/幂等/取消/Service Context、Authorization/RLS Registry、PostgreSQL/pgvector 部署结论均已落盘。

七项架构决策见 [v5-knowledge-hub-adr.md](v5-knowledge-hub-adr.md)。ADR 状态为 **Proposed（待批准）**；在批准前不进入 E1–E8，不新增 Prisma Model、Migration 或业务代码。

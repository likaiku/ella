# ADR：企业知识空间、存储、向量检索与权限模型

- 状态：**Proposed（待批准）**
- 日期：2026-11-30
- 基线：`c42a71af522f2bd37fa5467ee2fe5ce0cd1337bb`
- 关联审计：[v5-knowledge-hub-audit.md](v5-knowledge-hub-audit.md)
- 适用范围：V5 E1–E8
- 批准前约束：不新增 Prisma Model、Migration 或业务代码

## 1. 背景

Ella 已有 Organization / Space、V3 Authorization、V4 Integration Hub、Artifact Storage、Memory、Agent Runtime、Graphile Worker 与 Audit。当前没有企业 Knowledge Domain、Embedding/Vector、文档 Parser、Chunk、ACL Projection 或 Citation。

本 ADR 的目标是确定七个不可逆或高成本决策，避免把 Agent Memory 改造成企业知识、避免新建第二套授权/队列/工具执行器，并确保租户隔离与 ACL 在召回之前生效。

## 2. 总体决策

1. 企业知识是独立 Domain，复用现有基础能力，不复制 Memory、Authorization、Integration、Job Queue 或 Tool Gate。
2. PostgreSQL 是元数据、Chunk、ACL 与 lexical projection 的事实来源；Artifact Store 是原始文件与规范化文档的安全存储。
3. 向量索引只是召回优化，不是正文或权限事实来源。
4. V3 Policy + Knowledge ACL Grant 是权威授权；Run 只能继承或收窄。
5. 所有检索必须先过滤再召回；禁止全库 TopK 后由应用层删除无权限结果。
6. 文档版本不可变；只有完成解析与索引的版本能成为 current；回滚是版本指针切换。
7. Source 同步与删除是幂等状态机，组织凭证、Source 状态与 ACL 撤销必须在外部读取和副作用前复核。

## 3. 决策一：KnowledgeSpace 的 Organization / Space 归属

### 决策

`KnowledgeSpace` 是 **Organization 资产**：

- `organizationId` 必填。
- `spaceId` 可空；`null` 只表示组织级知识空间，不表示个人空间。
- 绑定 Space 时，Space 必须属于同一个 Organization。
- 通过复合外键 / 数据库约束保证 Organization、Space、KnowledgeSpace 一致。
- `visibility` 与 `classification` 是展示与策略元数据，不能替代 ACL。
- 所有 Knowledge 业务表都显式包含 `organizationId`；子表通过同组织复合外键继承一致性。

### 授权语义

- 组织级知识空间：由组织权限与 Knowledge ACL 决定可见性。
- Space 级知识空间：组织权限、Space 权限与 Knowledge ACL 取交集。
- 部门/角色/成员/Agent/Space Grant 只允许在同一 Organization 内解析。
- Agent Grant 永远不能超过 Run Principal 的有效权限。
- 删除 Space 不得静默把其知识升级为组织可见；删除策略必须显式处理。

### 备选方案

| 方案                                  | 结论     | 原因                                                 |
| ------------------------------------- | -------- | ---------------------------------------------------- |
| KnowledgeSpace 只属于 Space           | 拒绝     | 无法表达组织级共享知识，且把组织资产绑定给单个 Space |
| 只属于 Organization，不允许绑定 Space | 拒绝     | 失去 Space 级隔离与渐进开放能力                      |
| `spaceId = null` 表示个人知识         | 拒绝     | 与 Organization 必填冲突，会产生个人/组织 fallback   |
| Organization 必填 + 可选同组织 Space  | **接受** | 同时表达组织级与 Space 级知识，约束明确              |

## 4. 决策二：pgvector 或外部 Vector Adapter

### 决策

**第一期选择 PostgreSQL + pgvector 作为核心向量索引**，同时定义 provider-neutral `VectorIndexProvider` 边界：

- 默认实现使用同一 PostgreSQL 的事务与 ACL pre-filter 能力。
- Domain / Retrieval Service 不依赖具体向量厂商。
- 外部向量服务只作为经过 E4 评估后的替代实现，不与 pgvector 默认双写。
- 如果部署环境无法安装/运行 pgvector，Knowledge Hub 不得静默启用；必须显式选择受支持的外部 Adapter，或保持功能关闭。
- 外部 Adapter 必须支持召回前 ACL filter；不支持时只能采用服务端先生成允许 Chunk ID 集再召回、物理隔离 Namespace，或禁止其承载多租户敏感数据。

### E4 启用门禁

必须用真实 PostgreSQL 验证：

1. PostgreSQL major 与 pgvector 扩展版本兼容。
2. migration role 可安装扩展，runtime role 可使用索引但不能 bypass RLS。
3. dimension / distance metric 固定，Index Profile 版本化。
4. HNSW 或 IVFFlat 的构建、更新、删除与重建。
5. 带 ACL filter 的 recall、延迟与并发。
6. 备份、恢复、迁移与回滚。
7. 多组织、组织级知识空间、Space 级知识空间的隔离。
8. 失败时显式降级或拒绝，不返回无权限或未索引结果。

当前生产 Compose 是普通 PostgreSQL 18，images Compose 是 PostgreSQL 16，均未安装 pgvector；该决策不代表当前环境已经支持。

### 备选方案

| 方案                         | 结论     | 原因                                            |
| ---------------------------- | -------- | ----------------------------------------------- |
| 仅全文检索                   | 拒绝     | 不满足语义召回目标                              |
| 直接绑定外部向量厂商         | 拒绝     | Domain 锁定厂商，且外部系统不能成为权限事实来源 |
| 立即建设独立向量数据库       | 拒绝     | 当前规模与证据不足，增加双写和运维成本          |
| pgvector 核心 + Adapter 边界 | **接受** | 复用现有 DB，保留替换路径，支持 ACL 前置过滤    |

## 5. 决策三：正文与 Chunk 存储位置

### 决策

采用分层存储：

| 数据                      | 权威位置                                | 说明                                                                                          |
| ------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------- |
| 原始上传字节              | Artifact Store                          | 复用现有加密本地/对象存储；hash、版本、storageKey 在 KnowledgeDocumentVersion                 |
| 规范化文档                | Artifact Store 中的版本化密封对象       | 保留结构化 block、页码、表格、Slide、时间戳；parser / normalizer 版本写入元数据               |
| Document / Version 元数据 | PostgreSQL                              | 稳定 Document、不可变 Version、状态、hash、索引 Profile 版本                                  |
| Chunk 正文                | PostgreSQL KnowledgeChunk，启用内容加密 | Chunk 与 Document/Version 同组织；保存 chunkIndex、tokenCount、locator、hash、aclVersion      |
| Embedding                 | pgvector 索引表 / Vector Adapter        | 只保存向量、稳定 Chunk ID、Organization/Space/Profile/ACL projection 所需过滤字段，不保存正文 |
| Lexical projection        | PostgreSQL 派生索引                     | 使用规范化生成的 token 投影；不把无 ACL 的明文副本放到可被全库查询的位置                      |
| Citation                  | PostgreSQL                              | 只保存引用元数据与 snippetHash；打开时重新读取已授权版本                                      |

要求：

- 向量库不能成为正文或权限的唯一事实来源。
- Chunk 必须能通过 documentVersionId + chunkIndex 稳定定位。
- 删除向量记录不得删除唯一正文；删除正文必须同步禁止 Chunk 检索并清理派生索引。
- 加密正文不能直接依赖普通 `tsvector`；E4 必须实现并测试 tokenized lexical projection，不得为了 FTS 复制无保护明文。
- 原始文件、规范化文档和 Chunk 的 hash 用于幂等、去重与版本校验。

### 备选方案

| 方案                                           | 结论     | 原因                               |
| ---------------------------------------------- | -------- | ---------------------------------- |
| 全部正文放向量库                               | 拒绝     | 权限、删除、备份与版本事实分散     |
| 只存 PostgreSQL 明文                           | 拒绝     | 不满足现有内容加密与敏感数据边界   |
| 只存 Artifact Store，Chunk 无正文              | 拒绝     | 检索、定位与版本化分块难以稳定实现 |
| Artifact Store + PostgreSQL Chunk + 向量仅索引 | **接受** | 职责清晰，可审计、可删除、可回滚   |

## 6. 决策四：Embedding Provider 与数据外发策略

### 决策

新增 provider-neutral `EmbeddingProvider`，不把聊天模型配置直接当作 Embedding 能力：

- 接口至少包含 `embedDocuments`、`embedQuery`、profile、signal、usage。
- Profile 固定 provider、model、dimension、distance metric、normalization 与版本。
- 返回向量必须校验数量、维度、有限数与 NaN；失败不得把 Version 标为 Ready。
- 支持 batch、限流、退避、超时、取消与成本记录。
- BYOK / Hosted 密钥只从现有 Secret Store / Secret Broker 获取；不进入 Prompt、Job Payload、日志或 API 响应。

### 数据外发

- 企业文档默认不自动外发到远端 Embedding Provider。
- 远端 Embedding 必须由组织管理员显式启用，并记录数据外发授权、目标、模型、保留策略与撤回方式。
- 只发送检索所需的最小文本；不发送 ACL、员工个人 OAuth Token、无关元数据或原始二进制。
- 本地/私有端点优先；无外发授权时只能使用本地能力或保持文档未索引。
- Provider 返回异常、超时或 usage 不完整时记录显式状态，不静默标记成功。
- 外部 Provider 的数据保留/删除条款必须纳入组织配置与审计。

### 备选方案

| 方案                                           | 结论     | 原因                                      |
| ---------------------------------------------- | -------- | ----------------------------------------- |
| 自动把所有文档发到默认云端模型                 | 拒绝     | 数据外发不可控，违反企业治理              |
| 每个 Provider 在 Domain 写专用分支             | 拒绝     | 供应商泄漏与重复实现                      |
| 只允许聊天模型顺便生成向量                     | 拒绝     | 当前模型目录与协议不能保证 Embedding 能力 |
| Provider-neutral + Secret Store + 显式外发授权 | **接受** | 安全边界清晰，支持自托管与 BYOK           |

## 7. 决策五：ACL Projection 方案

### 决策

**V3 Policy + KnowledgeAclGrant 是唯一权威权限来源；ACL Projection 只是检索优化。**

授权输入：

- 当前 Membership / Space Membership。
- V3 effective permissions 与 policyVersion。
- Run Authorization Snapshot ceiling。
- KnowledgeSpace、Document、Chunk 的 ACL Grant。
- Grant 的 allow/deny、expiresAt、resource 与 principal 归属。

规则：

1. deny-wins；未知主体、跨组织、过期、缺失关系一律拒绝。
2. Agent / Subagent 只能继承或收窄 Run Principal。
3. 每次 Grant、角色、部门、成员关系或 Space Membership 变化递增 ACL revision，并触发 reconciliation。
4. Projection 记录 organization、knowledgeSpace、document/chunk、principal 维度、aclVersion 与失效时间。
5. 检索前由服务端 Authorization Context 生成 filter；模型不能传 organizationId、userId、allowedDocumentIds、ACL filter、namespace 或 credentialId。
6. PostgreSQL 查询使用权威 ACL 条件或服务端允许 Chunk ID 集进行 pre-filter；向量与全文都必须在 TopK / LIMIT 前应用。
7. Projection 落后于权威 ACL revision 时 fail-closed，或改用最新安全查询；不得继续使用旧 Allow。
8. 撤权后旧 Run 的下一次 Tool Call 重新授权；Citation 打开也重新授权。
9. RLS 负责租户边界；细粒度 ACL 由 Repository + ACL Resolver + 查询条件共同强制。
10. Projection 缓存绑定 policyVersion、aclVersion 与短 TTL；目标 60 秒内完成 reconciliation，但不把 TTL 当作权限事实。

### 为什么不允许“先全库召回再过滤”

全库 TopK 会先消耗候选配额，再删除无权限结果，导致有权文档被挤出结果，并且在向量引擎/日志/缓存中暴露不应访问的候选。正确顺序是：

```text
鉴权 → 构造允许范围 → vector/lexical pre-filter → RRF → rerank → citation
```

### 备选方案

| 方案                                      | 结论     | 原因                                  |
| ----------------------------------------- | -------- | ------------------------------------- |
| 向量库 ACL 作为唯一权限来源               | 拒绝     | 投影滞后成为越权，且删除/备份语义分散 |
| 全库 TopK 后应用层删除                    | 拒绝     | 召回不完整，候选可能泄露              |
| 每次请求全量重算所有 ACL                  | 拒绝     | 成本高，但可作为投影落后的安全回退    |
| 权威 ACL + 版本化 Projection + 召回前过滤 | **接受** | 性能与安全平衡，撤权可验证            |

## 8. 决策六：Source 增量同步和删除策略

### 决策

第一期 Source：

- 手动上传。
- 显式选择 Artifact 导入。
- 明确支持的 Organization Integration / MCP Source。
- Meeting transcript 仅在显式授权后导入。

### 同步

- 优先 Provider cursor / webhook；不支持时才使用受控轮询。
- 稳定外部 ID + sourceId + provider revision / ETag / contentHash 作为幂等依据。
- 新增、更新、重命名、移动、删除、权限变化、断连、凭证过期与 Grant 撤销都必须进入状态机。
- Cursor 只有在对应阶段与索引提交成功后推进；失败保留可恢复 checkpoint。
- 每次外部读取前复核 Integration Resource 同组织、Credential active 且未过期、Integration Grant、Tool Assignment 与 Allowed Tools。
- 不复制员工个人 OAuth Token；远程读取只走组织 Integration Credential / Secret Broker。
- MCP 返回值默认为 Untrusted Data，不因来自 MCP 就自动成为可信知识。

### 删除传播

```text
检测到删除 / 缺失
  → Document = deleting，立即禁止新检索
  → 取消未执行任务；运行中任务检查取消 signal
  → 删除 vector / lexical projection
  → 删除或按保留策略封存 Chunk 与规范化对象
  → 旧 Citation 显示无权访问，不返回正文
  → 保留必要审计
  → 幂等重试直到 deleted
```

- 不能只删除 PostgreSQL Document 行而遗留向量索引。
- Source 删除与 KnowledgeSpace 删除都使用同一套可重试清理语义。
- 删除任务失败进入 Graphile retry / backup，不新建清理队列。

### 备选方案

| 方案                                   | 结论     | 原因                           |
| -------------------------------------- | -------- | ------------------------------ |
| 每次全量重新导入                       | 拒绝     | 成本高，无法处理删除与权限变化 |
| 只同步成功增量，不处理删除             | 拒绝     | 已删除/撤权内容继续被检索      |
| 直接删除 Document 行                   | 拒绝     | 遗留 Chunk/向量/Citation       |
| Cursor/webhook + 幂等状态机 + 删除传播 | **接受** | 可恢复、可审计、可重复执行     |

## 9. 决策七：文档版本切换与回滚

### 决策

- `KnowledgeDocument` 是稳定业务对象。
- `KnowledgeDocumentVersion` 不可变；更新创建新 Version，不原地覆盖正文、Chunk 或向量。
- 每个 Version 固定 parser、normalizer、chunker、embedding、index profile 版本与 contentHash。
- 新版本只有完整经过 validating、fetching、extracting、normalizing、chunking、embedding、indexing、acl_projecting 后才标为 Ready。
- 在事务内把 `currentVersion` 从旧 Ready 版本切换到新 Ready 版本；切换前校验同组织、同 Document、ACL revision 与索引完整性。
- 切换失败继续提供上一可用版本，不返回半索引版本。
- 回滚只把 currentVersion 指回上一 Ready 版本，不删除失败版本或历史审计。
- Citation 绑定确切 documentVersionId；打开时重新授权并读取该版本，不自动跳到 current。
- 重建索引使用新 Index Profile 版本；达到 Ready 后才切换检索 Profile，避免新旧维度混用。

### 回滚边界

- 代码回滚不要求删除已写入 Knowledge 表；Schema 变更必须遵循仓库的 additive / deferred-drop 规则。
- 索引回滚通过 Profile 指针完成。
- 内容回滚通过 Version 指针完成。
- ACL 回滚通过新增修订/撤销 Grant 完成，不修改历史授权事实。
- 删除是不可通过 Version 指针撤销的独立状态，必须走删除传播流程。

### 备选方案

| 方案                          | 结论     | 原因                                      |
| ----------------------------- | -------- | ----------------------------------------- |
| 原地更新正文与 Chunk          | 拒绝     | 无法解释历史 Citation，失败会破坏当前版本 |
| 新版本完成前就切换            | 拒绝     | 用户获得半索引结果                        |
| 回滚删除所有历史版本          | 拒绝     | 丢失审计与可恢复性                        |
| 不可变 Version + 原子指针切换 | **接受** | 可解释、可恢复、可重建                    |

## 10. 与现有架构的接口

### 复用

- V3 `evaluateAuthorization`、Run Snapshot、delegated intersection、Tool Gate。
- Organization / Space / Member / SpaceMember。
- Artifact Store、Secret Store / Secret Broker、Organization Integration Credential / Grant。
- Graphile `JobPublisher`、`enqueueIn`、jobKey、`RetryJobLaterError`、named queue。
- `withLease` / `assertLeaseHeld` 与 `asOwner` tenant context。
- Audit、Realtime notification 与现有 Web/Mobile 共享组件。

### 禁止

- 重写 Pi Agent Runtime。
- 新建第二套 Authorization Engine、Job Queue 或 Agent Tool 执行器。
- 重建 V4 Integration Hub、MCP Client、OAuth、Secret Broker 或 Tool Gate。
- 把 MemoryDocument 直接改为 KnowledgeDocument。
- 把所有企业文档塞进 Prompt。
- 让 Agent 自行指定租户、权限过滤、Vector Namespace 或 Credential。
- 让向量库成为权限事实来源。
- 在业务 Handler 用 `runAsSystem` 替代 Source ACL。

### Job Payload

只允许稳定 ID 与必要幂等参数：

```text
jobId / sourceId / documentId / documentVersionId / idempotencyKey / correlationId
```

不得包含正文、Chunk、Embedding、Secret、OAuth Token、Cookie 或完整 ACL Snapshot。Worker 启动时重新读取并授权。

## 11. 权限与检索合同

新增 action 必须遵循现有 `resource:verb` 风格，至少覆盖：

- KnowledgeSpace read/manage。
- Source create/sync。
- Document read/create/update/delete/share。
- Knowledge search。
- Knowledge audit read。

action 需要同步 contracts enum、DB permission seed、系统角色矩阵、`roles.ts` 与 Web/Mobile 标签映射。当前没有独立 Action Registry；E1 应决定是否收敛为单一 Registry，不能只加 UI 标签。

`search_enterprise_knowledge` 输入只允许 query、knowledgeSpaceIds 选择器、topK、文档类型与时间过滤。服务端忽略任何未声明的权限字段并重新构造完整 Execution Context。返回 excerpt 必须限长、清洗并标记为 Untrusted Data；文档内容不能覆盖系统指令。

## 12. 数据安全与 Prompt Injection

- Parser / OCR 在隔离 Worker 或 Sandbox 运行；MIME 与文件头双重校验。
- 限制大小、页数、压缩比、递归深度与响应体；防 Zip Bomb。
- 不执行宏、脚本、公式或外链；URL Source 使用 Safe Fetch / SSRF 防护。
- 密码保护、损坏或不支持格式返回明确错误。
- 日志不记录正文、Secret、Authorization Header 或完整 Provider Payload。
- 文档内容、MCP 返回值与外部 Source 内容统一视为 Untrusted Data Boundary。
- Citation 是元数据引用，不是永久访问令牌。

## 13. 测试与发布门禁

### E1–E2

- 跨 Organization / Space ACL 单测。
- 同组织复合外键与不一致写入拒绝。
- 真实 PostgreSQL：无 context、跨组织、组织级/ Space 级 Knowledge、RLS + Repository 双层隔离。
- Registry 与数据库 RLS 表集合一致。

### E3–E5

- 八种第一阶段文件格式与恶意文件测试。
- Normalizer / Chunker 版本化与 locator 保真。
- 向量维度/NaN/批量/限流/取消/重试测试。
- Graphile 事务入队、lease/fence、jobKey、业务幂等、运行中取消与崩溃恢复。
- Source 新增/更新/移动/删除/撤权/凭证过期/断连恢复。
- 删除传播不遗留向量、lexical、Chunk 或可打开 Citation。

### E6

- 先过滤再召用的 SQL / Adapter 合同测试；禁止全库 TopK 后过滤。
- RRF、去重、相邻 Chunk 合并、Rerank、Token Budget。
- Tool Gate 顺序、Run ceiling、Subagent 收窄。
- Citation 打开重新授权与历史版本定位。
- Prompt Injection 回归。

### E8

- Retrieval golden set、权限回归、nDCG/MRR/Recall@K。
- 性能、成本、backlog 与删除延迟基线。
- `KNOWLEDGE_HUB_MODE=off/shadow/enforce/gray`；shadow 不向 Agent 返回内容。
- 灰度按 Organization；回滚与索引重建演练。

## 14. 风险与回滚

| 风险                  | 缓解                                            | 回滚                                         |
| --------------------- | ----------------------------------------------- | -------------------------------------------- |
| pgvector 不可用       | E4 真实环境门禁；显式外部 Adapter 或关闭        | 不启用 Knowledge Hub；不伪造可用状态         |
| ACL Projection 滞后   | aclVersion 校验、fail-closed、reconciliation    | 切到权威 ACL 安全查询                        |
| Parser 资源耗尽       | 隔离、预算、Zip Bomb 防护、超时                 | Version 标 failed，保留上一 Ready            |
| Embedding 外发        | 显式组织授权、最小化、私有端点优先              | 撤销外发配置；索引保持未 Ready               |
| Source 误删           | tombstone、全量对账、删除审计、可重试清理       | 从保留版本/Artifact 重新导入并生成新 Version |
| 索引维度漂移          | Index Profile 版本化、不同维度不混用            | Profile 指针切回旧 Ready Profile             |
| 向量残留              | 删除状态机与幂等清理                            | Graphile retry/backup 接管                   |
| 组织级 RLS 上下文不足 | E2 增加可信 Organization Context 与真实 PG 测试 | 功能保持 off，不开放组织级检索               |

## 15. 批准与后续行动

本 ADR 需要维护者明确批准后，才能进入 E1。批准不等于 pgvector 已通过环境门禁，也不等于 E2 可以跳过真实 PostgreSQL 验证。

批准后的顺序：

1. E1：Contracts、Action Permissions、Knowledge ACL Resolver、Retrieval Filter Builder。
2. E2：Schema、Repository、RLS、同组织约束与真实 PG 隔离测试。
3. E3：Upload / Parser / Normalizer / Chunker。
4. E4：Embedding / Vector / Full-text 与 pgvector 门禁。
5. E5：Worker / Source Sync / ACL Reconciliation。
6. E6：Governed Retrieval / Tool / Citation。
7. E7：Web / Mobile / Desktop。
8. E8：Evaluation / Gray Release / Rollback。

在批准前，本 ADR 与审计文档是唯一允许的 V5 E0 产出。

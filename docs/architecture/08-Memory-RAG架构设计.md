# 08 · Memory / RAG 架构设计

> 目标：在保留现有「Markdown 文档 + 版本 + 可选语义 provider」的基础上，增加**PostgreSQL + pgvector 的混合检索**、记忆分类、抽取/去重/冲突/过期与企业治理。
> 原则：不引入第二套数据库；记忆检索必须可解释、可删除、可审计。
> 证据：`packages/memory/src/index.ts:18-119`、`packages/adapters/src/memory/*`、`packages/db/prisma/schema.prisma:1873-1905`。

---

## 1. 现状审计

### 1.1 CURRENT

| 能力 | 实现 | 证据 |
| --- | --- | --- |
| 记忆文档 | `MemoryDocument`（space/user/bot/scope/path/content/revision） | `schema.prisma:1873-1905` |
| 版本历史 | `MemoryRevision`（来源 run/thread） | 同上 |
| 本地存储 | `MarkdownMemoryStore.read/search/commit` | `packages/memory/src/index.ts` |
| 并发写 | `Serializable` + `expectedRevision` 冲突检测 | `:73-119` |
| 注入 | `memory-context.ts` 读 bot/user 作用域 → `buildAgentMemoryPrompt` | `memory-context.ts:5-28` |
| 预算 | `AGENTS_MEMORY_MAX_BYTES` 截断排序 | `memory-context.prompt.ts:25-100` |
| 语义 provider | Space 级配置 + 外部 provider（如 Hindsight）带 reranker | `memory-provider-factory.ts:173-211`、`providers/memory/hindsight/*` |
| 工具 | 记忆读写工具 | `packages/adapters/src/memory/memory-tools.ts` |

### 1.2 PARTIAL / MISSING

- **PARTIAL**：`search` 只是 `content/path` 的 `includes`，无语义/相关性。
- **MISSING**：核心向量检索、混合检索、reranker 抽象。
- **MISSING**：记忆分类（working/episodic/semantic/procedural）与生命周期。
- **MISSING**：抽取管线、去重、冲突解决、过期/衰减。
- **MISSING**：用户可见的记忆管理（查看/编辑/删除/导出/同意）。
- **PARTIAL**：多租户隔离依赖 `spaceId` 查询；无 RLS 强制。

---

## 2. 记忆分类

| 类型 | 内容 | 作用域 | 生命周期 | 存储 |
| --- | --- | --- | --- | --- |
| **Working（工作记忆）** | 当前 Run 的目标、计划、临时变量 | Run | Run 结束/暂停 | Run checkpoint + `AgentBlackboardEntry` |
| **Episodic（情景）** | 某次会话/任务发生了什么 | Thread/Run | 中期（可衰减） | `MemoryDocument(kind=episodic)` + 事件引用 |
| **Semantic（语义）** | 事实、偏好、实体关系 | Bot/User/Space | 长期（可更新/过期） | `MemoryDocument(kind=semantic)` + 向量 |
| **Procedural（程序）** | 如何做事、步骤、经验 | Bot/Space | 长期（版本化） | Skill（见 06）+ `MemoryDocument(kind=procedural)` 索引 |

- **短期记忆** = Working + 当前线程消息窗口（`history-compaction`）。
- **长期记忆** = Episodic + Semantic + Procedural，经检索注入。

---

## 3. 总体架构与模块职责

```mermaid
flowchart TB
  subgraph Write["写入路径"]
    RUN["Run 结束/关键节点"]
    TOOL["memory.write 工具"]
    DOC["文档/网页导入"]
    EXTRACT["Extractor<br/>LLM 结构化"]
    DEDUPE["Dedupe / Conflict"]
  end

  subgraph Store["存储"]
    DOCS[("MemoryDocument<br/>+ Revision")]
    VEC[("MemoryEmbedding<br/>pgvector")]
    FTS[("tsvector<br/>全文索引")]
    LINK[("MemoryLink<br/>supersedes/relates")]
  end

  subgraph Read["读取路径"]
    Q["Query"]
    EMB["Embedding"]
    HYB["Hybrid Search<br/>vector + full-text + RRF"]
    RR["Reranker (可选)"]
    BUDGET["Context Budget"]
    PROMPT["<memory> 注入"]
  end

  RUN --> EXTRACT --> DEDUPE --> DOCS
  TOOL --> DEDUPE
  DOC --> EXTRACT
  DEDUPE --> VEC
  DOCS --> VEC
  DOCS --> FTS
  DEDUPE --> LINK
  Q --> EMB --> HYB
  Q --> FTS
  HYB --> RR --> BUDGET --> PROMPT
  DOCS --> HYB
  VEC --> HYB
```

### 3.1 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| Extractor | 从会话/文档抽取结构化记忆 | 存储与检索 |
| Dedupe/Conflict | 去重、冲突检测与决策 | 直接覆盖 |
| MemoryStore | 文档、版本、事务写入 | 语义排序 |
| Embedding/Indexer | 向量化与索引维护 | 业务规则 |
| MemoryRetriever | 混合检索、过滤、rerank、预算 | 修改记忆 |
| Access/Audit | 访问日志、删除、导出 | 模型调用 |

---

## 4. 数据模型（PROPOSED，纯新增/可空字段）

```prisma
model MemoryDocument {
  // 现有字段保留
  id        String   @id @default(cuid())
  spaceId   String
  userId    String?
  botId     String?
  scope     String   // bot/user/space/thread
  path      String
  content   String
  revision  Int      @default(1)

  // 新增（可空/默认，兼容旧数据）
  kind        String   @default("semantic") // working/episodic/semantic/procedural
  importance  Float    @default(0.5)
  sourceRunId String?
  sourceType  String?  // conversation/document/manual/tool
  canonicalHash String? // 去重
  expiresAt   DateTime?
  lastUsedAt  DateTime?
  useCount    Int      @default(0)
  status      String   @default("active") // active/superseded/archived
  supersededBy String?

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@unique([spaceId, scope, userId, botId, path])
  @@index([spaceId, kind, status])
  @@index([spaceId, canonicalHash])
  @@map("memory_documents")
}

model MemoryEmbedding {
  id         String   @id @default(cuid())
  documentId String
  spaceId    String
  model      String   // embedding 模型 id
  dim        Int
  embedding  Unsupported("vector") // 维度在迁移时按模型确定（默认 1536）
  contentHash String
  createdAt  DateTime @default(now())
  @@unique([documentId, model])
  @@index([spaceId])
  @@map("memory_embeddings")
}

model MemoryLink {
  id        String   @id @default(cuid())
  spaceId   String
  fromId    String
  toId      String
  relation  String   // supersedes/duplicates/relates/contradicts
  score     Float?
  createdAt DateTime @default(now())
  @@unique([fromId, toId, relation])
  @@map("memory_links")
}

model MemoryAccessLog {
  id        String   @id @default(cuid())
  spaceId   String
  userId    String
  runId     String?
  query     String
  hitIds    String[]
  scores    Float[]
  createdAt DateTime @default(now())
  @@index([spaceId, createdAt])
  @@map("memory_access_logs")
}
```

**索引**

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE INDEX memory_embeddings_hnsw ON memory_embeddings
  USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX memory_documents_fts ON memory_documents
  USING gin (to_tsvector('simple', content));
```

> 维度策略：`vector` 列在迁移时确定维度；若组织使用不同 embedding 模型，按 `model` 分表或使用同维度模型。默认 1536（OpenAI 兼容），自托管可选择 768/1024。

---

## 5. 检索

### 5.1 接口

```ts
// packages/core/src/retrieval/memory-retriever.ts
export interface MemoryQuery {
  text: string;
  scope: { spaceId: string; userId?: string; botId?: string };
  kinds?: Array<"episodic" | "semantic" | "procedural">;
  limit?: number;
  minScore?: number;
  recencyBias?: number;
}

export interface MemoryHit {
  documentId: string;
  kind: string;
  path: string;
  content: string;
  score: number;         // 融合分
  vectorScore?: number;
  textScore?: number;
  rerankScore?: number;
  source?: { runId?: string; type?: string };
  updatedAt: string;
}

export interface MemoryRetriever {
  retrieve(query: MemoryQuery): Promise<MemoryHit[]>;
  index(documentId: string): Promise<void>;
  remove(documentId: string): Promise<void>;
}
```

### 5.2 混合检索（RRF）

```sql
WITH vec AS (
  SELECT document_id, 1 - (embedding <=> $1) AS score
  FROM memory_embeddings
  WHERE space_id = $2 AND model = $3
  ORDER BY embedding <=> $1
  LIMIT 40
),
txt AS (
  SELECT id AS document_id,
         ts_rank_cd(to_tsvector('simple', content), plainto_tsquery('simple', $4)) AS score
  FROM memory_documents
  WHERE space_id = $2 AND status = 'active'
    AND to_tsvector('simple', content) @@ plainto_tsquery('simple', $4)
  ORDER BY score DESC
  LIMIT 40
)
SELECT d.*, 
       COALESCE(1.0/(60 + ROW_NUMBER() OVER (ORDER BY v.score DESC)), 0)
     + COALESCE(1.0/(60 + ROW_NUMBER() OVER (ORDER BY t.score DESC)), 0) AS rrf
FROM memory_documents d
LEFT JOIN vec v ON v.document_id = d.id
LEFT JOIN txt t ON t.document_id = d.id
WHERE d.id IN (SELECT document_id FROM vec UNION SELECT document_id FROM txt)
ORDER BY rrf DESC
LIMIT $5;
```

- **RRF（Reciprocal Rank Fusion）** 对分数尺度不敏感，适合混合检索。
- 过滤：`status=active`、`expires_at is null or > now()`、作用域、kind。
- 重排：可选 `Reranker`（Cohere/BGE/自托管），失败时回退 RRF 并记录 `rerank_failed`。

```ts
export interface Reranker {
  rerank(query: string, hits: MemoryHit[], topN: number): Promise<MemoryHit[]>;
}
```

### 5.3 预算与注入

- `ContextBudget` 统一计算记忆可用 token（默认占系统提示的 10%）。
- 注入格式：`<memory kind="semantic" source="run:..." updated="...">...</memory>`。
- 冲突：同一实体多条记忆时，按 `importance + recency + confidence` 排序，并显式标注「可能过时」。
- 可解释：每条命中带来源与时间；用户可点击查看/删除。

### 5.4 检索时序图

```mermaid
sequenceDiagram
  participant A as Agent Run
  participant R as MemoryRetriever
  participant E as Embedding
  participant P as Postgres(pgvector)
  participant RR as Reranker(可选)
  participant C as ContextBuilder

  A->>R: retrieve(query, scope, kinds, budget)
  R->>E: embed(query)
  E-->>R: vector
  R->>P: 混合查询（vector + tsvector + RRF）
  P-->>R: 候选命中
  alt 启用 reranker
    R->>RR: rerank(query, hits)
    RR-->>R: 重排结果
  end
  R-->>C: MemoryHit[]（来源/分数/时间）
  C->>C: 按预算裁剪并标注来源
  C-->>A: <memory> 上下文
```

---

## 6. 记忆抽取

### 6.1 触发

| 来源 | 触发 | 抽取内容 |
| --- | --- | --- |
| 会话结束 | Run `completed` | 用户偏好、事实、决策、未完成事项 |
| 关键节点 | 工具结果/审批 | 可复用结论、失败教训 |
| 显式工具 | `memory.write` | 用户/模型指定内容 |
| 文档导入 | 上传/连接器 | 分段、摘要、实体 |
| 技能运行 | Skill 完成 | 程序性经验（可选） |

### 6.2 核心业务流程（抽取管线）

```mermaid
flowchart LR
  S["源内容"] --> SEG["分段（按语义/结构）"]
  SEG --> EXT["LLM 抽取（结构化）"]
  EXT --> NORM["规范化（实体/时间/主题）"]
  NORM --> HASH["canonicalHash"]
  HASH --> DED["去重（hash + 相似度）"]
  DED --> CONF["冲突检测"]
  CONF --> WRITE["写入 + 向量化"]
```

- 抽取输出 schema：`{kind, subject, predicate, object, confidence, validFrom, validTo, sourceQuote}`。
- 不用关键词/正则判定语义；使用 LLM + 版本化 rubric（符合 `AGENTS.md` 的 eval 规则）。
- 每条记忆必须带 `sourceRunId/sourceType`，便于追溯与删除。

---

## 7. 去重

| 层 | 方法 |
| --- | --- |
| 精确 | `canonicalHash`（规范化文本 + 作用域）唯一 |
| 近似 | 向量相似度 ≥ 0.95 → `duplicates` 链接，保留高 importance |
| 结构 | 同一 `subject+predicate` 的多个 object → 进入冲突流程 |
| 时间 | 新记忆覆盖旧值但保留 revision 与 `supersedes` |

---

## 8. 冲突处理

```ts
export interface MemoryConflict {
  subject: string;
  predicate: string;
  candidates: MemoryHit[];
}

export interface ConflictResolver {
  resolve(conflict: MemoryConflict): Promise<
    | { action: "keep"; keepId: string }
    | { action: "merge"; content: string; keepIds: string[] }
    | { action: "ask"; question: string }
  >;
}
```

- 默认策略：**保留两者并标注时间**，不静默覆盖。
- 高影响事实（权限、偏好、财务）冲突 → 询问用户。
- 所有决策写 `MemoryLink(relation=contradicts/supersedes)` 与审计。

---

## 9. 更新与过期

- **更新**：新增 revision，`supersededBy` 指向新版本；旧版本可检索但降权。
- **过期**：`expiresAt` 到期 → `status=archived`；检索默认排除。
- **衰减**：`importance *= exp(-Δt/τ)`，`lastUsedAt/useCount` 参与排序。
- **清理**：维护任务按策略删除 `archived` 超过 N 天的内容与向量。
- **删除权**：用户删除 → 立即不可检索 → 异步清理向量/版本（可审计）。

---

## 10. 用户记忆管理

- 「记忆」页面：按 kind/来源/时间浏览、搜索、编辑、删除、导出。
- 显示：来源会话、最后使用、置信度、是否可能过时。
- 同意：首次启用长期记忆需明确同意；可一键关闭（关闭后不写入，已有可按策略保留/删除）。
- 企业策略：管理员可禁止某类记忆（如个人偏好）或缩短保留期。

---

## 11. 多租户隔离

| 层 | 措施 |
| --- | --- |
| 表 | 所有记忆表带 `spaceId` |
| 查询 | 强制 `spaceId` 过滤；参数化 |
| 向量 | 索引按 `spaceId` 过滤；禁止跨 Space 近邻 |
| 缓存 | key 含 `spaceId` |
| 删除 | 按 Space 级联 |
| RLS | 建议对 `memory_documents`/`memory_embeddings` 启用（待验证生产现状） |

---

## 12. 技术选型评估

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| **Postgres + pgvector** | 复用现有 DB、事务一致、运维简单、支持混合 SQL | 超大规模（亿级）需分区/专用索引 | **推荐** |
| 外部向量库（Qdrant/Weaviate） | 高吞吐、丰富过滤 | 新基础设施、双写一致性、成本 | Phase 4 后按规模评估 |
| 仅全文检索 | 简单 | 语义召回差 | 不满足需求 |
| 仅外部 memory provider | 快速 | 供应商锁定、数据出境、不可控 | 作为可选增强，不作为核心 |

**推荐架构**：核心 pgvector；`MemoryRetriever` 接口允许多实现；外部 provider 作为 `semantic` 增强，不替代本地事实。

---

## 13. API 设计（PROPOSED）

```ts
memory: {
  search: oc.input(z.object({
    spaceId: z.string(), botId: z.string().optional(),
    query: z.string(), kinds: z.array(z.string()).optional(), limit: z.number().max(50).default(10),
  })).output(z.array(MemoryHitSchema)),

  write: oc.input(z.object({
    spaceId: z.string(), botId: z.string().optional(),
    kind: z.enum(["episodic", "semantic", "procedural"]),
    content: z.string(), path: z.string().optional(),
    expiresAt: z.string().datetime().optional(),
  })).output(z.object({ documentId: z.string(), revision: z.number() })),

  delete: oc.input(z.object({ spaceId: z.string(), documentId: z.string() }))
    .output(z.object({ ok: z.boolean() })),

  export: oc.input(z.object({ spaceId: z.string(), botId: z.string().optional() }))
    .output(z.object({ url: z.string() })),
}
```

**错误**

- `MemoryNotFound`、`MemoryConflict`（需解决）、`MemoryQuotaExceeded`、`EmbeddingUnavailable`。
- 检索失败不得静默返回空：按 `AGENTS.md` 使用 `bestEffort` 记录并显式降级（全文检索），在上下文中标注。

---

## 14. 权限设计

| 作用域 | 读 | 写 | 删除 |
| --- | --- | --- | --- |
| 用户个人 | 本人 | 本人/其 Bot（授权） | 本人 |
| Bot | 该 Bot 及其 Run | 该 Bot 的 Run | Bot 管理员 |
| Space 共享 | 成员 | 管理员/授权 Bot | 管理员 |
| 企业 | 管理员可审计 | 策略限制 | 管理员 |

- 记忆检索必须同时校验「用户能访问该 Space/Bot」。
- 导出/删除需审计。
- 不把用户个人记忆注入其他用户的 Run。

---

## 15. 测试方案

| 类型 | 用例 |
| --- | --- |
| 单元 | 分段、hash、RRF、过滤、预算 |
| 集成 | Postgres + pgvector：写入→索引→检索→删除 |
| 质量 | golden query 集，Recall@10 / nDCG；与旧 includes 对比 |
| 去重 | 精确/近似/结构冲突 |
| 冲突 | 时间覆盖、并行冲突、询问用户 |
| 过期 | TTL、衰减、清理 |
| 隔离 | 跨 Space 不可检索；删除后不可见 |
| 性能 | 10 万/100 万文档的 P95 延迟 |

**验收指标（建议）**

- Recall@10 ≥ 0.85（内部 golden 集）。
- P95 检索延迟 < 300ms（10 万文档，单实例）。
- 注入 token 不超预算；记忆相关回答的引用准确率 ≥ 0.9（LLM judge + 人工抽检）。

---

## 16. 部署与迁移

- 扩展：`CREATE EXTENSION vector`（自托管需安装 pgvector；托管 Postgres 多数支持）。
- 新增表：`memory_embeddings`、`memory_links`、`memory_access_logs`；`MemoryDocument` 加可空列。
- 回填：后台任务对现有文档生成 embedding；失败不阻塞。
- 开关：`MEMORY_RETRIEVAL_ENABLED`；先影子检索（记录对比，不影响回答），再启用。
- 回滚：关闭开关，回到 `includes` + 可选 provider。
- 部署复杂度：+1 Postgres 扩展；无新增服务。
- 迁移：所有变更可逆；embedding 可重建。

---

## 17. 结论

**DEPRECATED（建议逐步淘汰）**：把 `includes` 子串检索作为主路径、把外部 memory provider 作为唯一事实源、以及无来源标记的记忆写入，均应淘汰。

1. **核心用 pgvector**，不引入第二套数据库；外部 provider 只做增强。
2. **检索可解释**：来源、时间、分数、去重/冲突链接齐全。
3. **写入有治理**：抽取、去重、冲突、过期、用户同意。
4. **与 Runtime/编排一致**：记忆只通过 `MemoryRetriever` 进入上下文，不改变 Run 状态。

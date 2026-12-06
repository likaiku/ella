# Ella Office Phase 0 审计

审计日期：2026-12-05。本文件只读仓库，没有安装编辑器或解析器，没有加依赖，没有写迁移、技能、工具或 Office 功能，也没有提交。

证据只来自当前工作树里读到的源码、Prisma schema 和 migration。历史架构文档里的 PROPOSED 设计不当作已实现。本轮没有重跑 PostgreSQL 套件，因此“测试文件存在并写出断言”不等于“本轮执行通过”。没有任何 Univer、CasualOffice、LibreOffice、Docling、Tesseract、pdf.js、exceljs、mammoth 或 pgvector 的 PoC 被宣称通过。

## 1. Git

- 分支：`main`，跟踪 `origin/main`。
- HEAD：`ed58bba3d12ac0dc216bd8a1a8e9faf2a60b4e94`。
- 提交说明：`docs(workflows): mark Task 7 verified pieces and open retry design`（2026-12-05 21:49 +0800）。
- 工作树是脏的。与 Office 无关、且未提交的改动包括：business settings（`packages/contracts/src/business/business-settings.ts`、`packages/db/src/business/business-settings.ts`、`apps/api/src/routes/business.ts`、`appContract.business.settings`）、computer/browser、bot 面板、桌面 locale、翻译 catalog、workflow spec、以及 `packages/adapters/src/runs/tools/tool-policy.ts` 对空 `workspace` 目的地的两行放宽、`run-tool-request.ts` 省略未定义的 connector `resourceRevision` / `connectionId`。
- Office 底座（Artifact、对象存储、Graphile、Skill、工具门、RLS、预览路由）在 HEAD 里。上述未提交 diff 没有新增文档表、Office 路由或解析器。
- `docs/audit/` 在本次审计开始时是未跟踪目录，其中已有其他审计稿。本文只新增本文件。

处置：审计结论以 HEAD 上的 Office 相关文件为准；未提交的 business / computer 改动不要当成 Office 已开始。

## 2. 执行摘要

Ella 已经有一套按 Space 隔离的二进制文件：`Artifact` 行 + `ArtifactStore` 字节。上传、版本、幂等、加密、对象存储和预览都挂在这套上面。它不是 Office 文档模型。

已有、应原样复用：

- 字节存储：`ArtifactStore`、`LocalArtifactStore`、`ObjectArtifactStore`、`DeploymentArtifactStore`。
- 元数据：表 `artifacts`，版本族，`clientNonce`。
- 队列：唯一的 Graphile Worker（`BackgroundJobPayloads`）。
- 工具执行：`gateToolCall`、审批、`ExternalEffect.idempotencyKey`、审计。
- 技能：`SKILL.md` 解析、目录只给名称和描述、`skill_read` 再读正文。
- 授权：Run 冻结权限天花板 ∩ 实时撤销；PostgreSQL RLS 由 `runAsTenant` 设置 `app.space_id`。
- 前端挂载点：`/app/artifacts` 与 bot/group 里的 Pages 视图。

已经扩展：docx 与 pptx 可以上传；应用内上传和邮件入站使用可选扫描器，拒绝发生在写入之前。仍待以后扩展：体积上限、Office 预览、改名后仍是同一文档、作者级权限。版本仍是同名文件族，不是操作日志。RLS 仍是 artifact 按 Space、page 按 Space 加用户。

应新做、且这一期不定 schema 的部分：结构化文档、表格、幻灯、协同编辑、格式解析、OCR、向量索引。这些在仓库里都不存在。

最大的重复风险：再造一套文件表、再造一套对象存储、再造一套队列，或把 `Page`（机器人生成的 HTML 应用）或 `MemoryDocument`（Markdown 正文）当成 Word/Excel。

这一期不建 Office 表。文件就是 `artifacts` 的一个 family。见第 19 节。

## 3. Artifact 域与 ArtifactStore

### 3.1 契约

`packages/contracts/src/artifacts/artifacts.ts`：

- `ArtifactSchema`：`id`、`botId`、`groupId`、`runId`、`name`、`description`、`mimeType`、`size`、`version`、`createdAt`。
- `ArtifactVersionSchema`、`ArtifactWithContentSchema`（多一个 `contentBase64`）。

`packages/contracts/src/artifacts/artifacts-rpc.ts` 的 `artifactsRpc.artifacts`：

| 过程 | 输入要点 | 输出 |
| --- | --- | --- |
| `list` | `botId` | `Artifact[]`，只列该 bot、`groupId` 为空 |
| `listSpace` | 可选 `botId`、`madeByBots`、`cursor`、`limit` 1–60 | 带 `versionCount` 的分页 |
| `listVersions` | `familyId` | `ArtifactVersion[]` |
| `create` | `threadTarget` + `name`、`description`、`mimeType`、`contentBase64`、可选 `clientNonce`（1–200） | `Artifact` |
| `get` | `threadTarget` + `artifactId` | `ArtifactWithContent` |
| `getById` | `artifactId` | `ArtifactWithContent` |
| `remove` | `artifactId` | `{ ok: true }` |

同文件还有 `boards`、`tickets`、`pages`、`pageReviews`。它们是看板和机器人页面，不是 Office。

实现在 `apps/api/src/routes/content.ts` 的 `contentRoutes`，写入函数在 `apps/api/src/content/artifacts.ts`。

### 3.2 存储接口

`packages/adapter-kit/src/interfaces.ts` 的 `ArtifactStore`：

```text
put(artifact: ArtifactPut, context: AdapterContext): Promise<{ id: string; hash: string }>
get(id, context): Promise<Uint8Array>
remove(id, context): Promise<void>
describe(): AdapterDescriptor<{ stream: boolean }>
```

`put` 返回的 `hash` 在本地和对象实现里都是 `String(artifact.bytes.byteLength)`，不是内容哈希。真正的 sha256 在 `storeOwnedArtifact` 里用 `createHash("sha256")` 写入 `artifacts.hash`。

`AdapterContext` 带 `spaceId`。读密钥时若 key 的 `spaceId` 不符，抛 `ContentDecryptionError`（“Encrypted artifact belongs to another space”）。

### 3.3 MIME 与大小

`packages/contracts/src/threads/attachments.ts`：

- `ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024`。部署可用 `maxUploadSizeBytes` 覆盖（`attachmentMaxBytes`）。
- `ATTACHMENT_MAX_BASE64_LENGTH` 在解码前拒绝过大载荷。
- `ARTIFACT_NAME_MAX_LENGTH = 255`，`ARTIFACT_DESCRIPTION_MAX_LENGTH = 280`。
- 允许的非图片类型：`audio/mpeg|wav|ogg|mp4`、`video/mp4|quicktime|3gpp`、`image/heic|heif`、`application/pdf`、`text/plain|markdown|csv|html`、`application/json`、`application/vnd.ms-excel`、`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`、zip/rar/7z。
- 图片：`image/jpeg|png|webp|gif`。
- Word（`wordprocessingml.document`）和 PowerPoint（`presentationml.presentation`）已进入允许名单，与 xlsx 一样只作不透明文件。旧版 `.doc` / `.ppt` 和带宏的 `.docm` / `.xlsm` / `.pptm` 仍拒绝。
- `validateAttachmentMimeType`（`packages/core/src/messages/attachments.ts`）对不在名单里的类型抛 `AttachmentValidationError`。
- `artifactPreviewKind`：`html | markdown | pdf | image | video | text | none`。xlsx / xls / csv 以外的表格、以及 zip，都是 `none`。csv 走 `text`。

隐藏类型不进列表：`HIDDEN_ARTIFACT_MIME_TYPES`（`packages/db/src/artifacts/artifact-versions.ts`）含 MCP app HTML、step-screenshot、camera-frame。`get` 对隐藏图片抛 `IsolationError`。

### 3.4 幂等与版本

- 幂等键：`@@unique([spaceId, userId, clientNonce])`。重放走 `findReplayedArtifact`。同一 nonce 打到另一个 bot 或另一个 group 抛 `IsolationError`。group 重试允许 botId 变化，只要 `groupId` 相同。
- 没有 nonce 就不是幂等上传。
- 版本：`withResolvedArtifactVersion` 用 `pg_advisory_xact_lock`。锁和查找键是 `spaceId + botId + groupId + lower(name)`，**不含 userId**。同名、非 `standalone`、且不在隐藏 MIME 里的上一行成为 family，`version + 1`，`rootArtifactId` 指向族根。
- 唯一索引 `artifacts_family_version_key` 在 `(COALESCE(rootArtifactId, id), version)` 上（migration `20260925120000_artifact_versions`）。冲突最多重试 5 次。
- `standalone: true` 单独成族（邮件附件路径）。
- 写入顺序：先 `artifacts.put`，再插行。重放或插入失败会 `remove` 刚写入的字节。进程在 put 之后、提交之前崩溃，会留下没有行指向的对象；本地 `removeAbandoned` 只清 `rewriteFile` 留下的临时文件，不清这种孤儿。

### 3.5 扫描

`packages/adapters/src/messaging/attachment-scan.ts`：

- `AttachmentScanner.scan` → `{ clean: true } | { clean: false; reason? }`。
- `loadAttachmentScanner` 读 `ELLA_ATTACHMENT_SCANNER`。未设置则不扫描。模块必须导出 `AttachmentScanner`，加载失败则启动失败，而不是静默跳过。
- `scanAttachment` 只在 `storeInboundAttachment`（消息入站）里调用。`createOwnedArtifact`（应用内 `artifacts.create`）**不扫描**。
- 仓库里没有 ClamAV、Docling 或 Tesseract 实现。`PASS_THROUGH_SCANNER` 只是测试用的恒真实现。

处置：

| 项 | 处置 |
| --- | --- |
| `Artifact` 行 + `ArtifactStore` 字节 | 原样复用，作为 Office 文件的不透明字节层 |
| MIME / 10MiB / 预览种类 | docx/pptx 已允许上传，预览仍是 `none`（下载）。10MiB 与 base64 整包未改。xlsx 同样只能下载 |
| `clientNonce` 与同名版本族 | 原样复用上传重试；Office 的“打开某一版再保存”不能只靠同名族 |
| 扫描 | 必须扩展到用户上传路径，或明确 Office 第一期不扫 |
| 把 `Page` 或 `MemoryDocument` 当成 Office 文件 | 重复风险，不要 |

## 4. 存储适配器

`packages/adapters/src/storage/create-object-storage.ts`：

- 未设 `OBJECT_STORAGE_BUCKET` 则不用对象存储。
- `OBJECT_STORAGE_PROTOCOL` 默认 `s3`，或 `azure-blob`。其他值启动即抛错。

`objectStorageConnectionFromEnv`（`object-storage-common.ts`）：bucket、显式 access key、可选 endpoint、可选 `OBJECT_STORAGE_PREFIX`。注释写明不走 SDK 默认凭证链。凭证缺失则抛错，而不是匿名访问。

密钥与云 SDK：

| 实现 | 文件 | 对象键 | SDK |
| --- | --- | --- | --- |
| `LocalArtifactStore` | `packages/adapters/src/storage/artifacts.ts` | `{dataDir}/artifacts/{spaceId}/{uuid}`，`O_EXCL`，模式 `0o600` | 无 |
| `ObjectArtifactStore` | `artifact-store-factory.ts` | `artifacts/{spaceId}/{uuid}`，id 形如 `object:{uuid}` | 经 `ObjectStorage` |
| `S3ObjectStorage` | `packages/adapters/src/providers/object-storage/s3/s3-object-storage.ts` | 前缀 + 上述键 | `import("@aws-sdk/client-s3")` 仅在该 provider 文件 |
| `AzureBlobObjectStorage` | `.../azure-blob/azure-blob-object-storage.ts` | 同上 | `import("@azure/storage-blob")` 仅在该 provider 文件 |
| `DeploymentArtifactStore` | `artifact-store-factory.ts` | `object:` 前缀走对象存储，否则走本地；会议转写 id 前缀 `MEETING_TRANSCRIPT_STORAGE_PREFIX` 不单独存对象 | 无 |

对象存储路径始终密封（`sealArtifact`），即使数据库明文写入打开。本地存储仅在 `keys.encryptWrites` 时密封，明文文件仍可读。没有密钥时，配置了对象存储会在 `createArtifactStore` 抛错：“Storing artifacts in object storage needs content encryption keys”。

另一套字节是计算机家目录，不是聊天附件：

- `AgentHomeStore` / `LocalAgentHomeStore`（`packages/adapters/src/storage/home.ts`）。
- `home-object-store.ts` 前缀 `homes/`。注释写明 storage id 随机，对象键不包含 bot、user、space。
- 表 `agent_homes`、`computer_home_versions`。

`ObjectStorage` 接口（`put/get/list/delete`）在 `adapter-kit`，共享代码不引用 AWS/Azure 类型。

处置：Office 字节走现有 `ArtifactStore`。不要新 bucket 客户端，不要把家目录修订当成文档版本。云 SDK 保持在 `providers/object-storage/<id>/`。

## 5. 数据库：表、迁移、RLS、任务

当前产品范围叫 **Space**，不是 Workspace。migration `20260830200000_space_scope_names_and_user_credentials` 把 `artifacts.workspaceId` 改成了 `spaceId`。新表应使用 `spaceId`。

### 5.1 Office 必须复用的表

| 表 | Prisma 模型 | 角色 |
| --- | --- | --- |
| `artifacts` | `Artifact` | 文件元数据：`spaceId`、`userId`、可选 `botId`/`groupId`/`runId`、`name`、`mimeType`、`size`、`hash`、`storageKey`、`rootArtifactId`、`version`、`standalone`、`clientNonce`、`meetingSessionId` |
| `organization_knowledge_documents` | `OrganizationKnowledgeDocument` | 把已有 artifact family 登记为组织文档。字节仍在 `artifacts`。复合主键 `(artifactId, spaceId)` |
| `pages` / `page_versions` | `Page` / `PageVersion` | 机器人做的报告/看板。`source` 与编译后的 `code` 是文本，不是 Office 包 |
| `page_grants` / `page_comments` / `page_revision_requests` | 同名模型 | 按邮箱授权、评论、请求机器人改一版 |
| `memory_documents` / `memory_revisions` | `MemoryDocument` / `MemoryRevision` | Markdown 记忆。`content` 在行内，无字节存储 |
| `threads` / `messages` / `events` | `Thread` 等 | 聊天。`Thread.groupId` 唯一，一个群一个线程 |
| `chat_groups` / `chat_group_members` | `ChatGroup` / `ChatGroupMember` | 群是多个 bot。`spaceOwnerApprovals` 列默认 false |
| `runs` | `Run` | 含 `authorizationSnapshot` |
| `external_effects` | `ExternalEffect` | 工具副作用与幂等，`idempotencyKey` 唯一。也存 runtime checkpoint |
| `audit_events` | `AuditEvent` | 追加审计。schema 注释：不存消息正文或密钥，无外键 |
| `leases` | `Lease` | `withLease` 的跨进程租约 |
| `messaging_outbound` | `MessagingOutbound` | 出站消息出箱，`idempotencyKey` 唯一 |

没有 `embeddings` 表，没有 `document_revisions` 操作日志，没有 outbox 通用表。出箱是具体产品表（`messaging_outbound`、`external_effects`）加上 Graphile 的 `graphile_worker` schema。

### 5.2 RLS

基础策略在 `packages/db/prisma/migrations/20261021140000_row_level_security/migration.sql`：

- `artifacts_tenant`：`spaceId = current_setting('app.space_id')`。**不**按 `userId`。
- `artifacts_system`：`app.rls_bypass = on`。
- 同文件还打开了 `threads`、`messages`、`events`、`memory_documents`、`memory_revisions`、`secrets`、`agent_skills`、`taught_skills` 等。

`pages` 在 `20261121120000_pages/migration.sql`：tenant 策略同时要求 `spaceId` 与 `userId`。公开分享是按 `shareTokenHash` 的系统读。

应用入口：`packages/db/src/database/row-security.ts` 的 `runAsTenant` / `runAsSystem`，`set_config('app.space_id'|'app.user_id'|'app.rls_bypass'|...)`。

真实 PostgreSQL 测试存在：`packages/db/src/database/row-security.postgres.test.ts`。它插入 `artifacts`，断言无上下文时 `artifacts: []` 且写入触发行级安全错误，断言租户 A 只能看到 `artifacts: [a.spaceId]`。同目录还有 `organization-row-security.postgres.test.ts`。本轮没有执行这些测试。仓库里没有 `FORCE ROW LEVEL SECURITY`。

没有 `CREATE EXTENSION`（含 vector）的 migration。pgvector 未安装、未建索引。

处置：Office 若只是“Space 内的文件”，复用 `artifacts` 的 RLS。若要“只有作者和被分享的人”，现有 artifact 策略不够，`pages` 的用户级策略更接近，但不能把页面表拿来存 xlsx。向量表不要在 pgvector 门禁通过前加入 schema。

## 6. Worker / 队列

只有一套：Graphile Worker。

- 任务名是 `BackgroundJobPayloads` 的键（`packages/adapter-kit/src/types.ts`），例如 `run.continue`、`page.revise`、`routine.wakeup`、`history.compact`、`messaging.send`、`messaging.inbound_settle`、`workflow.execute_node`、`secret.cleanup`。
- 注册：`packages/adapters/src/runs/wakeups/wakeup.ts` 的 `launchRunner` 把 `BackgroundJobHandlers` 填进 `taskList`，调用 `graphile-worker` 的 `run`。workload 可把交互 run 与 `run.continue` 拆开。
- 载荷校验：`packages/adapter-kit/src/background-jobs.ts` 用 Zod 映射每个任务名。
- 重试：Graphile `attempts` / `max_attempts`。`RetryJobLaterError` 会把 `run_at` 推到不早于要求的延迟。
- 取消：worker `stop` 会放弃尚未开始的认领；run 取消是 run 生命周期，不是第二条队列。`noHandleSignals: true`，避免 Graphile 抢 SIGTERM。
- 幂等：任务 payload 不替代业务键。副作用用 `ExternalEffect.idempotencyKey`、`MessagingOutbound.idempotencyKey`、`artifacts.clientNonce`。
- 权限：`createBackgroundJobHandlers` 的 `asOwner` 先用系统读找出 `{ spaceId, userId }`，再 `runAsTenant`。注释写明这样 RLS 会把任务留在所有者的 Space。任务载荷不是一张可信任的权限票据。

处置：Office 的解析、导出、病毒扫描重试都应注册为新的 `BackgroundJobPayloads` 成员，并走 `asOwner`。不要 Bull、不要第二张 jobs 表、不要让客户端轮询任务状态。主路径仍是提交后直接做，Graphile 只做崩溃备份（见 `AGENTS.md`）。

## 7. Skill 运行时

两套技能，都不是 Office 插件运行时：

| | Agent skill | Taught skill |
| --- | --- | --- |
| 表 | `agent_skills`（`AgentSkill`） | `taught_skills` |
| 格式 | `SKILL.md`：YAML frontmatter 的 `name`、`description`，其余键保留 | 录制 playbook |
| 解析 | `parseSkillMd`，`packages/core/src/skills/agent-skill.ts` | 另一套 RPC |
| 来源 | `user` \| `builtin` \| `plugin`。后两者 `readOnly` | 单个 bot |
| 正文上限 | 100_000 字符；name ≤ 80；description ≤ 2000 | — |
| 旁路文件 | `AgentSkill.files` JSON，相对路径；`skill_read` 只接受精确键 | — |

`SKILL.md` 不在仓库根的单一目录。位置是：

- 内置：`packages/adapters/src/tools/builtin-skills.prompt.ts` 的 `BUILTIN_AGENT_SKILLS`。
- 用户：行 `agent_skills.content`。
- 插件：导入路径形如 `skills/<name>/SKILL.md`（插件安装器与 `packages/testkit` fixture）。安装后内容进 `agent_skills`，`source = plugin`。

发现与匹配：

- 目录指令 `formatSkillsCatalogInstruction` 只放 `- name: description`，并要求匹配时调用 `skill_read`。
- 组装点：`run-assembly-context.ts` 的 `agentSkillsLine`。
- 用户可用 `/Name` 强制；routine 用 `@Name`，触发时展开（`formatForcedSkillPrompt`）。
- 列表查询 `omit: { files: true }`，旁路文件一次读一个。这是现有的渐进加载。
- 工具：`skill_read`、`skill_create`、`skill_update`、`skill_delete`（`SKILL_TOOL_NAMES`）。消息渠道 run 会拿掉这些工具。
- 可见性：`availableInSpace`，可 `allSpaces` 或 `agent_skill_spaces`。
- 版本：无 revision 表。更新覆盖 `content`，只有 `updatedAt`。
- 权限：读写受 Space 可用性和 `readOnly` 约束，并走同一工具门。没有独立的 skill 权限清单或 checksum 字段。
- 审计：变更新工具调用走 `gateToolCall` 的审计；没有单独的 skill 审计表。
- 评估：`skillsRpc.skills.testRun` 只对 taught skill 开一个 run。Agent skill 没有版本化评测。仓库规则要求自然语言评测用 LLM rubric，不能用关键词。

处置：Office 的“如何编辑一份表”可以是一条 agent skill，复用目录 + `skill_read`。不要做第二套 skill 加载器。技能正文不能代替工具授权。技能版本和评测是后话，不挡文件 schema，但会挡“可发布的 Office skill”。

## 8. 工具注册

没有一个中央 `ToolRegistry` 类。内置工具是 `packages/adapters/src/tools/builtin.tool-definition.ts` 的 `builtinAgentTools`：`name`、`description`、JSON `inputSchema`。选择在 `selectToolsForRun`（`run-tool-selection.ts`）。

连接器和 MCP 走懒加载目录（`lazy-tool-catalog.tool-definition.ts`）：`*_search_tools`、`*_load_tool`、`*_execute_tool`。参数用 `parseConnectorToolArgs`：`z.fromJSONSchema` + `safeParse`。`patternProperties` 加 `additionalProperties: false` 会被拒绝。

一次调用的路径：

1. 模型给出工具名和参数。
2. `resolveToolRequest`（`run-tool-request.ts`）。
3. `gateToolCall`（`run-tool-gate.ts`）：`authorizeToolCall`、`evaluateToolPolicy`、审批、`auditToolRequested` / `auditToolDenied` / `auditToolApproved`。
4. 变更类副作用用 `toolEffectIdempotencyKey(runId, toolName, args, occurrence)`，写入 `ExternalEffect`。模型的 tool-call id 不进入键。
5. 认领前再次 `authorizeToolCall`。审计写失败则工具不执行。

审批规则在 `@ella/core`（`toolRequiresApproval` 等）和 `ActionApprovalRule`。群线程里，带外发草稿的连接器不能 `allowOutgoingDraft`（`run-tool-gate.ts` 要求 `!ctx.thread.groupId`）。

文档工具若要接上：新增 `*.tool-definition.ts`，放进 `builtinAgentTools` 或连接器目录，让 `gateToolCall` 看见它。读写字节调用 `ArtifactStore`，不要在工具里直接打开桶。变更保存使用 `toolEffectIdempotencyKey`。只读工具标记 `readOnly`，避免误进审批。

处置：原样复用这扇门。重复风险是 Office 工具绕过 `gateToolCall` 直接写存储。

## 9. 群线程与多 agent 权限天花板

群模型：

- `ChatGroup` 属于一个 Space 和一个 `userId`。成员是 `ChatGroupMember`（bot），不是一群人类协作者。
- 一个群一个 `Thread`（`groupId` 唯一）。
- 群里的文件：`Artifact.groupId`。`getSpaceArtifact` 按 `groupId + spaceId` 读。
- 群里的页面：`Page.groupId`。

工具面：

- `filterBuiltinToolsForThread`：群里去掉 `message_bot`，改走 `handoff_to_bot`（`run-tools-messaging.ts`）。
- `loadGroupContext` 把其他成员的 id、name、description 写进提示，不写权限。
- 群里不提供 `call_user`。

权限天花板（这是代码里的 ceiling，不是群成员权限的交集）：

- `authorizeToolCall`（`tool-authorization.ts`）读 Run 的 `authorizationSnapshot`。
- 天花板 = 快照里的 `roleIds`、`departmentIds`、`effectivePermissions`、`policyVersion`。
- 实时成员资格仍要在；撤销立即生效。后来新增的授权不能抬过冻结天花板。
- 来源标记：`live` | `frozen_ceiling` | `child_ceiling`（子 run / helper）。
- 子 run 由 `createDelegatedRunAuthorizationSnapshot` 收窄，不是群里每个 bot 各有一套组织角色。

`ChatGroup.spaceOwnerApprovals` 和 contracts 里的同名字段存在，但 TypeScript 里没有第二处读写。它**没有**接到 `gateToolCall`。不能把它描述成已生效的群审批开关。

处置：Office 若挂在群聊天里，复用 `groupId` 和冻结天花板。不要做“取所有 bot 权限的最小值”的第二套 PDP，除非产品明确要求，并且那会是新策略而不是现成行为。人类之间的协同编辑名单也不在 `chat_group_members` 里。

## 10. 授权与 RLS

两层，都要留着：

1. 应用层：RPC `authed`、`IsolationError`（跨 Space 或跨 bot 的 artifact 读）、Run 快照天花板、工具门。
2. 数据库层：`runAsTenant` + 策略。系统任务用 `runAsSystem`，旁路键在 `app.rls_bypass_key`。

Artifact 的应用层比 RLS 更细：`getOwnedArtifact` 还要求 `botId` 且 `groupId` 为空；`getSpaceArtifact` 要求 `groupId`。RLS 只保证 Space。同一 Space 的另一个成员，若请求打到租户上下文，策略本身不按用户挡住 `artifacts`。

页面则是 Space **并且** `userId`，另有 `page_grants`。

真实 Postgres RLS 测试：有，见第 5.2 节。本轮未跑。没有 FORCE RLS。

处置：新文档表必须在同一 PR 里 `ENABLE ROW LEVEL SECURITY`，并在 `row-security.postgres.test.ts` 这类真实 Postgres 测试里做跨 Space 负例。只在应用层 `where: { spaceId }` 不够。

## 11. 模型适配器

本地与外部都已存在，且都只服务对话/决策，不服务“保存文件”：

- 本地环回：`packages/adapters/src/models/local-model-endpoint.ts`。发现 `127.0.0.1:11434`（Ollama）和 `:1234`（LM Studio），只接受 localhost，不走代理、不跟随重定向。`pi-local-provider.ts` 把本地服务器放在直连路由。
- 选择与外部协议：`packages/adapters/src/models/model-provider-registry.ts`、`model-selection.ts`，运行时在 `packages/adapters/src/runtime/pi/`。provider id 留在 adapter 内。
- 桌面本机模型另有 `local-device-model-fetch.ts` 与 host computer 协议。

`createOwnedArtifact` / `storeOwnedArtifact` 只做校验、`ArtifactStore.put` 和插行，不调用模型。`pages.rename`、`pin`、`setVisibility`、`remove` 同样不需要模型。`page.revise` / `askRevision` 会排队让机器人改页面，那条路径需要模型。

处置：Office 的打开、编辑、保存必须走与 `artifacts.create` 同类的确定性 API。模型只用于“请机器人改这份文档”的工具，失败不能挡住用户自己保存。不要把本地模型当成解析器。

## 12. 前端路由与预览

`apps/web/src/App.tsx`：

- `/app`、`/app/:botId`、`/app/g/:groupId`：`ShellPage`。
- `/app/board`：看板。
- `/app/artifacts`、`/app/artifacts/:artifactId`：`ArtifactsPage`（`apps/web/src/pages/space/Artifacts.tsx`），懒加载，在 `CallLayout` 下。
- `/p/:slugToken`：`SharedPagePage`，公开页面不是文件。
- `/app/x/:linkId`：导航链接。

Pages 没有顶层路由。`PagesList` 挂在 bot 面板视图 `view === "pages"`（`bot-panel.tsx`）和群侧栏（`side-panel.tsx`）。

预览（`ArtifactPreview` / `ArtifactFileCard.tsx`），与 `artifactPreviewKind` 一致：

| 种类 | 实现 |
| --- | --- |
| html | `SandboxedHtmlViewer`，并提示与账号隔离 |
| markdown | `ChatMarkdown` |
| text | `<pre>` |
| pdf | `PdfViewer`：`iframe` + blob URL（`useObjectUrl`）。不是 pdf.js |
| video / image | 元素预览 |
| none | 文案要求下载。xlsx 落在这里 |

没有富文本编辑器、表格编辑器或幻灯编辑器组件。

Office 页面应挂在现有 shell 旁：要么 `/app/artifacts/:artifactId` 的预览分支，要么与 Pages 一样的 shell 视图。不要新的应用外壳。第一期若只增加下载，不必新路由。

## 13. 新文档 API 的契约写法

现成模式：

1. Zod 契约放在 `packages/contracts/src/<topic>/`，过程用 `@orpc/contract` 的 `oc`。
2. 在 `packages/contracts/src/rpc/app-contract.ts` 的 `appContract` 里展开，与 `artifactsRpc` 相同。
3. 处理器在 `apps/api/src/routes/`，通过 `authed.<namespace>.<procedure>.handler`。
4. 领域错误扩展 `@ella/core` 的 `ClientError`（例如 `ArtifactListCursorError`、`AttachmentValidationError`、`IsolationError`）。路由不要在 `catch` 里构造 RPC 错误。
5. 变更后用现有 realtime：`publishSpaceChange`。客户端不轮询。`space-changes.ts` 已把 `artifacts` 映到 `["artifacts", "listSpace"]`。
6. 字节仍走 `ArtifactStore`；RPC 可以像今天一样用 `contentBase64`，但 10MiB 上限和 base64 膨胀已经写在契约旁。更大的 Office 包要改限额，而不是在路由里另开一条无上限上传。

若文档元数据不是 `Artifact`，新 RPC 仍应引用 `storageKey` / artifact id，避免两份字节。

## 14. 可观测性，以及不能记录的内容

日志：`packages/logging/src/logger.ts` 在写出前 `redactBindings` + `redactSensitiveText`。

`packages/logging/src/redaction.ts` 的 `REDACT_KEYS` 包含：`email`、`prompt`、`message`、`messages`、`body`、`content`、`text`、`blocks`、`parts`、`input`、`output`、`stdout`、`stderr`、`arguments`、`transcript`、`completion`、`html`、`markdown`、`query`、`headers`。密钥形态（password、secret、token、authorization、cookie、credential、api key）和邮箱地址会被擦掉。Windows/POSIX 用户目录路径也会被擦。

`AuditEvent` 的 schema 注释：追加写，不存消息正文或密钥；标签在写入时复制。

Office 后续日志可以记：文档 id、space id、mime、字节长度、版本号、工具名、成败、job 名。不能记：文件字节、base64、单元格内容、文档正文、提示词、对象存储密钥、扫描器若返回的样本、分享 token。`shareTokenHash` 可以进数据库，明文 token 只能进 secret store（页面链接已是这个模式：`Page.shareSecretId`）。

## 15. 依赖清单

在 `package.json`、源码 import 和 `pnpm-lock.yaml` 的包名里查找。lockfile 里的 `universalify`、`@electron/universal`、`dayjs` 不是 Univer。

| 名称 | 仓库中 |
| --- | --- |
| univer | 无 |
| prosemirror | 无 |
| yjs | 无 |
| hocuspocus | 无 |
| exceljs | 无 |
| pptx / pptxgenjs | 无 |
| pdfjs / pdfjs-dist | 无。PDF 是浏览器 iframe |
| docling | 无 |
| tesseract | 无 |
| libreoffice | 无。sandbox Dockerfile 测试还断言镜像不含该字符串 |
| pgvector | 无扩展、无镜像、无 embedding 表。只出现在设计文档 |
| mammoth | 无 |

处置：这些都是“未引入”。Phase 0 不安装。以后每个解析器只许出现在 adapter provider 目录，并用离线样本测试，不能在共享契约里写厂商名。

## 16. 分项处置

| 区域 | 现状 | 原样复用 | 必须扩展 | 新模块 | 重复风险 |
| --- | --- | --- | --- | --- | --- |
| 字节 | `ArtifactStore` 三实现 | 是 | 更大对象的上传方式（今天整包 `Uint8Array`） | 否 | 第二套桶客户端 |
| 元数据 | `artifacts` + 同名版本族 | 是，当不透明文件 | 限额、作者级 ACL、结构化修订。MIME 已含 docx/pptx/xlsx | 这一期不要新表 | `pages` / `memory_documents` 并行存 Office |
| 知识登记 | `organization_knowledge_documents` | 可指向 family | 无解析 | 否 | 再建文档主表 |
| 队列 | Graphile + `asOwner` | 是 | 新任务名 | 否 | 第二队列 |
| 技能 | 目录 + `skill_read` | 是 | 版本/评测以后再说 | 否 | 技能当权限 |
| 工具 | `gateToolCall` + Zod JSON Schema | 是 | 文档工具定义 | 工具文件，不是新运行时 | 绕过审批写盘 |
| 群 | 一线程、bot 成员、冻结天花板 | 是 | `spaceOwnerApprovals` 未接线，不要假装它生效 | 人类协作者名单若需要，是新模型 | 按 bot 交集再做一套 PDP |
| RLS | Space 级 artifact；用户级 page；有 Postgres 测试 | 测试方式 | 新表策略 + 负例 | 否 | 只靠应用层 where |
| 模型 | 本地与外部适配器 | 对话用 | 保存路径保持无模型 | 否 | 保存依赖模型 |
| 预览 | 六种 kind + iframe PDF | 是 | xlsx/docx/pptx 预览 | 编辑器 UI | 在页面里嵌未审计的脚本 |
| 向量 | 无 | — | — | 检索单独立项，且受 pgvector 门禁 | 为 Office 偷偷建 embedding 表 |

## 17. 建议的 Phase 1 范围

Phase 1 只做**已有文件管线能表达的那一层**，并且先写决定、再写 schema：

1. 已按推荐默认选定：Office 文件就是 `Artifact` family。docx 与 pptx 已加入允许的 MIME 和扩展名推断；预览仍是 `artifactPreviewKind` 的 `none`。限额未改。
2. 保存 API 复用 `artifacts.create` 的 nonce、版本锁和 `ArtifactStore`，不调用模型。
3. 若要做“文档”这个词，只增加指向 `artifacts.id` 的登记（`organization_knowledge_documents` 已是这个形状），不复制字节。
4. 新工具只作为 `*.tool-definition.ts`，经 `gateToolCall`。
5. 路由挂到 `/app/artifacts` 或 shell 的一个视图。
6. 迁移若新增表：同 PR 加 RLS 和 Postgres 负例；遵守上一版仍能跑的迁移规则。

明确不做：编辑器集成、解析器、OCR、协同、向量、第二存储、第二队列。

## 18. 现在不要做

- 不要安装或封装 Univer、CasualOffice、LibreOffice、Docling、Tesseract、pdf.js、exceljs、mammoth、yjs、Hocuspocus、ProseMirror。
- 不要加 pgvector 或 embedding 表。
- 不要把 `PageVersion.source` 当成 docx，不要把 `MemoryDocument.content` 当成表格。
- 不要把 `AgentHome` / `homes/` 对象当成用户文档库。
- 不要新的 job 框架、outbox 框架或轮询。
- 不要让保存依赖模型调用。
- 不要在群里用未接线的 `spaceOwnerApprovals` 当安全边界。
- 不要把入站扫描说成所有上传都已扫描。
- 不要宣称任一外部编辑器或解析器 PoC 已通过。本轮没有这样的 PoC。

## 19. 挡住 Phase 1 schema 的问题

下面每一条都会改变表。未回答前，Phase 1 **不应建 Office 专有表**。

1. 已决定：一份 Office 文件是 `artifacts` 的一个 family。稳定 id 是族根。改名仍是同一文档这件事还没做，当前仍按同名成族。
2. 已决定：这一期修订是整包新版本。操作日志和 yjs 不在这一期。
3. ACL 粒度仍是 Space（artifact RLS）。作者级、邮箱授予没有做。
4. 已决定并落地：只放宽 docx/pptx/xlsx 的不透明上传。可编辑结构没有做，没有新表。
5. 体积：10MiB 和整包 base64 是否接受？不接受则上传契约要变，存储键可以不变。
6. 已决定：应用内上传和邮件入站使用同一个可选扫描器。未配置扫描器时仍保存文件。拒绝发生在写入之前，不记录扫描状态列。
7. 文档搜索是否属于 Phase 1？若是，则被 pgvector 未安装挡住，不能把向量列写进第一张迁移。

1–4 和 6 已按不透明文件决定。这一期没有新表。体积上限和文档搜索仍未做。

## 20. PoC 积压

第 1、2、6 项已有通过的单元测试。第 3、4、5、7 项没有通过记录，也还不能开始。顺序按“不改 schema 也能证伪”：

1. 预览挂载已核对，没有新页面。`artifactPreviewKind` 为 `none` 的 docx、xlsx、pptx 在文件卡片上只有下载，不打开预览。PDF 走 `PdfViewer`，是 `iframe` 加 blob URL，不是 pdf.js。`Artifacts.tsx` 的 `ArtifactPreview` 用同一套种类：`none` 显示下载说明，`pdf` 用同一个阅读框。浏览器没有打开。
2. 离线样本已改写为当前决定：docx、pptx、xlsx 被 `validateAttachmentMimeType` 接受；`.doc`、`.ppt` 和宏文件被拒绝；三者的 `artifactPreviewKind` 都是 `none`。断言在 `packages/core/src/messages/attachments.test.ts` 和 `packages/contracts/src/threads/attachments.test.ts`。pdf 的预览种类仍是 `pdf`（iframe，不是 pdf.js）。
3. 选定编辑器之后，再单独立项评估 Univer 或同类库的包体、许可证和 sandbox。本审计不选库。
4. 解析器候选（mammoth、exceljs、pdf.js、LibreOffice、Docling、Tesseract）各自的离线样本与“解析失败不写回原文”策略。未引入前没有结果。
5. 协同：只有在第 19 节问题 2 选择操作日志或 CRDT 之后，才评估 yjs。当前没有服务端协同进程。
6. 扫描已接到 `createOwnedArtifact`：`scanAttachment` 在 `ArtifactStore.put` 之前运行。拒绝抛出校验错误，测试断言 `put` 没有被调用。邮件入站和消息入站共用 `mount-http` 里加载的同一个扫描器。未配置时行为与以前相同。没有调用外网扫描器。
7. pgvector：沿用知识库审计已写明的环境门禁。Office 搜索 PoC 不得在门禁前开始。

## 21. 本轮未验证

- 附件 MIME、预览种类、选择器和 `createOwnedArtifact` 扫描拒绝已跑过，5 个测试文件共 139 条通过。文件卡片和 PDF 阅读框另有 31 条通过。没有打开浏览器。
- 没有执行 `row-security.postgres.test.ts` 或 artifact Postgres 测试。
- 没有启动 Web、没有打开 `/app/artifacts`。
- 没有用真实对象存储或本地磁盘走一遍 put/get。
- 工作树里其他未提交改动未纳入 Office 行为结论。

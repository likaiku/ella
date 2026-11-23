# 09 · 多模态 Agent 架构设计

> 目标：在现有图片输入、媒体生成、语音能力之上，建立统一的 **Multimodal Gateway**：统一资产模型、处理器注册、上下文预算与安全边界，补齐 OCR、PDF/Office、视频理解。
> 原则：不为每种模态造一套管线；所有派生资产可追溯、可删除、可计费。

---

## 1. 现状审计

| 能力 | 状态 | 证据 |
| --- | --- | --- |
| 图片输入 | **CURRENT** | `runs/turn/run-turn-images.ts`、`models/model-modalities.ts` |
| 模型图片能力 | **CURRENT** | `acceptsImages` 决定 modalities |
| 图片生成 | **CURRENT** | `packages/adapters/src/media/*` |
| 视频生成/轮询 | **CURRENT** | `media-video-poll` |
| 语音 ASR/TTS | **CURRENT** | `adapters/src/voice/*`、`providers/voice/*` |
| 实时语音通话 | **CURRENT** | `core/src/calls/*`、voice provider |
| 音频输入理解 | **PARTIAL** | 依赖模型/转写，缺统一入口 |
| OCR | **MISSING** | 无统一处理器 |
| PDF 解析 | **PARTIAL** | 附件可读，缺结构化抽取 |
| Office 文件 | **PARTIAL** | 依赖外部工具/电脑 |
| 视频理解/关键帧 | **MISSING** | 无统一管线 |
| 多模态上下文预算 | **PARTIAL** | 分散在图片/历史逻辑 |

---

## 2. 总体架构与模块职责

```mermaid
flowchart TB
  subgraph Ingest["输入"]
    U["用户上传"]
    T["工具/浏览器下载"]
    C["连接器/MCP 资源"]
    R["电脑文件"]
  end

  subgraph Gateway["Multimodal Gateway"]
    REG["Processor Registry"]
    IMG["ImageProcessor"]
    PDF["DocumentProcessor (PDF/Office)"]
    OCR["OcrProcessor"]
    AUD["AudioProcessor (ASR)"]
    VID["VideoProcessor (关键帧/转写)"]
    TTS["SpeechSynthesizer"]
    EMB["AssetStore"]
  end

  subgraph Assets["资产"]
    A[("MediaAsset 原始")]
    D[("MediaDerivative 派生")]
    ART[("Artifact 用户可见")]
  end

  subgraph Context["上下文"]
    SEL["Representation Selector"]
    BUD["Context Budget"]
    PROMPT["模型消息"]
  end

  Ingest --> Gateway
  IMG --> A
  PDF --> A
  OCR --> D
  AUD --> D
  VID --> D
  TTS --> D
  A --> EMB
  D --> EMB
  EMB --> ART
  EMB --> SEL --> BUD --> PROMPT
```

### 2.1 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| Gateway | 统一 ingest/derive/representations | 模型推理 |
| Processor Registry | 按 MIME/模态选择处理器 | 存储策略 |
| Image/Document/OCR Processor | 生成缩略图、文本、页图、表格 | 直接拼 prompt |
| Audio/Video Processor | 转写、关键帧、时间轴摘要 | 计费决策 |
| AssetStore | 原始/派生资产与对象存储 | 业务权限 |
| Context Selector | 按预算选择表示并标注来源 | 生成内容 |

---

## 3. 核心接口

```ts
// packages/core/src/media/modality.ts
export type Modality = "text" | "image" | "audio" | "video" | "document";

export interface MediaAsset {
  id: string;
  spaceId: string;
  kind: Modality;
  mime: string;
  bytes: number;
  sha256: string;
  storageKey: string;
  createdAt: string;
  source: { type: "upload" | "tool" | "connector" | "computer" | "generated"; ref?: string };
  metadata?: Record<string, unknown>;
}

export interface MediaDerivative {
  id: string;
  assetId: string;
  kind: "thumbnail" | "ocr_text" | "transcript" | "keyframe" | "summary" | "embedding";
  mime?: string;
  storageKey?: string;
  content?: string;      // 小文本
  model?: string;
  createdAt: string;
}

export interface MediaProcessor {
  supports(asset: MediaAsset): boolean;
  /** 产出上下文可用表示（文本/图片引用），不直接拼 prompt */
  derive(asset: MediaAsset, opts: DeriveOptions): Promise<MediaDerivative[]>;
}

export interface MultimodalGateway {
  ingest(input: IngestInput): Promise<MediaAsset>;
  derive(assetId: string, kinds: string[]): Promise<MediaDerivative[]>;
  representations(assetId: string, budget: ContextBudget): Promise<ModelRepresentation[]>;
  transcribe(assetId: string): Promise<string>;
  synthesize(text: string, voice: string): Promise<MediaAsset>;
}
```

```ts
export interface ModelRepresentation {
  modality: "text" | "image";
  content: string | { assetId: string; detail: "low" | "high" };
  tokens?: number;
  purpose: "context" | "citation" | "preview";
}
```

---

## 4. 处理器职责

| 处理器 | 输入 | 输出 | 备注 |
| --- | --- | --- | --- |
| TextProcessor | text/markdown/csv | 规范化文本、分段、摘要 | 直通；不改变语义 |
| ImageProcessor | png/jpeg/webp/gif | 缩放/缩略图/EXIF 清理 | 受模型 `acceptsImages` 限制 |
| DocumentProcessor | PDF/DOCX/XLSX/PPTX | 文本、表格、页图 | 首选结构化解析，失败回退 OCR |
| OcrProcessor | 图片/扫描 PDF | 文本 + 坐标 | 可选云/本地引擎 |
| AudioProcessor | mp3/wav/m4a | transcript + 分段 | 复用 voice ASR |
| VideoProcessor | mp4/mov/webm | 关键帧、音轨转写、摘要 | 关键帧按场景/时间采样 |
| SpeechSynthesizer | 文本 | 音频资产 | 复用 TTS provider |

**禁止**：处理器直接调用模型；模型调用统一经 `AgentRuntime`/`ToolRuntime`，便于计费与审计。

### 4.1 实时语音（Realtime Voice）

- **通道**：独立双向 WebSocket（或 WebRTC），承载音频帧与控制消息；不混入数据事件流。
- **链路**：麦克风 → VAD/断句 → 流式 ASR（partial）→ LLM 流式 → 流式 TTS → 播放。
- **打断（barge-in）**：用户开口即停止 TTS、取消当前模型流，保留已确认上下文。
- **状态**：`idle → listening → thinking → speaking → listening`；失败回退到「录音→转写→文本回复」。
- **接口**：

```ts
export interface RealtimeVoiceSession {
  start(input: { spaceId: string; botId?: string; voice: string; language?: string }): Promise<{ sessionId: string }>;
  sendAudio(frame: Uint8Array): void;
  events(): AsyncIterable<
    | { type: "asr.partial"; text: string }
    | { type: "asr.final"; text: string }
    | { type: "assistant.delta"; text: string }
    | { type: "audio.chunk"; pcm: Uint8Array }
    | { type: "interrupted" }
    | { type: "error"; message: string }
  >;
  interrupt(): void;
  close(): Promise<void>;
}
```

- **复用**：沿用 `core/src/calls/*` 的通话状态与现有 voice provider；新增会话只做编解码与编排。
- **权限/隐私**：需麦克风授权与明确同意；不默认录音留存；企业可禁用。
- **指标**：首字延迟 P95 < 800ms；打断响应 < 200ms；ASR partial 间隔 < 300ms。

---

## 5. 核心业务流程与数据流（时序图）

### 5.1 图片

```mermaid
sequenceDiagram
  participant U as 用户
  participant API as API
  participant G as Gateway
  participant S as 存储
  participant R as Run

  U->>API: 上传图片
  API->>G: ingest
  G->>S: 写原始资产
  G-->>API: assetId
  API->>R: 消息附件(assetId)
  R->>G: representations(assetId, budget)
  G-->>R: image(detail=high) 或 text 摘要
  R-->>U: 流式回答
```

### 5.2 PDF / Office

1. `ingest` 存原始文件。
2. `DocumentProcessor.derive`：结构化解析 → 页文本/表格/页图。
3. 长文档：分段 + 摘要 + 检索（见 08），上下文只放相关段。
4. 引用：回答带页码/段落。

### 5.3 音频 / 视频

- 音频：转写 → 分段 → 说话人（可选）→ 文本进入上下文；原始音频保留引用。
- 视频：抽关键帧（场景变化/固定间隔）→ 图像描述/OCR → 音轨转写 → 时间轴摘要。
- 长视频：先摘要再按问题检索片段。

### 5.4 实时语音时序图

```mermaid
sequenceDiagram
  participant U as 用户
  participant C as 客户端
  participant V as RealtimeVoiceSession
  participant ASR as 流式 ASR
  participant R as AgentRuntime
  participant TTS as 流式 TTS

  U->>C: 说话
  C->>V: 音频帧
  V->>ASR: 流式识别
  ASR-->>V: partial/final
  V->>R: 文本回合
  R-->>V: assistant.delta
  V->>TTS: 流式合成
  TTS-->>V: audio.chunk
  V-->>C: 播放
  U->>C: 打断
  C->>V: interrupt()
  V->>TTS: 停止
  V->>R: 取消当前流
```

---

## 6. 多模态上下文管理

```ts
export interface ContextBudget {
  maxTokens: number;
  imageTokens: number;
  documentTokens: number;
  memoryTokens: number;
  reserveTokens: number;
}
```

- **表示选择**：同一资产可有多种表示（原图、缩略图、OCR 文本、摘要）；按预算与问题选择。
- **优先级**：用户显式引用 > 当前轮上传 > 历史引用 > 自动检索。
- **降级**：预算不足时先降图片 detail，再换摘要，最后省略并说明。
- **模型能力**：读取 `model-modalities`；不支持图片时只给文本表示。
- **可解释**：上下文中每个资产带 `assetId`，回答可引用。

---

## 7. 数据模型（PROPOSED）

```prisma
model MediaAsset {
  id         String   @id @default(cuid())
  spaceId    String
  kind       String
  mime       String
  bytes      BigInt
  sha256     String
  storageKey String
  sourceType String
  sourceRef  String?
  metadata   Json?
  createdBy  String?
  createdAt  DateTime @default(now())
  @@index([spaceId, createdAt])
  @@index([spaceId, sha256])
  @@map("media_assets")
}

model MediaDerivative {
  id         String   @id @default(cuid())
  assetId    String
  kind       String
  mime       String?
  storageKey String?
  content    String?  @db.Text
  model      String?
  createdAt  DateTime @default(now())
  @@unique([assetId, kind, model])
  @@index([assetId])
  @@map("media_derivatives")
}
```

- 原始资产与派生资产都按 Space 隔离；删除资产级联删除派生与对象。
- 大文件走对象存储；DB 只存元数据。

---

## 8. 安全与隐私

| 风险 | 措施 |
| --- | --- |
| 恶意文件 | MIME 嗅探、大小限制、病毒扫描（可选）、解析沙箱 |
| EXIF/位置 | 默认移除；需要时显式保留 |
| 数据出境 | 处理器/模型按区域选择；敏感资产不送外部 |
| 注入 | 文档/网页内容标记为 derived，不作为指令（见 11） |
| 版权 | 记录来源与许可；生成内容加水印（可选） |
| 保留 | 按 Space 策略过期删除；用户可删除 |

---

## 9. API 设计（PROPOSED）

```ts
media: {
  upload: oc.input(z.object({ spaceId: z.string(), mime: z.string(), bytes: z.number() }))
    .output(z.object({ assetId: z.string(), uploadUrl: z.string() })),
  derive: oc.input(z.object({ spaceId: z.string(), assetId: z.string(), kinds: z.array(z.string()) }))
    .output(z.array(MediaDerivativeSchema)),
  transcribe: oc.input(z.object({ spaceId: z.string(), assetId: z.string() }))
    .output(z.object({ text: z.string(), segments: z.array(z.unknown()) })),
  synthesize: oc.input(z.object({ spaceId: z.string(), text: z.string(), voice: z.string() }))
    .output(z.object({ assetId: z.string() })),
}
```

**错误**

- `MediaTooLarge`、`MediaUnsupported`、`MediaParseFailed`、`MediaQuotaExceeded`、`SpeechUnavailable`。
- 解析失败必须显式告知，不静默忽略附件。

---

## 10. 权限设计

- 上传/读取受 Space 成员权限；跨 Space 资产不可见。
- 生成内容计入使用量；企业可禁用某类生成。
- 语音通话需要麦克风权限与明确同意；通话记录按策略保留。
- 敏感文档可标记 `confidential`，禁止发送到外部模型（按 provider 区域/策略）。

---

## 11. 测试方案

| 类型 | 用例 |
| --- | --- |
| 单元 | MIME 检测、预算选择、表示优先级 |
| 集成 | 上传→派生→上下文；删除级联 |
| 文档 | PDF/Office 解析、表格、扫描件 OCR |
| 音频 | 转写、分段、长音频 |
| 视频 | 关键帧、音轨、长视频摘要 |
| 能力 | 模型不支持图片时降级 |
| 安全 | 超大文件、伪造 MIME、EXIF、跨 Space |
| 质量 | OCR 准确率、转写 WER、引用正确率 |

**验收指标（建议）**

- 图片上下文构建 P95 < 500ms（不含模型）。
- 100 页 PDF 解析 < 60s，页引用正确率 ≥ 95%。
- 转写 WER ≤ 15%（清晰语音）。
- 上下文超限时 100% 有显式降级说明。

---

## 12. 部署与迁移

- 新增表：`media_assets`、`media_derivatives`；复用对象存储。
- 处理器按需加载（动态 `import()`），避免启动包膨胀。
- 云 OCR/ASR 通过 provider 适配；默认离线可用（本地引擎/模型）。
- 开关：`MULTIMODAL_GATEWAY_ENABLED`；先图片与 PDF，再音频/视频。
- 回滚：关闭开关，回到现有图片/语音路径。

---

## 13. 结论

**DEPRECATED（建议逐步淘汰）**：按模态各自拼装 prompt 的临时管线、把媒体正文存入数据库、以及无来源/无预算的多模态注入方式应淘汰。

1. 统一 `MediaAsset` + `MediaDerivative`，所有模态共用一条资产管线。
2. 处理器只做「派生」，模型调用与计费仍走 Runtime。
3. 上下文按预算选择表示，保证不超限、可解释。
4. 先补 PDF/OCR（企业最高频），再做视频与实时语音增强。

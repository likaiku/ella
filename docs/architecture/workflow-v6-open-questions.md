# Workflow V6 开放问题分析与待决策清单

> 状态：**OQ-1 至 OQ-5 已由 2026-12-02 实施总文档决定**。决定见 [decisions.md](../../.trae/specs/workflow-v6-orchestration/decisions.md)。
> 代码基线：`main` `4ad16faa9427a096fad87508a9085b08bed5ed2a`。该提交没有 Task 1 的契约/编译器，也没有 Task 2 的 7 张表。下文若写“Task 1–2 已完成”，指的是另一份工作区记录，不是这个提交。
> 相关：[adr-workflow-orchestration.md](file:///Users/likai/Desktop/Ella/ella/docs/architecture/adr-workflow-orchestration.md)、[spec.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/workflow-v6-orchestration/spec.md)、[tasks.md](file:///Users/likai/Desktop/Ella/ella/.trae/specs/workflow-v6-orchestration/tasks.md)。

## 一、问题产生的原因

V6 的 5 个开放问题不是遗漏，而是**三类结构性冲突**：

1. **不可逆性**：OQ-1 的 8 项决策会固化 Workflow 的状态源、Job Kind 数量、Attempt 语义与权限 key。schema 一旦写入并被依赖，回滚成本远高于一次评审。
2. **表达力分歧**：用户文档把 `PARALLEL`/`JOIN` 当显式节点类型，而 ADR 用 DAG 扇出/扇入表达同一语义（OQ-2）；用户文档未提 Webhook 节点，ADR 将其列为节点（OQ-3）。二者都是「图形表达」与「执行语义」的映射分歧。
3. **外部依赖未就绪**：V7 的 Revision 绑定尚未完成（OQ-4），使得 Agent Node 的配置来源没有确定答案；同时 V6 全量交付跨度大（OQ-5），需要一次节奏决策。

## 二、五个开放问题原文（逐字引用）

- **OQ-1（ADR 评审门禁）**：是否批准 ADR 的 8 项决策（独立 WorkflowExecution 状态源与独立 Event；仅两个 Workflow Job Kind；Completion Hook 扩展点与 cleanup 完成语义；Node Attempt 与 Worker attempt 分离 + 共享 `withLease`；Agent Node 独立私有 Thread；Service Principal 安全映射前 fail closed；新增 `workflow:manage`/`workflow:run` 且审批复用 `approval:decide`；所有 Workflow 表显式 `spaceId`/RLS/跨 Space 测试）？批准后才进入 E1（写 schema/migration）。
- **OQ-2（节点类型对齐）**：用户文档列 `PARALLEL`/`JOIN`/`NOTIFICATION` 为显式节点类型；ADR 用 DAG 扇出/扇入表达并行与 Join，通知复用现有系统。是否接受 ADR 的表达方式（并行上限/失败/超时/部分成功/Join 条件作为边或上游节点策略，而非强制 PARALLEL/JOIN 节点）？
- **OQ-3（Webhook 节点）**：用户文档未列出站 webhook，但 ADR 将其列为节点并标记出站 webhook dispatcher 为 GAP（需 SSRF-safe）。是否纳入首期，还是后置？
- **OQ-4（V7 Agent Revision 绑定）**：V7 E3+ 未完成。首期 Agent Node 是否接受「不绑定 Revision、走当前 Published 配置」，待 V7 完成后再接 Revision 绑定？
- **OQ-5（交付范围与节奏）**：V6.0–V6.8 全量在本会话推进，还是先交付 E1–E2（Definition/Compiler + Execution/Scheduler）并验证，再继续 E3+？建议后者以控制风险。

## 三、13 个任务的阻塞关系（当前事实）

| Task | 内容                                            | 状态      | 受哪个 OQ 影响  | 说明                                  |
| ---- | ----------------------------------------------- | --------- | --------------- | ------------------------------------- |
| 1    | Contracts + Graph Compiler                      | completed | —               | 已通过 24 项测试                      |
| 2    | 7 张表 + RLS + additive 迁移                    | completed | —               | 纯 additive，旧版本忽略               |
| 3    | Execution/Node Service + Scheduler + 2 Job Kind | blocked   | **OQ-1**        | 状态源与 Job Kind 数量由 OQ-1 决定    |
| 4    | AGENT Node + 私有 Thread + Completion Hook      | blocked   | **OQ-1**、OQ-4  | OQ-4 只影响配置来源，不影响 hook 结构 |
| 5    | CONDITION / TRANSFORM / DELAY / NOTIFICATION    | blocked   | **OQ-1**        | 无 OQ-2/OQ-3 依赖                     |
| 6    | TOOL Node + 出站 Webhook SSRF Dispatcher        | blocked   | **OQ-1**、OQ-3  | OQ-3 决定是否含 webhook dispatcher    |
| 7    | PARALLEL / JOIN + 失败重试幂等                  | blocked   | **OQ-1**、OQ-2  | OQ-2 决定图形表达                     |
| 8    | APPROVAL Node + 权限重验 + 审批 API             | blocked   | **OQ-1**        | 依赖 `approval:decide` 复用决策       |
| 9    | 读写 API（CRUD/Publish/Start/Cancel/Retry）     | blocked   | **OQ-1**        | 依赖状态机与权限 key                  |
| 10   | Realtime 信号扩展                               | blocked   | **OQ-1**        | 依赖 Run/Node 状态源                  |
| 11   | Builder UI 画布 + 节点配置                      | blocked   | **OQ-1**、OQ-2  | OQ-2 决定节点面板形态                 |
| 12   | Monitor UI + Approval UI + 移动端               | blocked   | **OQ-1**        | 依赖 Run/Approval 数据                |
| 13   | 端到端与安全测试                                | blocked   | **OQ-1** 及全部 | 收尾门禁                              |

**结论**：OQ-1 是**唯一的总闸**（Task 3–13 共 11 项）；OQ-2 只收窄 Task 7/11；OQ-3 只收窄 Task 6；OQ-4 只影响 Task 4 的配置来源；OQ-5 只影响推进节奏，不影响任何 schema 或 API。

## 四、逐项方案与影响分析

### OQ-1：ADR 8 项决策

**备选方案**

- **A. 全量批准 8 项**：按 ADR 原文执行。
- **B. 分批批准**：先批准 4 项结构性最低集（独立状态源、两个 Job Kind、`spaceId`+RLS、共享 `withLease`），再逐项批准 Service Principal fail closed、Completion Hook、私有 Thread、权限 key。
- **C. 拒绝并回到设计**：重写 ADR。

**影响**

| 维度    | A                                  | B                                                        | C                   |
| ------- | ---------------------------------- | -------------------------------------------------------- | ------------------- |
| Schema  | 无需变更（Task 2 已按 A 落地）     | 无需变更                                                 | 需回滚 7 张表与迁移 |
| API     | Task 9 按 A 实现                   | Task 9 延后                                              | 重新设计            |
| Runtime | Completion Hook + 私有 Thread 按 A | 先跑通无 Hook 路径，风险更高的部分延后                   | 重新设计            |
| Worker  | 两个 Job Kind                      | 先只加 `workflow.execute_node`，`schedule` 走 Reconciler | 重新设计            |
| UI      | 无差异                             | 无差异                                                   | 重新设计            |

**兼容与迁移**：Task 2 是纯 additive 迁移，旧版本代码忽略新表；若选 C，回滚只需删除迁移目录与模型，不影响线上数据（新表未被旧代码读写）。选 A 或 B 均无需迁移变更。

**建议**：**A**。理由：Task 1–2 已按 A 的 8 项前置（独立状态源、`spaceId`+RLS、`withLease`、Attempt 分离）实现并通过测试，选 B 会制造「已有表但只允许部分语义使用」的半成品状态，反而增加回滚面。

### OQ-2：PARALLEL / JOIN 表达方式

**备选方案**

- **A. 接受 ADR 的 DAG 扇出/扇入**：并行 = 多出边，Join = 多入边 + 聚合策略（`all_success` 默认，可配失败/超时/部分成功）。
- **B. 增加显式 `PARALLEL` / `JOIN` 节点类型**。

**影响**

| 维度    | A                 | B                                                               |
| ------- | ----------------- | --------------------------------------------------------------- |
| Schema  | 无变更            | `WorkflowNodeType` 枚举 +2；每个 JOIN 需 `joinPolicy` 配置      |
| API     | 无变更            | Definition 校验新增规则（PARALLEL 必须多出边、JOIN 必须多入边） |
| Runtime | 现有 DAG 调度即可 | 需新增两个执行器，且与 DAG 调度并行存在双语义                   |
| Worker  | 无变更            | 无变更                                                          |
| UI      | 画布用连线表达    | 画布需两种新节点 + Join 策略面板                                |

**兼容与迁移**：B 是 additive 枚举值，旧 Definition 不受影响，但旧客户端无法渲染新节点，需要版本化前端能力协商。

**建议**：**A**。理由：B 会让同一语义有两种表达（扇入 vs JOIN 节点），违反「一处真相」，且 V6 已明确只支持无环 DAG。

### OQ-3：Webhook 节点

**备选方案**

- **A. 首期纳入**：新增 `WEBHOOK` 节点 + SSRF-safe 出站 dispatcher。
- **B. 后置**：首期不做，Task 6 只做 TOOL 节点。

**影响**

| 维度     | A                                                                                                         | B      |
| -------- | --------------------------------------------------------------------------------------------------------- | ------ |
| Schema   | `WorkflowNodeType` 枚举 +1                                                                                | 无变更 |
| API      | 无变更（节点配置内嵌）                                                                                    | 无变更 |
| Runtime  | 新增出站 HTTP：协议 allowlist、DNS 固定、逐跳重定向校验、metadata/link-local 阻断、64KiB body、签名、超时 | 无变更 |
| Worker   | 出站调用占用 Node 执行时间，需超时与取消                                                                  | 无变更 |
| UI       | 节点配置面板 + 风险提示                                                                                   | 无变更 |
| 安全评审 | 新增一个出站攻击面                                                                                        | 无     |

**兼容与迁移**：additive；后置时未来加枚举值即可，旧 Definition 不受影响。

**建议**：**B（后置）**。理由：出站 SSRF 防护是独立安全面，与 V10 的连接器出站策略应统一设计，不宜在 V6 内先行实现一套。

### OQ-4：V7 Agent Revision 绑定

**备选方案**

- **A. 首期不绑定**：Agent Node 使用 Bot 当前 Published 配置。
- **B. 等待 V7 E3+**：绑定具体 Revision。

**影响**

| 维度    | A                                                                         | B                                         |
| ------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| Schema  | 无变更（可选：`WorkflowNodeExecution` 增加 `agentRevisionId` 可空列备用） | 需要该列且非空                            |
| API     | Agent 节点配置只填 `botId`                                                | 需增加 `revisionId` 选择器与权限校验      |
| Runtime | 运行时可复现性弱（配置可能已变更）                                        | 可复现                                    |
| Worker  | 无变更                                                                    | 执行前需校验 Revision 仍属该 Bot 与 Space |
| UI      | 无变更                                                                    | 节点配置增加 Revision 选择                |

**兼容与迁移**：A → B 只需 additive 加列 + 回填，不破坏已有 Run。

**建议**：**A**。理由：不阻塞 V6，且升级路径是纯 additive。风险是「同一 Workflow Run 在不同时间可能用不同 Bot 配置」，需在 Run 记录中写入当时生效的 `configDigest` 以便追溯——这属于 A 方案必须补的一条。

### OQ-5：交付范围与节奏

**备选方案**

- **A. 全量 V6.0–V6.8 一次推进**。
- **B. 先 E1–E2（Task 3 + Task 5 基础执行 + 调度）验证，再 E3+**。

**影响**：两者 schema 与 API 完全一致，仅风险暴露时间不同。B 能在写 UI 之前发现调度、恢复、幂等缺陷。

**建议**：**B**。

## 五、决策后需要执行的动作（尚未执行）

| 决策     | 动作                                                                           |
| -------- | ------------------------------------------------------------------------------ |
| OQ-1 = A | 解锁 Task 3；按 ADR 8 项实现                                                   |
| OQ-2 = A | Task 7 按 DAG 扇出/扇入实现，不新增节点类型                                    |
| OQ-3 = B | Task 6 去掉 webhook dispatcher 范围，改由 V10 连接器出站策略承接               |
| OQ-4 = A | Task 4 以 Bot 当前 Published 配置为准，并在 Node Execution 记录 `configDigest` |
| OQ-5 = B | 先交付 Task 3 + Task 5 子集并验证，再推进 Task 6–13                            |

## 六、完成标准核对

- [x] 5 个 OQ 原文完整保留
- [x] 13 个任务的阻塞关系逐项列明
- [x] 每项给出备选方案
- [x] 每项分析 Schema / API / Runtime / Worker / UI 影响
- [x] 每项给出兼容与迁移方案
- [ ] 最终决策（等待用户）— 决策后按第五节执行

# V6 决策记录

来源：2026-12-02 实施总文档。记录在这里，未批准的扩展保持阻塞。

## OQ-1 方案 A：批准

ADR 的 8 项架构决策按总文档批准：

1. `WorkflowExecution` 是独立编排状态源，并有独立的 `WorkflowExecutionEvent`。
2. 只增加 `workflow.schedule` 与 `workflow.execute_node` 两个 Job Kind。
3. 扩展现有 Run Completion Hook。Run 取消或超时必须等现有 cleanup 完成，再进入 Workflow 终态。
4. `WorkflowNodeAttempt` 是业务尝试历史，与 Graphile delivery attempt、Run Attempt 分开。长任务复用 `withLease`。
5. Agent Node 使用独立私有 Thread，再走现有 Task、Run、Attempt、Pi Runtime。
6. Service Principal 没有安全身份映射时，非用户触发的 Agent Node fail closed，不借用 Bot owner。
7. 新增 `workflow:manage` 与 `workflow:run`。审批复用 `approval:decide`。
8. Workflow 表显式包含 `spaceId`，注册 RLS，并有跨 Space 负向测试。

批准之后才可以写 Workflow 表和迁移。当前工作区还没有这些表。

## OQ-2 到 OQ-5：按总文档的推荐范围

- OQ-2 方案 A：DAG 扇出和扇入。不新增 PARALLEL / JOIN 节点。多入边使用 Join Policy，默认 `all_success`。
- OQ-3 方案 B：首期不做 WEBHOOK 节点。出站 Webhook 交给 V10。
- OQ-4 方案 A：首期记录执行时的 Published 配置 digest。V7 Published Revision 完成后再绑定 Revision。
- OQ-5 方案 B：先完成定义、持久层和核心执行，再扩展 Builder 以外的范围。总计划仍要求做完 V6 核心执行。

首期节点类型：`AGENT`、`TOOL`、`CONDITION`、`TRANSFORM`、`DELAY`、`APPROVAL`、`END`。通知复用现有通知系统。

## I/O 方案 B：受限路径 + 共享上下文（2026-12-06）

1. `ioVersion: 2` 启用新语义；缺省继续使用旧输入/输出行为，既有草稿和已发布版本不被改写。Web 新建定义显式写入 `ioVersion: 2`，其他创建入口由调用方显式选择。
2. 只允许 `run.input.<flatField>` 和 `nodes.<directPredecessor>.output.<path>`；不支持任意祖先、嵌套 run input 或任意上下文表达式。`outputMapping` 只读取 `output.<path>`。
3. 多前驱上下文按 `nodeKey` 聚合。`any_success` 的 `join.selected` 取定义顺序中序号最小的成功者，并提供 `nodeKey`、`ordinal`（定义顺序，1-based）和 `attemptOrdinal`（当前业务尝试次数）；`join.policy` 可用于多前驱节点。
4. v2 直接前驱为 `skipped` 时当前节点以 `workflow.context.skipped` 失败；被条件分支裁剪的 END 视为完成，不再阻止 run 成功。`null` 原样传递，只有路径不存在才报 `workflow.context.missing`。`exists` 对缺失/null 返回 false，其他操作符要求路径存在。
5. Tool 未映射输出保留原始 JSON；Agent 成功输出规范化为 `{ text }`；condition/transform 与 Tool/Agent 一样在成功结算时应用显式 `outputMapping`。映射或 Agent 最终文本缺失属于确定性节点失败，不自动重试。
6. 不扩展扁平 run input，不增加任意代码执行、祖先查询或隐式版本迁移。

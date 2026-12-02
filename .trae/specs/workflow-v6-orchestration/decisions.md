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

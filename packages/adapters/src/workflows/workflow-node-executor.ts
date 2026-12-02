import { randomUUID } from "node:crypto";
import type { JobPublisher, JobTransaction } from "@ella/adapter-kit";
import { workflowScheduleJob } from "@ella/adapter-kit";
import type { WorkflowNodeExecutionStatus } from "@ella/contracts";
import {
  readWorkflowApproverGroupId,
  workflowApprovalNodeRisk,
  workflowToolExecutionId,
} from "@ella/contracts";
import {
  applyWorkflowTransform,
  assertWorkflowNodeExecutionTransition,
  evaluateWorkflowCondition,
  nodesToSkipAfterCondition,
  planWorkflowToolNode,
  WorkflowExecutionError,
  workflowDelaySchedule,
} from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  ensureNodeAttempt,
  lockWorkflowExecution,
  nextWorkflowScheduleTransitionKey,
  nodeStatusWrite,
  readExecutionStatus,
  readJsonColumn,
  readNodeStatus,
  StoredWorkflowDefinitionSchema,
  storedApprovalStatus,
  WorkflowNodeInputSchema,
  withLease,
  workflowApprovalRequestDigest,
  workflowApproverGroupIdForSpace,
  workflowNodeErrorJson,
  workflowNodeTypeIs,
} from "@ella/db";
import { executeWorkflowAgentNode } from "./workflow-agent-executor.js";
import { createWorkflowAgentExecutionStore } from "./workflow-agent-store.js";
import { executeWorkflowToolNode } from "./workflow-tool-executor.js";

const NODE_LEASE_MS = 5 * 60_000;

type ExecutorDeps = {
  prisma: PrismaClient;
  jobs: Pick<JobPublisher, "enqueue" | "enqueueIn">;
};

async function finishNodeAttempt(
  tx: Pick<PrismaClient, "workflowNodeExecution" | "workflowNodeAttempt">,
  input: {
    spaceId: string;
    nodeExecutionId: string;
    ordinal: number;
    from: WorkflowNodeExecutionStatus;
    to: WorkflowNodeExecutionStatus;
  },
): Promise<void> {
  const next = assertWorkflowNodeExecutionTransition(input.from, input.to);
  await tx.workflowNodeExecution.update({
    where: { id_spaceId: { id: input.nodeExecutionId, spaceId: input.spaceId } },
    data: nodeStatusWrite(next),
  });
  await tx.workflowNodeAttempt.updateMany({
    where: {
      nodeExecutionId: input.nodeExecutionId,
      spaceId: input.spaceId,
      ordinal: input.ordinal,
    },
    data: { status: input.to === "succeeded" ? "SUCCEEDED" : "FAILED", finishedAt: new Date() },
  });
}

export async function executeWorkflowNode(
  deps: ExecutorDeps,
  input: { spaceId: string; nodeExecutionId: string; ordinal: number },
): Promise<void> {
  const leaseKey = `workflow-node:${input.nodeExecutionId}:${input.ordinal}`;
  await withLease(deps.prisma, leaseKey, { ttlMs: NODE_LEASE_MS }, async () => {
    const row = await deps.prisma.workflowNodeExecution.findFirst({
      where: { id: input.nodeExecutionId, spaceId: input.spaceId },
      select: {
        id: true,
        status: true,
        nodeKey: true,
        input: true,
        workflowExecutionId: true,
        workflowExecution: {
          select: {
            id: true,
            status: true,
            spaceId: true,
            startedByUserId: true,
            input: true,
            workflowVersionId: true,
            workflowVersion: {
              select: { id: true, definition: true, definitionDigest: true },
            },
          },
        },
      },
    });
    if (!row) throw new WorkflowExecutionError("NOT_FOUND", "Workflow node was not found");
    const nodeStatus = readNodeStatus(row.status);
    const executionStatus = readExecutionStatus(row.workflowExecution.status);
    if (
      nodeStatus === "cancelled" ||
      executionStatus === "cancelling" ||
      executionStatus === "cancelled" ||
      executionStatus === "succeeded" ||
      executionStatus === "failed"
    ) {
      return;
    }

    const definition = readJsonColumn(
      StoredWorkflowDefinitionSchema,
      row.workflowExecution.workflowVersion.definition,
      {
        table: "workflow_versions",
        column: "definition",
        id: row.workflowExecution.workflowVersion.id,
      },
      "reject",
    );
    const nodeDef = definition.nodes.find((node) => node.nodeKey === row.nodeKey);
    if (!nodeDef) {
      throw new WorkflowExecutionError(
        "CONFLICT",
        "Workflow node is missing from the pinned definition",
        "workflow.node.missing",
      );
    }

    let agentConfigDigest: string | null | undefined;
    if (
      (workflowNodeTypeIs(nodeDef.type, "agent") || workflowNodeTypeIs(nodeDef.type, "tool")) &&
      typeof nodeDef.config.botId === "string"
    ) {
      const store = createWorkflowAgentExecutionStore(deps.prisma);
      const bot = await store.loadBot({ spaceId: input.spaceId, botId: nodeDef.config.botId });
      if (bot && bot.spaceId === input.spaceId) {
        agentConfigDigest = await store.publishedConfigDigest({
          spaceId: input.spaceId,
          botId: bot.id,
        });
      }
    }

    await deps.prisma.$transaction(async (tx) => {
      await lockWorkflowExecution(tx, {
        spaceId: input.spaceId,
        executionId: row.workflowExecutionId,
      });
      const current = await tx.workflowNodeExecution.findFirst({
        where: { id: row.id, spaceId: input.spaceId },
        select: {
          status: true,
          nextRunAt: true,
          currentOrdinal: true,
          workflowExecution: { select: { status: true } },
        },
      });
      if (!current) return;
      const currentExecutionStatus = readExecutionStatus(current.workflowExecution.status);
      if (
        currentExecutionStatus === "cancelling" ||
        currentExecutionStatus === "cancelled" ||
        currentExecutionStatus === "succeeded" ||
        currentExecutionStatus === "failed"
      ) {
        return;
      }
      const fromStatus = readNodeStatus(current.status, current.nextRunAt);
      const isDelay = workflowNodeTypeIs(nodeDef.type, "delay");
      // Each attempt has its own deadline. Sharing a schedule key lets Graphile replace another wake.
      const wakeTransitionKey = `node-wake:${row.id}:${input.ordinal}`;
      if (
        (fromStatus !== "queued" && fromStatus !== "running") ||
        (fromStatus === "queued" && input.ordinal !== (current.currentOrdinal ?? 0) + 1) ||
        (isDelay && (current.currentOrdinal ?? 0) > input.ordinal)
      ) {
        return;
      }
      const attempt = await ensureNodeAttempt(tx, {
        spaceId: input.spaceId,
        nodeExecutionId: input.nodeExecutionId,
        ordinal: input.ordinal,
        configDigest: agentConfigDigest,
      });
      const running = assertWorkflowNodeExecutionTransition(fromStatus, "running");
      await tx.workflowNodeExecution.update({
        where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
        data: { ...nodeStatusWrite(running), currentOrdinal: input.ordinal },
      });

      if (workflowNodeTypeIs(nodeDef.type, "tool")) {
        const member = await tx.spaceMember.findUnique({
          where: {
            spaceId_userId: {
              spaceId: input.spaceId,
              userId: row.workflowExecution.startedByUserId,
            },
          },
          select: { userId: true },
        });
        const decision = planWorkflowToolNode({
          toolName: typeof nodeDef.config.toolName === "string" ? nodeDef.config.toolName : "",
          botId: typeof nodeDef.config.botId === "string" ? nodeDef.config.botId : "",
          actorIsMember: member !== null,
          runtimeInput: row.input ?? row.workflowExecution.input,
          mapping: nodeDef.inputMapping,
          executionId: workflowToolExecutionId(row.id, input.ordinal),
        });
        if (decision.outcome !== "ready") {
          await finishNodeAttempt(tx, {
            spaceId: input.spaceId,
            nodeExecutionId: row.id,
            ordinal: input.ordinal,
            from: running,
            to: "failed",
          });
          await tx.workflowNodeExecution.update({
            where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
            data: { error: workflowNodeErrorJson(decision.code) },
          });
          const transitionKey = await nextWorkflowScheduleTransitionKey(
            tx,
            row.workflowExecutionId,
            input.spaceId,
          );
          await deps.jobs.enqueueIn(
            tx as JobTransaction,
            workflowScheduleJob(row.workflowExecutionId, transitionKey),
          );
          return;
        }
        await executeWorkflowToolNode(
          {
            prisma: deps.prisma,
            jobs: deps.jobs,
            store: createWorkflowAgentExecutionStore(deps.prisma),
          },
          {
            spaceId: input.spaceId,
            nodeExecutionId: row.id,
            nodeKey: row.nodeKey,
            ordinal: input.ordinal,
            workflowExecutionId: row.workflowExecutionId,
            workflowVersionId: row.workflowExecution.workflowVersionId,
            definitionDigest: row.workflowExecution.workflowVersion.definitionDigest,
            versionDefinitionDigest: row.workflowExecution.workflowVersion.definitionDigest,
            startedByUserId: row.workflowExecution.startedByUserId,
            node: nodeDef,
            action: decision.action,
          },
          definition,
        );
        return;
      }

      if (workflowNodeTypeIs(nodeDef.type, "agent")) {
        await executeWorkflowAgentNode(
          {
            prisma: deps.prisma,
            jobs: deps.jobs,
            store: createWorkflowAgentExecutionStore(deps.prisma),
          },
          {
            spaceId: input.spaceId,
            nodeExecutionId: row.id,
            nodeKey: row.nodeKey,
            ordinal: input.ordinal,
            workflowExecutionId: row.workflowExecutionId,
            workflowVersionId: row.workflowExecution.workflowVersionId,
            definitionDigest: row.workflowExecution.workflowVersion.definitionDigest,
            versionDefinitionDigest: row.workflowExecution.workflowVersion.definitionDigest,
            startedByUserId: row.workflowExecution.startedByUserId,
            node: nodeDef,
          },
          definition,
        );
        return;
      }

      if (
        workflowNodeTypeIs(nodeDef.type, "condition") ||
        workflowNodeTypeIs(nodeDef.type, "transform")
      ) {
        const nodeInput = readJsonColumn(
          WorkflowNodeInputSchema,
          row.input ?? row.workflowExecution.input ?? {},
          row.input == null
            ? { table: "workflow_executions", column: "input", id: row.workflowExecutionId }
            : { table: "workflow_node_executions", column: "input", id: row.id },
          "reject",
        );
        let status: "succeeded" | "failed" = "succeeded";
        try {
          if (workflowNodeTypeIs(nodeDef.type, "condition")) {
            const matched = evaluateWorkflowCondition(nodeDef.config.when as never, nodeInput);
            const skipKeys = nodesToSkipAfterCondition(definition, row.nodeKey, matched);
            if (skipKeys.length > 0) {
              await tx.workflowNodeExecution.updateMany({
                where: {
                  workflowExecutionId: row.workflowExecutionId,
                  spaceId: input.spaceId,
                  nodeKey: { in: skipKeys },
                  status: { in: ["PENDING", "pending"] },
                },
                data: nodeStatusWrite("skipped"),
              });
            }
            await tx.workflowNodeExecution.update({
              where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
              data: { output: { matched } },
            });
          } else {
            const output = applyWorkflowTransform(nodeDef.config.set as never, nodeInput);
            await tx.workflowNodeExecution.update({
              where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
              data: { output },
            });
          }
        } catch (error) {
          if (!(error instanceof WorkflowExecutionError) || error.kind !== "BAD_REQUEST") {
            throw error;
          }
          status = "failed";
          await tx.workflowNodeExecution.update({
            where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
            data: { error: workflowNodeErrorJson(error.code) },
          });
        }
        await finishNodeAttempt(tx, {
          spaceId: input.spaceId,
          nodeExecutionId: row.id,
          ordinal: input.ordinal,
          from: running,
          to: status,
        });
        const transitionKey = await nextWorkflowScheduleTransitionKey(
          tx,
          row.workflowExecutionId,
          input.spaceId,
        );
        await deps.jobs.enqueueIn(
          tx as JobTransaction,
          workflowScheduleJob(row.workflowExecutionId, transitionKey),
        );
        return;
      }

      if (workflowNodeTypeIs(nodeDef.type, "end")) {
        await finishNodeAttempt(tx, {
          spaceId: input.spaceId,
          nodeExecutionId: row.id,
          ordinal: input.ordinal,
          from: running,
          to: "succeeded",
        });
        const transitionKey = await nextWorkflowScheduleTransitionKey(
          tx,
          row.workflowExecutionId,
          input.spaceId,
        );
        await deps.jobs.enqueueIn(
          tx as JobTransaction,
          workflowScheduleJob(row.workflowExecutionId, transitionKey),
        );
        return;
      }

      if (isDelay) {
        const delayMs = typeof nodeDef.config.delayMs === "number" ? nodeDef.config.delayMs : 0;
        const timeoutMs = typeof nodeDef.timeoutMs === "number" ? nodeDef.timeoutMs : undefined;
        const schedule = workflowDelaySchedule({
          startedAt: attempt.startedAt,
          delayMs,
          persistedReadyAt: current.nextRunAt,
          timeoutMs,
        });
        await tx.workflowNodeExecution.update({
          where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
          data: { nextRunAt: schedule.readyAt, status: "RUNNING" },
        });
        await deps.jobs.enqueueIn(
          tx as JobTransaction,
          workflowScheduleJob(row.workflowExecutionId, wakeTransitionKey, schedule.wakeAt),
        );
        return;
      }

      if (workflowNodeTypeIs(nodeDef.type, "approval")) {
        const riskLevel = workflowApprovalNodeRisk(nodeDef.config);
        if (riskLevel === null) {
          await finishNodeAttempt(tx, {
            spaceId: input.spaceId,
            nodeExecutionId: row.id,
            ordinal: input.ordinal,
            from: running,
            to: "failed",
          });
          await tx.workflowNodeExecution.update({
            where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
            data: { error: workflowNodeErrorJson("workflow.approval.risk") },
          });
          const transitionKey = await nextWorkflowScheduleTransitionKey(
            tx,
            row.workflowExecutionId,
            input.spaceId,
          );
          await deps.jobs.enqueueIn(
            tx as JobTransaction,
            workflowScheduleJob(row.workflowExecutionId, transitionKey),
          );
          return;
        }
        const selectedGroup = readWorkflowApproverGroupId(nodeDef.config);
        const approverGroupId =
          typeof selectedGroup === "string"
            ? await workflowApproverGroupIdForSpace(tx, {
                spaceId: input.spaceId,
                approverGroupId: selectedGroup,
              })
            : null;
        if (selectedGroup !== null && approverGroupId === null) {
          await finishNodeAttempt(tx, {
            spaceId: input.spaceId,
            nodeExecutionId: row.id,
            ordinal: input.ordinal,
            from: running,
            to: "failed",
          });
          await tx.workflowNodeExecution.update({
            where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
            data: { error: workflowNodeErrorJson("workflow.approval.group") },
          });
          const transitionKey = await nextWorkflowScheduleTransitionKey(
            tx,
            row.workflowExecutionId,
            input.spaceId,
          );
          await deps.jobs.enqueueIn(
            tx as JobTransaction,
            workflowScheduleJob(row.workflowExecutionId, transitionKey),
          );
          return;
        }
        const expiresInMs =
          typeof nodeDef.config.expiresInMs === "number" ? nodeDef.config.expiresInMs : null;
        const expiresAt = expiresInMs ? new Date(Date.now() + expiresInMs) : null;
        await tx.workflowNodeExecution.update({
          where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
          data: nodeStatusWrite("waiting_approval"),
        });
        const approval = { id: randomUUID(), approverGroupId, riskLevel };
        const requestDigest = workflowApprovalRequestDigest(approval, row.workflowExecution, {
          id: row.id,
          currentOrdinal: input.ordinal,
          input: row.input,
        });
        await tx.workflowApproval.create({
          data: {
            ...approval,
            spaceId: input.spaceId,
            workflowExecutionId: row.workflowExecutionId,
            nodeExecutionId: row.id,
            status: storedApprovalStatus("pending"),
            approvalObject: { requestDigest },
            ...(typeof nodeDef.config.prompt === "string"
              ? { summary: nodeDef.config.prompt }
              : {}),
            ...(expiresAt ? { expiresAt } : {}),
          },
        });
        if (expiresAt) {
          await deps.jobs.enqueueIn(
            tx as JobTransaction,
            workflowScheduleJob(row.workflowExecutionId, wakeTransitionKey, expiresAt),
          );
        }
        return;
      }

      await finishNodeAttempt(tx, {
        spaceId: input.spaceId,
        nodeExecutionId: row.id,
        ordinal: input.ordinal,
        from: running,
        to: "failed",
      });
      await tx.workflowNodeExecution.update({
        where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
        data: { error: workflowNodeErrorJson("workflow.executor.pending") },
      });
    });
  });
}

export { applyWorkflowSchedule as runWorkflowSchedule } from "@ella/db";

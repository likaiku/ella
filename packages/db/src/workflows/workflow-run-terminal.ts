import { randomUUID } from "node:crypto";
import type { JobPublisher, JobTransaction } from "@ella/adapter-kit";
import { workflowScheduleJob } from "@ella/adapter-kit";
import {
  parseWorkflowDefinition,
  WORKFLOW_RUN_TERMINAL_HOOK_KIND,
  WorkflowRunTerminalHookPayloadSchema,
  workflowRunTerminalSourceKey,
} from "@ella/contracts";
import {
  assertWorkflowNodeExecutionTransition,
  parseWorkflowRunTerminalSourceKey,
  planWorkflowRunSettlement,
  projectWorkflowNodeOutput,
  WorkflowExecutionError,
  workflowRunTerminalScheduleKey,
} from "@ella/core";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";
import { readMessageBlocks } from "../threads/message-blocks.js";
import {
  WorkflowRunTerminalHookPayloadSchema as StoredHookSchema,
  workflowJson,
} from "./workflow-columns.js";
import {
  attemptStatusWrite,
  nodeStatusWrite,
  readNodeStatus,
  workflowNodeRunFromNonce,
} from "./workflow-row.js";

type WorkflowRunSettlementDb = Pick<
  PrismaClient,
  | "$transaction"
  | "workflowNodeExecution"
  | "workflowExecutionEvent"
  | "run"
  | "workflowNodeAttempt"
  | "workflowExecution"
  | "message"
>;

export type WorkflowRunTerminalHookInput = {
  spaceId: string;
  runId: string;
  cleanupComplete: boolean;
  /** Ignored when applying settlement; stored for audit only. */
  runStatusHint?: string;
};

type TerminalHookTx = Pick<
  Prisma.TransactionClient,
  | "workflowNodeExecution"
  | "workflowExecutionEvent"
  | "run"
  | "workflowExecution"
  | "workflowNodeAttempt"
  | "message"
>;

async function workflowRunOutput(
  tx: TerminalHookTx,
  input: {
    spaceId: string;
    executionId: string;
    runId: string;
    node: { nodeKey: string; nodeType: string; output: unknown };
  },
): Promise<unknown> {
  const execution = await tx.workflowExecution.findFirst({
    where: { id: input.executionId, spaceId: input.spaceId },
    select: { workflowVersion: { select: { definition: true } } },
  });
  if (!execution) return undefined;
  const definition = parseWorkflowDefinition(execution.workflowVersion.definition);
  if (definition.ioVersion !== 2) return undefined;
  const node = definition.nodes.find((candidate) => candidate.nodeKey === input.node.nodeKey);
  if (!node) return undefined;
  let output = input.node.output;
  if (input.node.nodeType === "agent") {
    const messages = await tx.message.findMany({
      where: { runId: input.runId, role: "bot" },
      orderBy: { seq: "desc" },
      take: 1,
      select: { id: true, blocks: true },
    });
    const message = messages[0];
    if (!message) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow agent final message is missing",
        "workflow.output.agent_text",
      );
    }
    const blocks = readMessageBlocks(message);
    if (!blocks.intact) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow agent message blocks are incomplete",
        "workflow.output.agent_text",
      );
    }
    const text = blocks.blocks
      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join("");
    if (!text) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow agent final text is missing",
        "workflow.output.agent_text",
      );
    }
    output = { text };
  }
  return projectWorkflowNodeOutput(node, output, 2) ?? output;
}

async function terminalHookSeen(
  tx: TerminalHookTx,
  executionId: string,
  spaceId: string,
  sourceKey: string,
): Promise<boolean> {
  const events = await tx.workflowExecutionEvent.findMany({
    where: {
      workflowExecutionId: executionId,
      spaceId,
      eventType: WORKFLOW_RUN_TERMINAL_HOOK_KIND,
    },
    select: { payload: true },
  });
  return events.some((row) => {
    const parsed = readHookPayload(executionId, row.payload);
    return parsed?.sourceKey === sourceKey;
  });
}

function readHookPayload(executionId: string, value: unknown) {
  return readJsonColumn(
    StoredHookSchema.nullable(),
    value,
    {
      table: "workflow_execution_events",
      column: "payload",
      id: executionId,
    },
    { fallback: null },
  );
}

async function findWorkflowNodeForRun(
  tx: TerminalHookTx,
  spaceId: string,
  runId: string,
): Promise<{
  runId: string;
  runStatus: string;
  ordinal: number;
  deadlineAt: Date | null;
  node: {
    id: string;
    workflowExecutionId: string;
    spaceId: string;
    status: string;
    nextRunAt: Date | null;
    nodeKey: string;
    nodeType: string;
    output: unknown;
  };
} | null> {
  const run = await tx.run.findFirst({
    where: { id: runId, spaceId },
    select: { status: true, clientNonce: true, deadlineAt: true },
  });
  const parsed = workflowNodeRunFromNonce(run?.clientNonce);
  if (!run || !parsed) return null;
  const node = await tx.workflowNodeExecution.findFirst({
    where: { id: parsed.nodeExecutionId, spaceId },
    select: {
      id: true,
      workflowExecutionId: true,
      spaceId: true,
      status: true,
      nextRunAt: true,
      nodeKey: true,
      nodeType: true,
      output: true,
    },
  });
  if (!node) return null;
  return {
    runId,
    runStatus: run.status,
    ordinal: parsed.ordinal,
    deadlineAt: run.deadlineAt,
    node,
  };
}

/** Transaction hook: idempotent enqueue of workflow.schedule for a linked agent run. */
export async function enqueueWorkflowRunTerminalHook(
  tx: TerminalHookTx,
  jobs: Pick<JobPublisher, "enqueueIn"> | null,
  input: WorkflowRunTerminalHookInput,
): Promise<void> {
  if (!jobs) return;
  const linked = await findWorkflowNodeForRun(tx, input.spaceId, input.runId);
  if (!linked) return;
  const link = linked.node;
  const sourceKey = workflowRunTerminalScheduleKey(input.runId, input.cleanupComplete);
  if (await terminalHookSeen(tx, link.workflowExecutionId, input.spaceId, sourceKey)) return;
  const seqEvents = await tx.workflowExecutionEvent.aggregate({
    where: { workflowExecutionId: link.workflowExecutionId, spaceId: input.spaceId },
    _max: { seq: true },
  });
  const seq = (seqEvents._max.seq ?? 0) + 1;
  const payload = WorkflowRunTerminalHookPayloadSchema.parse({
    sourceKey,
    runId: input.runId,
    cleanupComplete: input.cleanupComplete,
    ...(input.runStatusHint ? { runStatus: input.runStatusHint } : {}),
  });
  await tx.workflowExecutionEvent.create({
    data: {
      id: randomUUID(),
      spaceId: input.spaceId,
      workflowExecutionId: link.workflowExecutionId,
      seq,
      eventType: WORKFLOW_RUN_TERMINAL_HOOK_KIND,
      payload,
    },
  });
  await jobs.enqueueIn(
    tx as unknown as JobTransaction,
    workflowScheduleJob(link.workflowExecutionId, sourceKey),
  );
}

export type WorkflowRunSettlementDeps = { prisma: WorkflowRunSettlementDb };
export type WorkflowRunSettlementInput = {
  spaceId: string;
  executionId: string;
  transitionKey: string;
};

/** Applies run-terminal settlement when schedule is driven by a run hook transition key. */
export async function applyWorkflowRunTerminalSettlement(
  deps: WorkflowRunSettlementDeps,
  input: WorkflowRunSettlementInput,
): Promise<boolean> {
  const parsed = parseWorkflowRunTerminalSourceKey(input.transitionKey);
  if (!parsed) return false;
  await deps.prisma.$transaction(async (tx) => {
    const linked = await findWorkflowNodeForRun(tx, input.spaceId, parsed.runId);
    if (!linked || linked.node.workflowExecutionId !== input.executionId) return;
    const link = linked.node;
    const hookEvents = await tx.workflowExecutionEvent.findMany({
      where: {
        workflowExecutionId: input.executionId,
        spaceId: input.spaceId,
        eventType: WORKFLOW_RUN_TERMINAL_HOOK_KIND,
      },
      select: { payload: true },
    });
    const hook = hookEvents
      .map((row) => readHookPayload(input.executionId, row.payload))
      .find((row) => {
        if (!row) return false;
        return (
          row.runId === parsed.runId &&
          row.sourceKey === workflowRunTerminalSourceKey(parsed.runId, parsed.phase)
        );
      });
    const cleanupComplete = parsed.phase === "final";
    const deadlineExceeded =
      cleanupComplete && linked.runStatus === "failed" && linked.deadlineAt != null
        ? (await tx.runControlRequest.findFirst({
            where: { spaceId: input.spaceId, runId: parsed.runId, action: "timeout" },
            select: { id: true },
          })) !== null
        : false;
    const plan = planWorkflowRunSettlement({
      persistedRunStatus: linked.runStatus,
      payloadRunStatus: hook?.runStatus,
      cleanupComplete,
      deadlineExceeded,
      nodeStatus: readNodeStatus(link.status, link.nextRunAt),
    });
    if (plan.action !== "advance_node") return;
    let output: unknown;
    let outputErrorCode: string | undefined;
    if (plan.to === "succeeded") {
      try {
        output = await workflowRunOutput(tx, {
          spaceId: input.spaceId,
          executionId: input.executionId,
          runId: linked.runId,
          node: link,
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionError) || error.kind !== "BAD_REQUEST") {
          throw error;
        }
        outputErrorCode = error.code ?? "workflow.output.invalid";
      }
    }
    const settlementStatus = outputErrorCode ? "failed" : plan.to;
    const finished = assertWorkflowNodeExecutionTransition(
      readNodeStatus(link.status, link.nextRunAt),
      settlementStatus,
    );
    await tx.workflowNodeExecution.update({
      where: { id_spaceId: { id: link.id, spaceId: input.spaceId } },
      data: {
        ...nodeStatusWrite(finished),
        ...(output === undefined ? {} : { output: workflowJson(output) }),
        ...(outputErrorCode
          ? { error: { code: outputErrorCode } }
          : output !== undefined
            ? { error: Prisma.DbNull }
            : {}),
      },
    });
    await tx.workflowNodeAttempt.updateMany({
      where: { nodeExecutionId: link.id, spaceId: input.spaceId, ordinal: linked.ordinal },
      data: attemptStatusWrite(finished === "succeeded" ? "succeeded" : "failed"),
    });
  });
  return true;
}

export async function invokeBoundWorkflowRunTerminalHook(
  tx: TerminalHookTx,
  input: WorkflowRunTerminalHookInput,
): Promise<void> {
  const { workflowRunTerminalJobs } = await import("./workflow-run-terminal-jobs.js");
  await enqueueWorkflowRunTerminalHook(tx, workflowRunTerminalJobs(), input);
}

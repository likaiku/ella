import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@ella/adapter-kit";
import type { WorkflowDefinitionV1, WorkflowNode } from "@ella/contracts";
import { WORKFLOW_AGENT_STARTED_KIND, WorkflowAgentStartedPayloadSchema } from "@ella/contracts";
import type { WorkflowAgentActor } from "@ella/core";
import {
  assertWorkflowAgentActor,
  WorkflowAgentActorError,
  WorkflowExecutionError,
} from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { createWorkflowAgentRunInTransaction } from "@ella/db";
import { wakeRun } from "../runs/wakeups/wake-run.js";

export type WorkflowAgentExecutionStore = {
  resolveActor(input: { spaceId: string; startedByUserId: string }): Promise<WorkflowAgentActor>;
  loadBot(input: {
    spaceId: string;
    botId: string;
  }): Promise<{ id: string; spaceId: string } | null>;
  publishedConfigDigest(input: { spaceId: string; botId: string }): Promise<string | null>;
  authorizeAgentRun(input: {
    spaceId: string;
    userId: string;
    botId: string;
    workflowVersionId: string;
  }): Promise<void>;
  recordAgentStarted(input: {
    spaceId: string;
    workflowExecutionId: string;
    payload: ReturnType<typeof WorkflowAgentStartedPayloadSchema.parse>;
  }): Promise<void>;
};

type AgentNode = WorkflowNode;

function agentBotId(node: { type: string; config: Record<string, unknown> }): string | undefined {
  if (node.type.toLowerCase() !== "agent") return undefined;
  const botId = node.config.botId;
  return typeof botId === "string" && botId.length > 0 ? botId : undefined;
}

export type ExecuteWorkflowAgentNodeInput = {
  spaceId: string;
  nodeExecutionId: string;
  nodeKey: string;
  ordinal: number;
  workflowExecutionId: string;
  workflowVersionId: string;
  definitionDigest: string;
  versionDefinitionDigest: string;
  startedByUserId: string;
  node: AgentNode;
  prompt?: string;
};

export type ExecuteWorkflowAgentNodeResult = {
  runId: string;
  configDigest: string;
};

function validateAgentNodeContext(input: ExecuteWorkflowAgentNodeInput): void {
  if (input.definitionDigest !== input.versionDefinitionDigest) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "Workflow execution digest does not match its version",
      "workflow.digest.mismatch",
    );
  }
}

function requireAgentBotId(node: AgentNode): string {
  const botId = agentBotId(node);
  if (!botId) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Agent node is missing a bot",
      "workflow.agent.bot",
    );
  }
  return botId;
}

export async function executeWorkflowAgentNode(
  deps: {
    prisma: Pick<
      PrismaClient,
      | "$transaction"
      | "thread"
      | "task"
      | "run"
      | "workflowNodeExecution"
      | "workflowExecutionEvent"
    >;
    jobs: Pick<JobPublisher, "enqueue">;
    store: WorkflowAgentExecutionStore;
  },
  input: ExecuteWorkflowAgentNodeInput,
  definition: WorkflowDefinitionV1,
): Promise<ExecuteWorkflowAgentNodeResult> {
  validateAgentNodeContext(input);
  const actor = await deps.store.resolveActor({
    spaceId: input.spaceId,
    startedByUserId: input.startedByUserId,
  });
  let runUserId: string;
  try {
    runUserId = assertWorkflowAgentActor(actor);
  } catch (error) {
    if (error instanceof WorkflowAgentActorError) {
      throw new WorkflowExecutionError(
        "FORBIDDEN",
        error.message,
        "workflow.agent.service_principal",
      );
    }
    throw error;
  }
  const botId = requireAgentBotId(input.node);
  const bot = await deps.store.loadBot({ spaceId: input.spaceId, botId });
  if (!bot || bot.spaceId !== input.spaceId) {
    throw new WorkflowExecutionError("NOT_FOUND", "Agent bot was not found", "workflow.agent.bot");
  }
  await deps.store.authorizeAgentRun({
    spaceId: input.spaceId,
    userId: runUserId,
    botId: bot.id,
    workflowVersionId: input.workflowVersionId,
  });
  const configDigest = await deps.store.publishedConfigDigest({
    spaceId: input.spaceId,
    botId: bot.id,
  });
  if (!configDigest) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "Agent bot has no published configuration digest",
      "workflow.agent.config",
    );
  }
  const nodeDef = definition.nodes.find((node) => node.nodeKey === input.nodeKey);
  if (nodeDef?.type.toLowerCase() !== "agent") {
    throw new WorkflowExecutionError("CONFLICT", "Workflow agent node definition mismatch");
  }
  const { runId } = await deps.prisma.$transaction((tx) =>
    createWorkflowAgentRunInTransaction(tx, {
      spaceId: input.spaceId,
      botId: bot.id,
      userId: runUserId,
      nodeExecutionId: input.nodeExecutionId,
      ordinal: input.ordinal,
      prompt: input.prompt ?? `Workflow node ${input.node.nodeKey}`,
      timeoutMs: input.node.timeoutMs,
    }),
  );
  const startedPayload = WorkflowAgentStartedPayloadSchema.parse({
    nodeExecutionId: input.nodeExecutionId,
    ordinal: input.ordinal,
    runId,
    botId: bot.id,
    configDigest,
  });
  await deps.store.recordAgentStarted({
    spaceId: input.spaceId,
    workflowExecutionId: input.workflowExecutionId,
    payload: startedPayload,
  });
  await wakeRun(deps.jobs, runId);
  return {
    runId,
    configDigest,
  };
}

export async function recordWorkflowAgentStartedEvent(
  prisma: Pick<PrismaClient, "workflowExecutionEvent">,
  input: {
    spaceId: string;
    workflowExecutionId: string;
    payload: ReturnType<typeof WorkflowAgentStartedPayloadSchema.parse>;
    nextSeq: number;
  },
): Promise<void> {
  await prisma.workflowExecutionEvent.create({
    data: {
      id: randomUUID(),
      spaceId: input.spaceId,
      workflowExecutionId: input.workflowExecutionId,
      seq: input.nextSeq,
      eventType: WORKFLOW_AGENT_STARTED_KIND,
      payload: input.payload,
    },
  });
}

import type { JobPublisher } from "@ella/adapter-kit";
import type { WorkflowDefinitionV1, WorkflowNode, WorkflowToolAction } from "@ella/contracts";
import { WorkflowAgentStartedPayloadSchema, workflowToolActionPrompt } from "@ella/contracts";
import type { WorkflowAgentActor } from "@ella/core";
import {
  assertWorkflowAgentActor,
  WORKFLOW_TOOL_RUN_TRIGGER,
  WorkflowAgentActorError,
  WorkflowExecutionError,
} from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { createWorkflowAgentRunInTransaction } from "@ella/db";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import type { WorkflowAgentExecutionStore } from "./workflow-agent-executor.js";

export type ExecuteWorkflowToolNodeInput = {
  spaceId: string;
  nodeExecutionId: string;
  nodeKey: string;
  ordinal: number;
  workflowExecutionId: string;
  workflowVersionId: string;
  definitionDigest: string;
  versionDefinitionDigest: string;
  startedByUserId: string;
  node: WorkflowNode;
  action: WorkflowToolAction;
};

function requireToolBot(node: WorkflowNode, action: WorkflowToolAction): string {
  const botId = node.config.botId;
  if (node.type.toLowerCase() !== "tool" || typeof botId !== "string" || botId !== action.botId) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Tool node is missing its bot",
      "workflow.tool.invalid",
    );
  }
  return botId;
}

/**
 * Records one durable workflow run whose prompt is the single tool action.
 * The node stays running until that run finishes the call.
 */
export async function executeWorkflowToolNode(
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
  input: ExecuteWorkflowToolNodeInput,
  definition: WorkflowDefinitionV1,
): Promise<{ runId: string }> {
  if (input.definitionDigest !== input.versionDefinitionDigest) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "Workflow execution digest does not match its version",
      "workflow.digest.mismatch",
    );
  }
  const actor = await deps.store.resolveActor({
    spaceId: input.spaceId,
    startedByUserId: input.startedByUserId,
  });
  const runUserId = mappedUser(actor);
  const botId = requireToolBot(input.node, input.action);
  const bot = await deps.store.loadBot({ spaceId: input.spaceId, botId });
  if (!bot || bot.spaceId !== input.spaceId) {
    throw new WorkflowExecutionError(
      "NOT_FOUND",
      "Tool bot was not found",
      "workflow.tool.invalid",
    );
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
      "Tool bot has no published configuration digest",
      "workflow.tool.invalid",
    );
  }
  const nodeDef = definition.nodes.find((node) => node.nodeKey === input.nodeKey);
  if (nodeDef?.type.toLowerCase() !== "tool") {
    throw new WorkflowExecutionError("CONFLICT", "Workflow tool node definition mismatch");
  }
  const { runId } = await deps.prisma.$transaction((tx) =>
    createWorkflowAgentRunInTransaction(tx, {
      spaceId: input.spaceId,
      botId: bot.id,
      userId: runUserId,
      nodeExecutionId: input.nodeExecutionId,
      ordinal: input.ordinal,
      prompt: workflowToolActionPrompt(input.action),
      trigger: WORKFLOW_TOOL_RUN_TRIGGER,
      timeoutMs: input.node.timeoutMs,
    }),
  );
  await deps.store.recordAgentStarted({
    spaceId: input.spaceId,
    workflowExecutionId: input.workflowExecutionId,
    payload: WorkflowAgentStartedPayloadSchema.parse({
      nodeExecutionId: input.nodeExecutionId,
      ordinal: input.ordinal,
      runId,
      botId: bot.id,
      configDigest,
    }),
  });
  await wakeRun(deps.jobs, runId);
  return { runId };
}

function mappedUser(actor: WorkflowAgentActor): string {
  try {
    return assertWorkflowAgentActor(actor);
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
}

import type { WORKFLOW_TOOL_RUN_TRIGGER } from "@ella/core";
import { WORKFLOW_AGENT_RUN_TRIGGER } from "@ella/core";
import type { Prisma } from "../database/client.js";
import { workflowNodeRunNonce } from "./workflow-row.js";

export type CreateWorkflowAgentRunInput = {
  spaceId: string;
  botId: string;
  userId: string;
  nodeExecutionId: string;
  ordinal: number;
  prompt: string;
  trigger?: typeof WORKFLOW_TOOL_RUN_TRIGGER;
  /** Omitted keeps the Run's product lifetime. Zero expires at creation. */
  timeoutMs?: number;
};

export async function createWorkflowAgentRunInTransaction(
  tx: Pick<Prisma.TransactionClient, "thread" | "task" | "run">,
  input: CreateWorkflowAgentRunInput,
): Promise<{ runId: string; threadId: string }> {
  const clientNonce = workflowNodeRunNonce(input.nodeExecutionId, input.ordinal);
  const existing = await tx.run.findFirst({
    where: { spaceId: input.spaceId, clientNonce },
    select: { id: true, threadId: true },
  });
  if (existing) return { runId: existing.id, threadId: existing.threadId };
  let deadline: { createdAt: Date; deadlineAt: Date } | undefined;
  if (input.timeoutMs !== undefined) {
    const createdAt = new Date();
    deadline = { createdAt, deadlineAt: new Date(createdAt.getTime() + input.timeoutMs) };
  }
  const thread = await tx.thread.create({
    data: { spaceId: input.spaceId, userId: input.userId, helperBotId: input.botId },
    select: { id: true },
  });
  const task = await tx.task.create({
    data: {
      spaceId: input.spaceId,
      botId: input.botId,
      threadId: thread.id,
      userId: input.userId,
      prompt: input.prompt,
      status: "queued",
    },
    select: { id: true },
  });
  const run = await tx.run.create({
    data: {
      spaceId: input.spaceId,
      botId: input.botId,
      threadId: thread.id,
      taskId: task.id,
      userId: input.userId,
      status: "queued",
      trigger: input.trigger ?? WORKFLOW_AGENT_RUN_TRIGGER,
      clientNonce,
      ...deadline,
    },
    select: { id: true },
  });
  return { runId: run.id, threadId: thread.id };
}

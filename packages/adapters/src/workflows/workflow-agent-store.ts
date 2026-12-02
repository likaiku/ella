import type { PrismaClient } from "@ella/db";
import type { WorkflowAgentExecutionStore } from "./workflow-agent-executor.js";
import { recordWorkflowAgentStartedEvent } from "./workflow-agent-executor.js";

export function createWorkflowAgentExecutionStore(
  prisma: Pick<
    PrismaClient,
    "user" | "spaceMember" | "bot" | "botRevision" | "workflowExecutionEvent"
  >,
): WorkflowAgentExecutionStore {
  return {
    async resolveActor({ spaceId, startedByUserId }) {
      const member = await prisma.spaceMember.findUnique({
        where: { spaceId_userId: { spaceId, userId: startedByUserId } },
        select: { userId: true },
      });
      if (member) return { kind: "user", userId: startedByUserId };
      return { kind: "service", principalId: startedByUserId, mappedUserId: null };
    },
    async loadBot({ spaceId, botId }) {
      return prisma.bot.findFirst({
        where: { id: botId, spaceId },
        select: { id: true, spaceId: true },
      });
    },
    async publishedConfigDigest({ spaceId, botId }) {
      const revision = await prisma.botRevision.findFirst({
        where: { botId, spaceId, status: "PUBLISHED" },
        orderBy: { revisionNumber: "desc" },
        select: { configDigest: true },
      });
      return revision?.configDigest ?? null;
    },
    async authorizeAgentRun() {
      // Authorization policy for workflow:run is enforced at API start; node execution re-checks membership only.
    },
    async recordAgentStarted({ spaceId, workflowExecutionId, payload }) {
      const max = await prisma.workflowExecutionEvent.aggregate({
        where: { workflowExecutionId, spaceId },
        _max: { seq: true },
      });
      await recordWorkflowAgentStartedEvent(prisma, {
        spaceId,
        workflowExecutionId,
        payload,
        nextSeq: (max._max.seq ?? 0) + 1,
      });
    },
  };
}

import type { JobPublisher } from "@ella/adapter-kit";
import { workflowExecuteNodeJob, workflowScheduleJob } from "@ella/adapter-kit";
import { WORKFLOW_SCHEDULE_EVENT_KIND } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { storedExecutionStatusFilter, storedNodeStatusFilter } from "@ella/db";

type Deps = {
  prisma: PrismaClient;
  jobs: Pick<JobPublisher, "enqueue">;
};

const RECONCILE_BATCH = 50;

/** Re-queues workflow work that lost its durable job without creating a new business attempt. */
export function createWorkflowReconciler(deps: Deps): () => Promise<void> {
  return async () => {
    const queuedNodes = await deps.prisma.workflowNodeExecution.findMany({
      where: { status: { in: storedNodeStatusFilter(["queued"]) } },
      select: { id: true, currentOrdinal: true },
      orderBy: { updatedAt: "asc" },
      take: RECONCILE_BATCH,
    });
    for (const node of queuedNodes) {
      // The node records the ordinal when the worker starts it.
      await deps.jobs.enqueue(workflowExecuteNodeJob(node.id, (node.currentOrdinal ?? 0) + 1));
    }

    const runningExecutions = await deps.prisma.workflowExecution.findMany({
      where: {
        status: {
          in: storedExecutionStatusFilter(["queued", "running", "waiting_approval", "paused"]),
        },
      },
      select: {
        id: true,
        events: {
          where: { eventType: WORKFLOW_SCHEDULE_EVENT_KIND },
          orderBy: { seq: "desc" },
          take: 1,
          select: { seq: true },
        },
      },
      orderBy: { updatedAt: "asc" },
      take: RECONCILE_BATCH,
    });
    for (const execution of runningExecutions) {
      const transitionKey = String((execution.events[0]?.seq ?? 0) + 1);
      await deps.jobs.enqueue(workflowScheduleJob(execution.id, transitionKey));
    }
  };
}

import { workflowExecuteNodeJob, workflowScheduleJob } from "@ella/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { createWorkflowReconciler } from "./workflow-reconcile.js";

function reconcileHarness(input: {
  nodes: { id: string; currentOrdinal: number | null }[];
  executions: { id: string; seq: number | null }[];
}) {
  const prisma = {
    workflowNodeExecution: {
      findMany: vi.fn(async () => input.nodes),
    },
    workflowExecution: {
      findMany: vi.fn(async () =>
        input.executions.map((execution) => ({
          id: execution.id,
          events: execution.seq === null ? [] : [{ seq: execution.seq }],
        })),
      ),
    },
  };
  const jobs = { enqueue: vi.fn(async () => undefined) };
  return {
    prisma,
    jobs,
    reconcile: createWorkflowReconciler({ prisma, jobs } as never),
  };
}

describe("createWorkflowReconciler", () => {
  it("re-queues a queued node for its next business attempt without creating one", async () => {
    const harness = reconcileHarness({
      nodes: [
        { id: "node-started", currentOrdinal: 2 },
        { id: "node-fresh", currentOrdinal: null },
      ],
      executions: [],
    });
    await harness.reconcile();

    expect(harness.jobs.enqueue).toHaveBeenCalledWith(workflowExecuteNodeJob("node-started", 3));
    expect(harness.jobs.enqueue).toHaveBeenCalledWith(workflowExecuteNodeJob("node-fresh", 1));
    expect(harness.jobs.enqueue).toHaveBeenCalledTimes(2);
    // Recovery only restores the durable delivery; the executor records the attempt.
    expect(harness.prisma).not.toHaveProperty("workflowNodeAttempt");
  });

  it("re-schedules a live execution after the last committed transition", async () => {
    const harness = reconcileHarness({
      nodes: [],
      executions: [
        { id: "exec-scheduled", seq: 4 },
        { id: "exec-never-scheduled", seq: null },
      ],
    });
    await harness.reconcile();

    expect(harness.jobs.enqueue).toHaveBeenCalledWith(workflowScheduleJob("exec-scheduled", "5"));
    expect(harness.jobs.enqueue).toHaveBeenCalledWith(
      workflowScheduleJob("exec-never-scheduled", "1"),
    );
    expect(harness.jobs.enqueue).toHaveBeenCalledTimes(2);
  });

  it("looks only at queued nodes and unfinished executions", async () => {
    const harness = reconcileHarness({ nodes: [], executions: [] });
    await harness.reconcile();

    expect(harness.prisma.workflowNodeExecution.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: { in: expect.arrayContaining(["QUEUED", "queued"]) } },
        take: 50,
      }),
    );
    expect(harness.prisma.workflowExecution.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: {
            in: expect.arrayContaining([
              "PENDING",
              "RUNNING",
              "WAITING_APPROVAL",
              "PAUSED",
              "queued",
              "running",
              "waiting_approval",
              "paused",
            ]),
          },
        },
        take: 50,
      }),
    );
    expect(harness.jobs.enqueue).not.toHaveBeenCalled();
  });
});

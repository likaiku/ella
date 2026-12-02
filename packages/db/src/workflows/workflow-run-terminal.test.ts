import { workflowScheduleJob } from "@ella/adapter-kit";
import { WORKFLOW_RUN_TERMINAL_HOOK_KIND } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  applyWorkflowRunTerminalSettlement,
  enqueueWorkflowRunTerminalHook,
} from "./workflow-run-terminal.js";
import { bindWorkflowRunTerminalJobs } from "./workflow-run-terminal-jobs.js";

describe("enqueueWorkflowRunTerminalHook", () => {
  it("does not enqueue a second workflow.schedule for the same terminal sourceKey", async () => {
    const hookEvents: { payload: { sourceKey: string } }[] = [];
    const enqueueIn = vi.fn(async () => undefined);
    bindWorkflowRunTerminalJobs({ enqueueIn });
    const tx = {
      workflowNodeExecution: {
        findFirst: vi.fn(async () => ({
          id: "node-1",
          workflowExecutionId: "exec-1",
          spaceId: "space-1",
          status: "running",
        })),
      },
      workflowExecutionEvent: {
        findMany: vi.fn(async () => hookEvents),
        aggregate: vi.fn(async () => ({ _max: { seq: hookEvents.length } })),
        create: vi.fn(async ({ data }) => {
          hookEvents.push({ payload: data.payload });
          return data;
        }),
      },
      run: {
        findFirst: vi.fn(async () => ({
          status: "completed",
          clientNonce: "workflow-node:node-1:1",
        })),
      },
      workflowExecution: { findFirst: vi.fn() },
      workflowNodeAttempt: { updateMany: vi.fn() },
    };
    const jobs = { enqueueIn };
    const input = { spaceId: "space-1", runId: "run-1", cleanupComplete: true };
    await enqueueWorkflowRunTerminalHook(tx as never, jobs, input);
    await enqueueWorkflowRunTerminalHook(tx as never, jobs, input);
    expect(enqueueIn).toHaveBeenCalledTimes(1);
    expect(enqueueIn).toHaveBeenCalledWith(
      expect.anything(),
      workflowScheduleJob("exec-1", "run-terminal:run-1:final"),
    );
    expect(hookEvents).toHaveLength(1);
    expect(hookEvents[0]?.payload.sourceKey).toBe("run-terminal:run-1:final");
    expect(tx.workflowExecutionEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: "run.terminal.hook" }),
      }),
    );
    expect(tx.run.findFirst).toHaveBeenCalledWith({
      where: { id: "run-1", spaceId: "space-1" },
      select: { status: true, clientNonce: true, deadlineAt: true },
    });
    expect(WORKFLOW_RUN_TERMINAL_HOOK_KIND).toBe("run.terminal.hook");
  });
});

describe("applyWorkflowRunTerminalSettlement", () => {
  it("does not advance the node when hook payload status disagrees with the stored run", async () => {
    const update = vi.fn();
    const prisma = {
      $transaction: vi.fn(async (work: (tx: unknown) => Promise<void>) =>
        work({
          workflowNodeExecution: {
            findFirst: vi.fn(async () => ({
              id: "node-1",
              status: "running",
              workflowExecutionId: "exec-1",
              spaceId: "space-1",
              nextRunAt: null,
            })),
            update,
          },
          run: {
            findFirst: vi.fn(async () => ({
              status: "completed",
              clientNonce: "workflow-node:node-1:1",
              deadlineAt: null,
            })),
          },
          workflowExecutionEvent: {
            findMany: vi.fn(async () => [
              {
                payload: {
                  sourceKey: "run-terminal:run-1:final",
                  runId: "run-1",
                  cleanupComplete: true,
                  runStatus: "failed",
                },
              },
            ]),
          },
          workflowNodeAttempt: { updateMany: vi.fn() },
        }),
      ),
    };
    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );
    expect(update).not.toHaveBeenCalled();
  });

  it("marks the owning attempt timed out only after deadline cleanup", async () => {
    const update = vi.fn();
    const attempt = vi.fn();
    const prisma = settlementPrisma({
      runStatus: "failed",
      nonce: "workflow-node:node-1:2",
      phase: "final",
      timeout: true,
      explicitDeadline: true,
      update,
      attempt,
    });
    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id_spaceId: { id: "node-1", spaceId: "space-1" } },
      data: expect.objectContaining({ status: "TIMED_OUT" }),
    });
    expect(attempt).toHaveBeenCalledWith({
      where: { nodeExecutionId: "node-1", spaceId: "space-1", ordinal: 2 },
      data: expect.objectContaining({ status: "FAILED" }),
    });
  });

  it("leaves the node running while deadline cleanup is still pending", async () => {
    const update = vi.fn();
    const prisma = settlementPrisma({
      runStatus: "failed",
      nonce: "workflow-node:node-1:2",
      phase: "pending",
      timeout: true,
      explicitDeadline: true,
      update,
      attempt: vi.fn(),
    });
    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:pending" },
    );
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps an ordinary failure and a product-lifetime timeout failed", async () => {
    const update = vi.fn();
    const prisma = settlementPrisma({
      runStatus: "failed",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: false,
      explicitDeadline: false,
      update,
      attempt: vi.fn(),
    });
    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id_spaceId: { id: "node-1", spaceId: "space-1" } },
      data: expect.objectContaining({ status: "FAILED" }),
    });

    update.mockClear();
    const lifetime = settlementPrisma({
      runStatus: "failed",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: true,
      explicitDeadline: false,
      update,
      attempt: vi.fn(),
    });
    await applyWorkflowRunTerminalSettlement(
      { prisma: lifetime as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id_spaceId: { id: "node-1", spaceId: "space-1" } },
      data: expect.objectContaining({ status: "FAILED" }),
    });
  });

  it("keeps a cancelled run cancelled when a timeout record also exists", async () => {
    const update = vi.fn();
    const prisma = settlementPrisma({
      runStatus: "cancelled",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: true,
      explicitDeadline: true,
      update,
      attempt: vi.fn(),
    });
    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id_spaceId: { id: "node-1", spaceId: "space-1" } },
      data: expect.objectContaining({ status: "CANCELLED" }),
    });
  });
});

function settlementPrisma(input: {
  runStatus: string;
  nonce: string;
  phase: "pending" | "final";
  timeout: boolean;
  explicitDeadline: boolean;
  update: ReturnType<typeof vi.fn>;
  attempt: ReturnType<typeof vi.fn>;
}) {
  return {
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<void>) =>
      work({
        workflowNodeExecution: {
          findFirst: vi.fn(async () => ({
            id: "node-1",
            status: "running",
            workflowExecutionId: "exec-1",
            spaceId: "space-1",
            nextRunAt: null,
          })),
          update: input.update,
        },
        run: {
          findFirst: vi.fn(async () => ({
            status: input.runStatus,
            clientNonce: input.nonce,
            deadlineAt: input.explicitDeadline ? new Date("2026-01-01T00:00:30.000Z") : null,
          })),
        },
        runControlRequest: {
          findFirst: vi.fn(async () => (input.timeout ? { id: "timeout-1" } : null)),
        },
        workflowExecutionEvent: {
          findMany: vi.fn(async () => [
            {
              payload: {
                sourceKey: `run-terminal:run-1:${input.phase}`,
                runId: "run-1",
                cleanupComplete: input.phase === "final",
                runStatus: input.runStatus,
              },
            },
          ]),
        },
        workflowNodeAttempt: { updateMany: input.attempt },
      }),
    ),
  };
}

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

describe("workflow run output projection", () => {
  it("stores the final agent text as { text } for a v2 definition", async () => {
    const update = vi.fn(async () => ({ count: 1 }));
    const prisma = settlementPrisma({
      runStatus: "completed",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: false,
      explicitDeadline: false,
      update,
      attempt: vi.fn(),
      nodeType: "agent",
      definition: {
        schemaVersion: 1,
        ioVersion: 2,
        nodes: [{ nodeKey: "node-1", type: "agent", config: {} }],
        edges: [],
      },
      messages: [{ id: "message-1", blocks: [{ kind: "text", text: "Summary ready" }] }],
    });

    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ output: { text: "Summary ready" } }),
      }),
    );
  });

  it("preserves a structured tool output without an output mapping", async () => {
    const update = vi.fn(async () => ({ count: 1 }));
    const prisma = settlementPrisma({
      runStatus: "completed",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: false,
      explicitDeadline: false,
      update,
      attempt: vi.fn(),
      nodeType: "tool",
      nodeOutput: { tickets: [{ id: "T-1" }] },
      definition: {
        schemaVersion: 1,
        ioVersion: 2,
        nodes: [{ nodeKey: "node-1", type: "tool", config: {} }],
        edges: [],
      },
    });

    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ output: { tickets: [{ id: "T-1" }] } }),
      }),
    );
  });

  it("fails the node with a stable code when the final agent text is missing", async () => {
    const update = vi.fn(async () => ({ count: 1 }));
    const attempt = vi.fn(async () => ({ count: 1 }));
    const prisma = settlementPrisma({
      runStatus: "completed",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: false,
      explicitDeadline: false,
      update,
      attempt,
      nodeType: "agent",
      definition: {
        schemaVersion: 1,
        ioVersion: 2,
        nodes: [{ nodeKey: "node-1", type: "agent", config: {} }],
        edges: [],
      },
      messages: [],
    });

    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          error: { code: "workflow.output.agent_text" },
        }),
      }),
    );
    expect(attempt).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
  });

  it("fails the node when its outputMapping references an absent field", async () => {
    const update = vi.fn(async () => ({ count: 1 }));
    const prisma = settlementPrisma({
      runStatus: "completed",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: false,
      explicitDeadline: false,
      update,
      attempt: vi.fn(),
      nodeType: "tool",
      nodeOutput: { total: null },
      definition: {
        schemaVersion: 1,
        ioVersion: 2,
        nodes: [
          {
            nodeKey: "node-1",
            type: "tool",
            config: {},
            outputMapping: { title: "{{ output.title }}" },
          },
        ],
        edges: [],
      },
    });

    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          error: { code: "workflow.context.missing" },
        }),
      }),
    );
  });

  it("does not reinterpret ignored outputMapping for a v1 definition", async () => {
    const update = vi.fn(async () => ({ count: 1 }));
    const prisma = settlementPrisma({
      runStatus: "completed",
      nonce: "workflow-node:node-1:1",
      phase: "final",
      timeout: false,
      explicitDeadline: false,
      update,
      attempt: vi.fn(),
      nodeType: "agent",
      definition: {
        schemaVersion: 1,
        nodes: [
          {
            nodeKey: "node-1",
            type: "agent",
            config: {},
            outputMapping: { summary: "{{ output.text }}" },
          },
        ],
        edges: [],
      },
      messages: [{ id: "message-1", blocks: [{ kind: "text", text: "Legacy text" }] }],
    });

    await applyWorkflowRunTerminalSettlement(
      { prisma: prisma as never },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "run-terminal:run-1:final" },
    );

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.not.objectContaining({ output: expect.anything() }) }),
    );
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
  nodeType?: string;
  nodeOutput?: unknown;
  definition?: unknown;
  messages?: Array<{ id: string; blocks: unknown }>;
}) {
  const definition = input.definition ?? {
    schemaVersion: 1,
    nodes: [{ nodeKey: "node-1", type: "agent", config: {} }],
    edges: [],
  };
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
            nodeKey: "node-1",
            nodeType: input.nodeType ?? "agent",
            output: input.nodeOutput ?? null,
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
        workflowExecution: {
          findFirst: vi.fn(async () => ({
            workflowVersion: { definition },
          })),
        },
        message: {
          findMany: vi.fn(async () => input.messages ?? []),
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

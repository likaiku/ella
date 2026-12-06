import { describe, expect, it, vi } from "vitest";

vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ella/db")>()),
  withLease: vi.fn(async (_prisma, _key, _options, work) => work({ fence: "fence-1" })),
}));

import { executeWorkflowNode } from "./workflow-node-executor.js";

const definition = {
  schemaVersion: 1,
  ioVersion: 2,
  nodes: [
    { nodeKey: "fetch", type: "tool", config: {} },
    {
      nodeKey: "check",
      type: "condition",
      config: { when: { op: "equals", path: "nodes.fetch.output.status", value: "open" } },
      outputMapping: { result: "{{ output.matched }}" },
    },
    { nodeKey: "taken", type: "end", config: {} },
    { nodeKey: "other", type: "end", config: {} },
  ],
  edges: [
    { source: "fetch", target: "check" },
    { source: "check", target: "taken", when: "true" },
    { source: "check", target: "other", when: "false" },
  ],
};

function harness(input: {
  definition?: unknown;
  predecessors?: Array<{
    nodeKey: string;
    status: string;
    output: unknown;
    currentOrdinal?: number | null;
  }>;
}) {
  const nodeUpdate = vi.fn(async () => ({ count: 1 }));
  const skip = vi.fn(async () => ({ count: 1 }));
  const predecessorRows = input.predecessors ?? [
    { nodeKey: "fetch", status: "SUCCEEDED", output: { status: "open" }, currentOrdinal: 1 },
  ];
  const tx = {
    $queryRaw: vi.fn(async () => []),
    workflowNodeExecution: {
      findFirst: vi.fn(async () => ({
        status: "QUEUED",
        nextRunAt: null,
        currentOrdinal: null,
        workflowExecution: { status: "RUNNING" },
      })),
      findMany: vi.fn(async () => predecessorRows),
      update: nodeUpdate,
      updateMany: skip,
    },
    workflowNodeAttempt: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "attempt-1", ordinal: 1, startedAt: new Date() })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    workflowExecutionEvent: {
      aggregate: vi.fn(async () => ({ _max: { seq: 3 } })),
    },
  };
  const prisma = {
    workflowNodeExecution: {
      findFirst: vi.fn(async () => ({
        id: "node-check",
        status: "QUEUED",
        nodeKey: "check",
        input: null,
        workflowExecutionId: "exec-1",
        workflowExecution: {
          id: "exec-1",
          status: "RUNNING",
          spaceId: "space-1",
          startedByUserId: "user-1",
          input: { customer: "Ada" },
          workflowVersionId: "version-1",
          workflowVersion: {
            id: "version-1",
            definition: input.definition ?? definition,
            definitionDigest: "sha256:digest",
          },
        },
      })),
    },
    $transaction: vi.fn(async (work: (client: unknown) => Promise<void>) => work(tx)),
  };
  const jobs = {
    enqueue: vi.fn(async () => undefined),
    enqueueIn: vi.fn(async () => undefined),
  };
  return { prisma, jobs, nodeUpdate, skip, tx };
}

describe("executeWorkflowNode v2 I/O", () => {
  it("reads a direct predecessor and projects condition output before skipping a branch", async () => {
    const h = harness({});

    await executeWorkflowNode(
      { prisma: h.prisma as never, jobs: h.jobs },
      { spaceId: "space-1", nodeExecutionId: "node-check", ordinal: 1 },
    );

    expect(h.nodeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { output: { result: true } } }),
    );
    expect(h.nodeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SUCCEEDED" }),
      }),
    );
    expect(h.skip).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ nodeKey: { in: ["other"] } }),
        data: { status: "SKIPPED", finishedAt: expect.any(Date) },
      }),
    );
  });

  it("fails before running the condition when a direct predecessor was skipped", async () => {
    const h = harness({
      predecessors: [{ nodeKey: "fetch", status: "SKIPPED", output: null }],
    });

    await executeWorkflowNode(
      { prisma: h.prisma as never, jobs: h.jobs },
      { spaceId: "space-1", nodeExecutionId: "node-check", ordinal: 1 },
    );

    expect(h.nodeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { error: { code: "workflow.context.skipped" } } }),
    );
    expect(h.nodeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
    expect(h.skip).not.toHaveBeenCalled();
  });

  it("fails a condition on a missing predecessor field without skipping either branch", async () => {
    const h = harness({
      predecessors: [{ nodeKey: "fetch", status: "SUCCEEDED", output: {}, currentOrdinal: 1 }],
    });

    await executeWorkflowNode(
      { prisma: h.prisma as never, jobs: h.jobs },
      { spaceId: "space-1", nodeExecutionId: "node-check", ordinal: 1 },
    );

    expect(h.nodeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { error: { code: "workflow.context.missing" } } }),
    );
    expect(h.nodeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
    expect(h.skip).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from "vitest";
import { createWorkflowExecution, ensureNodeAttempt } from "./workflow-execution.js";

const versionRow = {
  id: "ver-1",
  spaceId: "space-1",
  workflowDefinitionId: "def-1",
  definitionDigest: "sha256:from-version",
  definition: {
    schemaVersion: 1,
    nodes: [
      { nodeKey: "start", type: "agent", config: { botId: "bot" } },
      { nodeKey: "done", type: "end", config: {} },
    ],
    edges: [{ source: "start", target: "done" }],
  },
  status: "published",
};

function createPrismaMock() {
  const events: { kind: string; payload: unknown }[] = [];
  const attempts: {
    nodeExecutionId: string;
    ordinal: number;
    configDigest?: string | null;
    startedAt?: Date;
  }[] = [];
  let executionDigest = "";
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "space-1" }]),
    workflowVersion: {
      findFirst: vi.fn(async () => versionRow),
    },
    workflowExecution: {
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }) => {
        executionDigest = data.definitionDigest;
        return { id: data.id, ...data };
      }),
      findFirst: vi.fn(async () => ({ id: "exec-1", spaceId: "space-1", status: "queued" })),
      update: vi.fn(async () => undefined),
    },
    workflowNodeExecution: {
      createMany: vi.fn(async () => ({ count: 2 })),
      findFirst: vi.fn(async () => ({ id: "node-1", status: "queued", nodeKey: "start" })),
      update: vi.fn(async () => undefined),
    },
    workflowNodeAttempt: {
      findFirst: vi.fn(async ({ where }) => {
        const row = attempts.find(
          (candidate) =>
            candidate.nodeExecutionId === where.nodeExecutionId &&
            candidate.ordinal === where.ordinal,
        );
        return row ? { id: "att-1", ordinal: where.ordinal, startedAt: row.startedAt } : null;
      }),
      create: vi.fn(async ({ data }) => {
        attempts.push({
          nodeExecutionId: data.nodeExecutionId,
          ordinal: data.ordinal,
          configDigest: data.configDigest ?? null,
          startedAt: data.startedAt,
        });
        return { id: "att-1", ordinal: data.ordinal, startedAt: data.startedAt };
      }),
    },
    workflowExecutionEvent: {
      findFirst: vi.fn(async ({ where }) =>
        events.find(
          (event) =>
            (event.payload as { transitionKey?: string }).transitionKey ===
            where.payload?.path?.[1],
        )
          ? events[0]
          : null,
      ),
      create: vi.fn(async ({ data }) => {
        events.push({ kind: data.kind, payload: data.payload });
        return { id: "evt-1", ...data };
      }),
      aggregate: vi.fn(async () => ({ _max: { seq: events.length } })),
    },
  };
  const jobs = {
    enqueueIn: vi.fn(async () => undefined),
    enqueue: vi.fn(async () => undefined),
  };
  return {
    prisma: {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
      ...tx,
    },
    tx,
    jobs,
    events,
    attempts,
    get executionDigest() {
      return executionDigest;
    },
  };
}

describe("createWorkflowExecution", () => {
  it("pins the digest from the version row and writes committed columns", async () => {
    const f = createPrismaMock();
    const created = await createWorkflowExecution(
      { prisma: f.prisma as never, jobs: f.jobs },
      {
        spaceId: "space-1",
        workflowVersionId: "ver-1",
        startedByUserId: "user-1",
        input: { ok: true },
        definitionDigest: "sha256:ignored",
      },
    );
    expect(created.definitionDigest).toBe("sha256:from-version");
    expect(f.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(f.tx.workflowExecution.count).toHaveBeenCalledOnce();
    const execution = f.tx.workflowExecution.create.mock.calls[0]?.[0].data;
    expect(execution.status).toBe("PENDING");
    expect(execution).not.toHaveProperty("definitionDigest");
    expect(f.tx.workflowNodeExecution.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ nodeKey: "start", nodeType: "agent", status: "PENDING" }),
        expect.objectContaining({ nodeKey: "done", nodeType: "end", status: "PENDING" }),
      ],
    });
    const event = f.tx.workflowExecutionEvent.create.mock.calls[0]?.[0].data;
    expect(event.eventType).toBe("execution.started");
    expect(event).not.toHaveProperty("kind");
  });

  it("rejects secret-shaped execution input keys", async () => {
    const f = createPrismaMock();
    await expect(
      createWorkflowExecution(
        { prisma: f.prisma as never, jobs: f.jobs },
        {
          spaceId: "space-1",
          workflowVersionId: "ver-1",
          startedByUserId: "user-1",
          input: { nested: { apiKey: "nope" } },
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.input.secret" });
  });
});

describe("ensureNodeAttempt", () => {
  it("does not create a second node attempt when the same ordinal is replayed", async () => {
    const f = createPrismaMock();
    const first = await ensureNodeAttempt(f.prisma as never, {
      spaceId: "space-1",
      nodeExecutionId: "node-1",
      ordinal: 1,
    });
    const second = await ensureNodeAttempt(f.prisma as never, {
      spaceId: "space-1",
      nodeExecutionId: "node-1",
      ordinal: 1,
    });
    expect(first.id).toBe("att-1");
    expect(second.id).toBe("att-1");
    expect(first.startedAt).toBeInstanceOf(Date);
    expect(second.startedAt).toBe(first.startedAt);
    expect(f.attempts).toHaveLength(1);
  });

  it("stores the config digest passed at creation and keeps a missing digest null", async () => {
    const digest = `sha256:${"b".repeat(64)}`;
    const withDigest = createPrismaMock();
    await ensureNodeAttempt(withDigest.prisma as never, {
      spaceId: "space-1",
      nodeExecutionId: "node-1",
      ordinal: 2,
      configDigest: digest,
    });
    expect(withDigest.attempts[0]?.configDigest).toBe(digest);
    const createdAttempt = withDigest.tx.workflowNodeAttempt.create.mock.calls[0]?.[0].data;
    expect(createdAttempt).toMatchObject({
      status: "RUNNING",
      configDigest: digest,
    });
    expect(createdAttempt.startedAt).toBeInstanceOf(Date);

    const withoutDigest = createPrismaMock();
    await ensureNodeAttempt(withoutDigest.prisma as never, {
      spaceId: "space-1",
      nodeExecutionId: "node-1",
      ordinal: 3,
    });
    expect(withoutDigest.attempts[0]?.configDigest).toBeNull();
  });
});

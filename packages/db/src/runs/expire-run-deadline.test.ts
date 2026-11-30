import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "../database/client.js";
import { expireRunDeadline } from "./expire-run-deadline.js";

vi.mock("../threads/events.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../threads/events.js")>()),
  appendEventInTransaction: vi.fn(async () => ({ seq: 7 })),
}));
vi.mock("./run-secrets.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-secrets.js")>()),
  clearEndedRunState: vi.fn(async () => undefined),
}));

const createdAt = new Date("2026-11-01T00:00:00.000Z");
const now = new Date("2026-11-01T00:01:00.000Z");

function fixture(
  current: Partial<{
    status: string;
    createdAt: Date;
    leaseOwner: string | null;
    leaseExpiresAt: Date | null;
    spaceId: string;
    threadId: string;
    botId: string;
  }> = {},
) {
  const locked: string[] = [];
  const client = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join("?");
      locked.push(query);
      return query.includes("FROM bots") ? [{ id: "bot-1" }] : [{ id: "thread-1" }];
    }),
    run: {
      findUnique: vi
        .fn()
        .mockResolvedValueOnce({
          status: "queued",
          createdAt,
          leaseOwner: null,
          leaseExpiresAt: null,
          spaceId: "space-1",
          threadId: "thread-1",
          botId: "bot-1",
          ...current,
        })
        .mockResolvedValueOnce({
          id: "run-1",
          taskId: "task-1",
          spaceId: "space-1",
          threadId: "thread-1",
          botId: "bot-1",
          userId: "user-1",
          sourceMessage: null,
        }),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => ({
        id: "run-1",
        taskId: "task-1",
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        userId: "user-1",
        sourceMessage: null,
      })),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "continuation-1" })),
    },
    attempt: { updateMany: vi.fn(async () => ({ count: 0 })) },
    task: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(async () => ({ id: "continuation-task-1" })),
    },
    message: { findFirst: vi.fn(async () => null) },
    event: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    steeringMessage: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      findMany: vi.fn(async () => [
        {
          id: "steering-1",
          userId: "user-1",
          originTrigger: null,
          message: { id: "message-1", blocks: [{ kind: "text", text: "continue" }], seq: 1 },
        },
      ]),
    },
    computerExecutionLease: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    runControlRequest: {
      create: vi.fn(async () => ({ id: "control-1" })),
    },
  };
  return { ...client, locked };
}

describe("expireRunDeadline", () => {
  it("does not expose a steering continuation before provider cleanup completes", async () => {
    const tx = fixture();

    const result = await expireRunDeadline(tx as unknown as Prisma.TransactionClient, {
      runId: "run-1",
      threadId: "thread-1",
      status: "queued",
      createdAt,
      leaseExpiresAt: null,
      now,
    });

    expect(result).toMatchObject({ seq: 7, controlRequestId: "control-1" });
    expect(result).not.toHaveProperty("continuationRunId");
    const botLock = tx.locked.findIndex((query) => query.includes("FROM bots"));
    expect(botLock).toBeGreaterThan(tx.locked.findIndex((query) => query.includes("FROM threads")));
    expect(tx.$queryRaw.mock.invocationCallOrder[botLock]).toBeLessThan(
      tx.run.updateMany.mock.invocationCallOrder[0]!,
    );
    expect(tx.computerExecutionLease.updateMany).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.run.create).not.toHaveBeenCalled();
    expect(tx.runControlRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "timeout",
        result: { runId: "run-1", status: "failed" },
        cleanup: expect.objectContaining({ runIds: ["run-1"] }),
      }),
      select: { id: true },
    });
  });

  it.each(["leased", "running"] as const)(
    "fails and fences a %s run only after its exact lease expires",
    async (status) => {
      const expiredAt = new Date(now.getTime() - 1);
      const tx = fixture({
        status,
        leaseOwner: "worker-1",
        leaseExpiresAt: expiredAt,
      });

      await expect(
        expireRunDeadline(tx as unknown as Prisma.TransactionClient, {
          runId: "run-1",
          threadId: "thread-1",
          status,
          createdAt,
          leaseExpiresAt: expiredAt,
          now,
        }),
      ).resolves.toMatchObject({ controlRequestId: "control-1" });

      expect(tx.run.updateMany).toHaveBeenCalledWith({
        where: {
          id: "run-1",
          status,
          createdAt,
          leaseExpiresAt: expiredAt,
        },
        data: expect.objectContaining({
          status: "failed",
          completedAt: now,
          leaseOwner: null,
          leaseExpiresAt: null,
        }),
      });
      expect(tx.attempt.updateMany).toHaveBeenCalledWith({
        where: { runId: "run-1", status: { in: ["running", "waiting_input", "waiting_takeover"] } },
        data: expect.objectContaining({ status: "failed", finishedAt: now }),
      });
      expect(tx.runControlRequest.create).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      name: "a live lease",
      current: {
        status: "running",
        leaseOwner: "worker-1",
        leaseExpiresAt: new Date(now.getTime() + 1),
      },
      input: { status: "running", leaseExpiresAt: new Date(now.getTime() + 1) },
    },
    {
      name: "a renewed lease",
      current: {
        status: "running",
        leaseOwner: "worker-1",
        leaseExpiresAt: new Date(now.getTime() + 1),
      },
      input: { status: "running", leaseExpiresAt: new Date(now.getTime() - 1) },
    },
    {
      name: "a changed run",
      current: {
        status: "running",
        leaseOwner: "worker-1",
        leaseExpiresAt: new Date(now.getTime() - 1),
      },
      input: { status: "queued", leaseExpiresAt: null },
    },
    {
      name: "a new run with a reused id",
      current: { status: "queued", createdAt: new Date(createdAt.getTime() + 1) },
      input: { status: "queued", leaseExpiresAt: null },
    },
    {
      name: "an attempt still owning a paused run",
      current: { status: "waiting_input", leaseOwner: "worker-1" },
      input: { status: "waiting_input", leaseExpiresAt: null },
    },
  ] as const)("does not fail $name", async ({ current, input }) => {
    const tx = fixture(current);

    await expect(
      expireRunDeadline(tx as unknown as Prisma.TransactionClient, {
        runId: "run-1",
        threadId: "thread-1",
        createdAt,
        now,
        ...input,
      }),
    ).resolves.toBeNull();

    expect(tx.run.updateMany).not.toHaveBeenCalled();
    expect(tx.attempt.updateMany).not.toHaveBeenCalled();
    expect(tx.runControlRequest.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.run.create).not.toHaveBeenCalled();
  });
});

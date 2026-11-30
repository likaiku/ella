import { finishRunCancellation, recoverRunCancellationCleanups } from "@ella/adapters";
import type { Actor } from "@ella/contracts";
import { completeRunPause } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { cancelSpaceRun, pauseSpaceRun, resumeSpaceRun, retrySpaceRun } from "./run-controls.js";

describe("run control lock order", () => {
  it.each([
    [
      "cancel",
      (prisma: never, actor: Actor) =>
        cancelSpaceRun(prisma, actor, { runId: "run-1", idempotencyKey: "key" }),
    ],
    [
      "pause",
      (prisma: never, actor: Actor) =>
        pauseSpaceRun(prisma, actor, { runId: "run-1", idempotencyKey: "key" }),
    ],
    [
      "resume",
      (prisma: never, actor: Actor) =>
        resumeSpaceRun(prisma, actor, { runId: "run-1", generation: 1, idempotencyKey: "key" }),
    ],
    [
      "retry",
      (prisma: never, actor: Actor) =>
        retrySpaceRun(prisma, actor, { runId: "run-1", idempotencyKey: "key" }),
    ],
  ])("locks the thread before the run for %s", async (_name, control) => {
    const locked: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const query = strings.join("?");
        locked.push(query);
        if (query.includes("FROM runs")) throw new Error("lock probe");
        return [{ id: "locked" }];
      }),
      run: {
        findFirst: vi.fn(async () => ({ threadId: "thread-1", botId: "bot-1" })),
        findMany: vi.fn(async () => []),
      },
    };
    const prisma = {
      runControlRequest: { findUnique: vi.fn(async () => undefined) },
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    } as never;

    await expect(
      control(prisma, { spaceId: "space-1", userId: "user-1" } as Actor),
    ).rejects.toThrow("lock probe");
    expect(locked.findIndex((query) => query.includes("FROM threads"))).toBeLessThan(
      locked.findIndex((query) => query.includes("FROM runs")),
    );
  });

  it("locks the thread before the active bot and source run when retrying", async () => {
    const locked: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        locked.push(strings.join("?"));
        if (strings.join("?").includes("FROM runs")) throw new Error("lock probe");
        return [{ id: "locked" }];
      }),
      run: { findFirst: vi.fn(async () => ({ threadId: "thread-1", botId: "bot-1" })) },
    };
    const prisma = {
      runControlRequest: { findUnique: vi.fn(async () => undefined) },
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    } as never;

    await expect(
      retrySpaceRun(prisma, { spaceId: "space-1", userId: "user-1" } as Actor, {
        runId: "run-1",
        idempotencyKey: "key",
      }),
    ).rejects.toThrow("lock probe");
    expect(locked).toEqual([
      expect.stringContaining("FROM threads"),
      expect.stringContaining("FROM bots"),
      expect.stringContaining("FROM runs"),
    ]);
  });

  it("locks the thread before the run when confirming a pause", async () => {
    const locked: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        locked.push(strings.join("?"));
        throw new Error("lock probe");
      }),
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    } as never;

    await expect(
      completeRunPause(prisma, {
        runId: "run-1",
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        workerId: "worker-1",
        fence: 1,
        attemptId: "attempt-1",
        checkpoint: "checkpoint",
      }),
    ).rejects.toThrow("lock probe");
    expect(locked[0]).toContain("FROM threads");
    expect(locked[0]).not.toContain("FROM runs");
  });
  it("locks every cancellation bot before locking any affected run", async () => {
    const locked: string[] = [];
    const botLockValues: unknown[][] = [];
    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const query = strings.join("?");
        locked.push(query);
        if (query.includes("FROM bots")) {
          botLockValues.push(values);
          return [{ id: "bot-a" }, { id: "bot-b" }];
        }
        if (query.includes("FROM runs")) throw new Error("lock probe");
        return [{ id: "locked" }];
      }),
      run: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ threadId: "thread-1", botId: "bot-b" })
          .mockResolvedValueOnce({
            id: "run-1",
            botId: "bot-b",
            threadId: "thread-1",
            status: "running",
          }),
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ threadId: "thread-child" }])
          .mockResolvedValueOnce([{ botId: "bot-a" }])
          .mockResolvedValueOnce([{ id: "run-child", botId: "bot-a", threadId: "thread-child" }]),
      },
      runControlRequest: { findUnique: vi.fn(async () => undefined) },
    };
    const prisma = {
      runControlRequest: { findUnique: vi.fn(async () => undefined) },
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    } as never;

    await expect(
      cancelSpaceRun(prisma, { spaceId: "space-1", userId: "user-1" } as Actor, {
        runId: "run-1",
        idempotencyKey: "key",
      }),
    ).rejects.toThrow("lock probe");
    const botLock = locked.findIndex((query) => query.includes("FROM bots"));
    expect(botLock).toBeGreaterThan(locked.findIndex((query) => query.includes("FROM threads")));
    expect(botLock).toBeLessThan(locked.findIndex((query) => query.includes("FROM runs")));
    expect(botLockValues[0]?.[0]).toEqual(["bot-a", "bot-b"]);
  });
});

describe("cancellation cleanup", () => {
  it("recovers timeout cleanups through the same at-least-once path as cancellation", async () => {
    const findMany = vi.fn(async () => []);

    await expect(
      recoverRunCancellationCleanups({
        prisma: { runControlRequest: { findMany } } as never,
        sandbox: {} as never,
        events: {} as never,
        jobs: { enqueue: vi.fn() } as never,
      }),
    ).resolves.toBe(0);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ action: { in: ["cancel", "timeout"] } }),
      }),
    );
  });

  it("still tears down computer work and expires leases when notifications fail", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const complete = vi.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => [{ id: "bot-1", archivedAt: null }]),
      computerExecutionLease: { updateMany },
      externalEffect: { findMany: vi.fn(async () => []) },
      runControlRequest: {
        findFirst: vi.fn(async () => ({
          action: "cancel",
          cleanupCompletedAt: null,
          run: { botId: "bot-1", threadId: "thread-1", spaceId: "space-1" },
        })),
        updateMany: complete,
      },
    };
    const transaction = vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx));
    const cancelRunWork = vi.fn(async () => undefined);
    const releaseScreen = vi.fn(async () => undefined);
    const events = {
      notify: vi.fn(async () => {
        throw new Error("notify failed");
      }),
      publishSpaceChange: vi.fn(async () => {
        throw new Error("publish failed");
      }),
    };
    const deps = {
      prisma: {
        computerExecutionLease: { updateMany },
        runControlRequest: { updateMany: complete },
        $transaction: transaction,
      },
      sandbox: { cancelRunWork, releaseScreen },
      events,
    } as unknown as Parameters<typeof finishRunCancellation>[0];

    await expect(
      finishRunCancellation(
        deps,
        { spaceId: "space-1", userId: "user-1" },
        {
          runIds: ["run-1"],
          computers: [
            {
              id: "computer-1",
              homeKey: "home-1",
              kind: "fixture",
              providerRef: "provider-ref",
            },
          ],
          leases: [{ computerId: "computer-1", botId: "bot-1", runId: "run-1", fence: 1 }],
          eventSeqByThread: new Map([["thread-1", 2]]),
          stoppedHelpers: [
            {
              id: "helper-1",
              userId: "user-1",
              spaceId: "space-1",
              botId: "bot-1",
              threadId: "thread-1",
              sourceMessageId: null,
            },
          ],
        },
        "request-1",
      ),
    ).resolves.toBeNull();

    expect(transaction).toHaveBeenCalled();
    expect(cancelRunWork).toHaveBeenCalledOnce();
    expect(releaseScreen).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledWith({
      where: { runId: { in: ["run-1"] } },
      data: { expiresAt: new Date(0) },
    });
    expect(complete).toHaveBeenCalledWith({
      where: { id: "request-1", spaceId: "space-1", cleanupCompletedAt: null },
      data: { cleanupCompletedAt: expect.any(Date) },
    });
    expect(vi.mocked(events.notify).mock.invocationCallOrder[0]).toBeLessThan(
      cancelRunWork.mock.invocationCallOrder[0]!,
    );
  });

  it("leaves cleanup pending when provider teardown fails", async () => {
    const complete = vi.fn(async () => ({ count: 1 }));
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const events = { notify: vi.fn(), publishSpaceChange: vi.fn() };
    const deps = {
      prisma: {
        computerExecutionLease: { updateMany },
        runControlRequest: { updateMany: complete },
      },
      sandbox: {
        cancelRunWork: vi.fn(async () => {
          throw new Error("provider teardown failed");
        }),
      },
      events,
    } as unknown as Parameters<typeof finishRunCancellation>[0];

    await expect(
      finishRunCancellation(
        deps,
        { spaceId: "space-1", userId: "user-1" },
        {
          runIds: ["run-1"],
          computers: [
            {
              id: "computer-1",
              homeKey: "home-1",
              kind: "fixture",
              providerRef: "provider-ref",
            },
          ],
          leases: [{ computerId: "computer-1", botId: "bot-1", runId: "run-1", fence: 1 }],
          eventSeqByThread: new Map([["thread-1", 2]]),
          stoppedHelpers: [],
        },
        "request-1",
      ),
    ).rejects.toThrow("provider teardown failed");
    expect(updateMany).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(events.notify).toHaveBeenCalledOnce();
    expect(events.publishSpaceChange).toHaveBeenCalledWith("space-1", "runs");
    const notificationOrder = vi.mocked(events.notify).mock.invocationCallOrder[0]!;
    const teardownOrder = vi.mocked(deps.sandbox.cancelRunWork!).mock.invocationCallOrder[0]!;
    expect(notificationOrder).toBeLessThan(teardownOrder);
  });

  it("does not mark cleanup complete when lease expiry fails", async () => {
    const complete = vi.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => [{ id: "bot-1", archivedAt: null }]),
      computerExecutionLease: {
        updateMany: vi.fn(async () => {
          throw new Error("lease expiry unavailable");
        }),
      },
      externalEffect: { findMany: vi.fn(async () => []) },
      runControlRequest: {
        findFirst: vi.fn(async () => ({
          action: "cancel",
          cleanupCompletedAt: null,
          run: { botId: "bot-1", threadId: "thread-1", spaceId: "space-1" },
        })),
        updateMany: complete,
      },
    };
    const deps = {
      prisma: {
        computerExecutionLease: tx.computerExecutionLease,
        runControlRequest: { updateMany: complete },
        $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
      },
      sandbox: {},
      events: { notify: vi.fn(), publishSpaceChange: vi.fn() },
    } as unknown as Parameters<typeof finishRunCancellation>[0];

    await expect(
      finishRunCancellation(
        deps,
        { spaceId: "space-1", userId: "user-1" },
        {
          runIds: ["run-1"],
          computers: [],
          leases: [],
          eventSeqByThread: new Map(),
          stoppedHelpers: [],
        },
        "request-1",
      ),
    ).rejects.toThrow("lease expiry unavailable");
    expect(complete).not.toHaveBeenCalled();
  });
});

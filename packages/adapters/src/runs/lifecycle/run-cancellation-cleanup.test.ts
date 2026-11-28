import { deferred, flush } from "@ella/core/test-async";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { finishRunCancellation } from "./run-cancellation-cleanup.js";

describe("finishRunCancellation", () => {
  it("waits for every provider teardown and keeps leases when one fails", async () => {
    const sibling = deferred();
    const failure = new Error("provider teardown failed");
    const expireLeases = vi.fn(async () => ({ count: 1 }));
    const cancelRunWork = vi.fn(async (_computer: unknown, _id: string, runId: string) => {
      if (runId === "run-1") throw failure;
      await sibling.promise;
    });
    const completion = finishRunCancellation(
      {
        prisma: { computerExecutionLease: { updateMany: expireLeases } } as unknown as PrismaClient,
        sandbox: { cancelRunWork } as never,
      },
      { spaceId: "space-1", userId: "user-1" },
      {
        runIds: ["run-1", "run-2"],
        computers: [
          { id: "computer-1", homeKey: "home-1", kind: "fixture", providerRef: "provider-1" },
          { id: "computer-2", homeKey: "home-2", kind: "fixture", providerRef: "provider-2" },
        ],
        leases: [
          { computerId: "computer-1", botId: "bot-1", runId: "run-1", fence: 1 },
          { computerId: "computer-2", botId: "bot-1", runId: "run-2", fence: 2 },
        ],
        eventSeqByThread: new Map(),
        stoppedHelpers: [],
      },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );

    await flush();
    expect(cancelRunWork).toHaveBeenCalledTimes(2);
    expect(expireLeases).not.toHaveBeenCalled();
    sibling.resolve();
    expect(await completion).toBe(failure);
    expect(expireLeases).not.toHaveBeenCalled();
  });

  it("keeps leases when a required screen release fails", async () => {
    const failure = new Error("screen release failed");
    const expireLeases = vi.fn(async () => ({ count: 1 }));
    const releaseScreen = vi.fn(async () => {
      throw failure;
    });
    const completion = finishRunCancellation(
      {
        prisma: { computerExecutionLease: { updateMany: expireLeases } } as unknown as PrismaClient,
        sandbox: { cancelRunWork: vi.fn(async () => undefined), releaseScreen } as never,
      },
      { spaceId: "space-1", userId: "user-1" },
      {
        runIds: ["run-1"],
        computers: [
          { id: "computer-1", homeKey: "home-1", kind: "fixture", providerRef: "provider-1" },
        ],
        leases: [{ computerId: "computer-1", botId: "bot-1", runId: "run-1", fence: 1 }],
        eventSeqByThread: new Map(),
        stoppedHelpers: [],
      },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );

    await flush();
    expect(await completion).toBe(failure);
    expect(expireLeases).not.toHaveBeenCalled();
  });

  it("wakes runs waiting on the cancelled bot and chat after teardown", async () => {
    const enqueue = vi.fn(async () => undefined);
    const findFirst = vi.fn().mockResolvedValue({ id: "run-next" });
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ id: "run-1", botId: "bot-1", threadId: "thread-1" }])
      .mockResolvedValueOnce([{ id: "run-chat" }]);

    await finishRunCancellation(
      {
        prisma: {
          computerExecutionLease: { updateMany: vi.fn(async () => ({ count: 0 })) },
          run: { findFirst, findMany },
        } as unknown as PrismaClient,
        sandbox: {} as never,
        jobs: { enqueue },
      },
      { spaceId: "space-1", userId: "user-1" },
      {
        runIds: ["run-1"],
        computers: [],
        leases: [],
        eventSeqByThread: new Map(),
        stoppedHelpers: [],
      },
    );

    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ name: "run.continue", payload: { runId: "run-next" } }),
    );
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ name: "run.continue", payload: { runId: "run-chat" } }),
    );
  });

  it("leaves cleanup pending when stopped helper settlement has no thread events", async () => {
    const cleanup = {
      runIds: ["run-1"],
      computers: [],
      leases: [],
      eventSeqByThread: new Map<string, number>(),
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
    };

    await expect(
      finishRunCancellation(
        { prisma: {} as PrismaClient, sandbox: {} as never },
        { spaceId: "space-1", userId: "user-1" },
        cleanup,
        "control-1",
      ),
    ).rejects.toThrow("Thread events are required to settle stopped helpers");
  });
});

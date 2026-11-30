import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import { completeRunCancellationCleanup } from "./complete-run-cancellation-cleanup.js";

function fixture(options: { archivedAt?: Date | null; action?: "cancel" | "timeout" } = {}) {
  let request: {
    id: string;
    spaceId: string;
    runId: string;
    action: "cancel" | "timeout";
    result: { runId: string; status: string; continuationRunId?: string | null };
    cleanupCompletedAt: Date | null;
    run: { botId: string; threadId: string; spaceId: string };
  } = {
    id: "control-1",
    spaceId: "space-1",
    runId: "run-1",
    action: options.action ?? "timeout",
    result:
      options.action === "cancel"
        ? { runId: "run-1", status: "cancelled" }
        : { runId: "run-1", status: "failed" },
    cleanupCompletedAt: null,
    run: { botId: "bot-1", threadId: "thread-1", spaceId: "space-1" },
  };
  const client = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join("");
      if (sql.includes("FROM bots"))
        return [{ id: "bot-1", archivedAt: options.archivedAt ?? null }];
      return [];
    }),
    runControlRequest: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; spaceId: string } }) =>
        where.id === request.id && where.spaceId === request.spaceId ? request : null,
      ),
      updateMany: vi.fn(
        async ({
          data,
        }: {
          data: { cleanupCompletedAt: Date; result?: typeof request.result };
        }) => {
          if (request.cleanupCompletedAt) return { count: 0 };
          request = { ...request, ...data };
          return { count: 1 };
        },
      ),
    },
    run: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "continuation-1" })),
    },
    task: { create: vi.fn(async () => ({ id: "continuation-task-1" })) },
    steeringMessage: {
      findMany: vi.fn(async () => [
        {
          id: "steering-1",
          userId: "user-1",
          originTrigger: null,
          message: { id: "message-1", blocks: [{ kind: "text", text: "continue" }], seq: 1 },
        },
      ]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  return {
    client,
    request: () => request,
    complete: (beforeComplete?: (tx: Prisma.TransactionClient) => Promise<void>) =>
      completeRunCancellationCleanup(client as unknown as Prisma.TransactionClient, {
        controlRequestId: "control-1",
        spaceId: "space-1",
        beforeComplete,
      }),
  };
}

describe("completeRunCancellationCleanup", () => {
  it("locks the thread before the bot and control request", async () => {
    const f = fixture();

    await f.complete();

    const queries = f.client.$queryRaw.mock.calls.map(([strings]) => strings.join(""));
    expect(queries[0]).toContain("FROM threads");
    expect(queries[1]).toContain("FROM bots");
    expect(queries[2]).toContain("FROM run_control_requests");
  });

  it("creates the timeout continuation and records completion together", async () => {
    const f = fixture();

    await expect(f.complete()).resolves.toBe("continuation-1");

    expect(f.client.run.create).toHaveBeenCalledOnce();
    expect(f.request()).toMatchObject({
      cleanupCompletedAt: expect.any(Date),
      result: {
        runId: "run-1",
        status: "failed",
        continuationRunId: "continuation-1",
      },
    });
  });

  it("returns the same continuation without creating another when completion is retried", async () => {
    const f = fixture();

    await expect(f.complete()).resolves.toBe("continuation-1");
    await expect(f.complete()).resolves.toBe("continuation-1");

    expect(f.client.run.create).toHaveBeenCalledOnce();
    expect(f.client.task.create).toHaveBeenCalledOnce();
  });

  it("completes cleanup without starting work for an archived bot", async () => {
    const f = fixture({ archivedAt: new Date("2026-11-01T00:00:30.000Z") });

    await expect(f.complete()).resolves.toBeNull();

    expect(f.client.run.create).not.toHaveBeenCalled();
    expect(f.request()).toMatchObject({
      cleanupCompletedAt: expect.any(Date),
      result: { runId: "run-1", status: "failed", continuationRunId: null },
    });
  });

  it("does not create a continuation for an ordinary cancellation", async () => {
    const f = fixture({ action: "cancel" });

    await expect(f.complete()).resolves.toBeNull();

    expect(f.client.run.create).not.toHaveBeenCalled();
    expect(f.request()).toMatchObject({ cleanupCompletedAt: expect.any(Date) });
  });

  it("runs required audit writes before committing cleanup completion", async () => {
    const f = fixture({ action: "cancel" });
    const beforeComplete = vi.fn(async (tx: Prisma.TransactionClient) => {
      expect(tx).toBe(f.client);
      expect(f.request().cleanupCompletedAt).toBeNull();
    });

    await f.complete(beforeComplete);

    expect(beforeComplete).toHaveBeenCalledOnce();
    expect(f.request().cleanupCompletedAt).toEqual(expect.any(Date));
  });

  it("leaves cleanup pending when a required audit write fails", async () => {
    const f = fixture({ action: "cancel" });
    const failure = new Error("audit unavailable");

    await expect(
      f.complete(async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(f.request().cleanupCompletedAt).toBeNull();
  });

  it("refuses a control request from another space", async () => {
    const f = fixture();

    await expect(
      completeRunCancellationCleanup(f.client as unknown as Prisma.TransactionClient, {
        controlRequestId: "control-1",
        spaceId: "space-2",
      }),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(f.client.run.create).not.toHaveBeenCalled();
    expect(f.client.runControlRequest.updateMany).not.toHaveBeenCalled();
  });
});

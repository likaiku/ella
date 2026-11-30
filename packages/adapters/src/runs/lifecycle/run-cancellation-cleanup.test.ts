import { deferred, flush } from "@ella/core/test-async";
import type { Prisma, PrismaClient } from "@ella/db";
import { completeRunCancellationCleanup, recordAuditEventInTransaction } from "@ella/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TOOL_EXECUTION_AUDIT_CONTRACT_VERSION } from "../tools/run-tool-audit.js";
import {
  finishRunCancellation,
  finishRunTimeoutCleanup,
  recoverRunCancellationCleanups,
  StoredRunCancellationCleanupSchema,
} from "./run-cancellation-cleanup.js";

vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ella/db")>()),
  completeRunCancellationCleanup: vi.fn(
    async (
      tx: Prisma.TransactionClient,
      input: {
        controlRequestId: string;
        beforeComplete?: (tx: Prisma.TransactionClient) => Promise<void>;
      },
    ) => {
      await input.beforeComplete?.(tx);
      const controls = tx.runControlRequest as unknown as {
        updateMany?: (input: { data: { cleanupCompletedAt: Date } }) => Promise<unknown>;
      };
      await controls?.updateMany?.({ data: { cleanupCompletedAt: new Date() } });
      return null;
    },
  ),
  recordAuditEventInTransaction: vi.fn(async () => undefined),
}));

function database(overrides: Record<string, unknown> = {}) {
  const prisma = {
    computerExecutionLease: { updateMany: vi.fn(async () => ({ count: 0 })) },
    externalEffect: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    ...overrides,
  } as unknown as PrismaClient;
  return Object.assign(prisma, {
    $transaction: vi.fn(async (work: (tx: PrismaClient) => Promise<unknown>) => work(prisma)),
  });
}

beforeEach(() => {
  vi.mocked(completeRunCancellationCleanup).mockClear();
  vi.mocked(recordAuditEventInTransaction).mockReset().mockResolvedValue(undefined);
});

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
        prisma: database({ computerExecutionLease: { updateMany: expireLeases } }),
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
        prisma: database({ computerExecutionLease: { updateMany: expireLeases } }),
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
        prisma: database({
          computerExecutionLease: { updateMany: vi.fn(async () => ({ count: 0 })) },
          run: { findFirst, findMany },
        }),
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

  it("settles an executing effect as uncertain with its cancellation and cleanup audits", async () => {
    const expireLeases = vi.fn(async () => ({ count: 1 }));
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const settleEffect = vi.fn(async () => ({ count: 1 }));
    const prisma = database({
      computerExecutionLease: { updateMany: expireLeases },
      externalEffect: {
        findMany: vi.fn(async () => [
          {
            id: "effect-1",
            runId: "run-1",
            kind: "shell",
            idempotencyKey: "effect-key-1",
            status: "executing",
            approvalDestination: "example.test",
            approvalManifestVersion: 2,
            approvalRequestHash: "request-hash",
            request: { command: "private request content" },
            result: { output: "private result content" },
            run: { botId: "bot-1", threadId: "thread-1" },
          },
        ]),
        updateMany: settleEffect,
      },
      runControlRequest: {
        findFirst: vi.fn(async () => ({
          id: "control-1",
          runId: "run-1",
          action: "cancel",
          cleanupCompletedAt: null,
          run: { botId: "bot-1", threadId: "thread-1", spaceId: "space-1" },
        })),
        updateMany,
      },
      $queryRaw: vi.fn(async () => [{ id: "bot-1", archivedAt: null }]),
    });

    await finishRunCancellation(
      { prisma, sandbox: {} as never },
      { spaceId: "space-1", userId: "user-1" },
      {
        runIds: ["run-1"],
        computers: [],
        leases: [],
        eventSeqByThread: new Map(),
        stoppedHelpers: [],
      },
      "control-1",
    );

    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(settleEffect).toHaveBeenCalledWith({
      where: { id: "effect-1", status: "executing" },
      data: {
        status: "uncertain",
        result: {
          error: expect.stringContaining("outcome is unknown"),
          uncertain: true,
        },
      },
    });
    expect(recordAuditEventInTransaction).toHaveBeenCalledTimes(2);
    const rows = vi.mocked(recordAuditEventInTransaction).mock.calls.map(([, row]) => row);
    expect(rows.map((row) => row.action)).toEqual(["tool.cancelled", "tool.cleaned"]);
    for (const [index, row] of rows.entries()) {
      expect(row).toEqual({
        action: index === 0 ? "tool.cancelled" : "tool.cleaned",
        actor: { type: "system", label: "run cancellation" },
        spaceId: "space-1",
        target: { type: "tool", id: "shell", label: "Shell" },
        outcome: "failure",
        runId: "run-1",
        threadId: "thread-1",
        metadata: {
          contractVersion: TOOL_EXECUTION_AUDIT_CONTRACT_VERSION,
          stage: index === 0 ? "cancelled" : "cleaned",
          botId: "bot-1",
          effectId: "effect-1",
          effectKey: "effect-key-1",
          cleanupState: "cleaned",
          manifestVersion: 2,
          approvalManifestVersion: 2,
          requestHash: "request-hash",
          approvalRequestHash: "request-hash",
          destination: "example.test",
          approvalDestination: "example.test",
          approvalBotId: "bot-1",
          approvalToolName: "shell",
          summary: "Tool execution was stopped during run cancellation.",
        },
      });
      expect(String(row.metadata?.summary).length).toBeLessThanOrEqual(100);
    }
    expect(expireLeases.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(recordAuditEventInTransaction).mock.invocationCallOrder[0]!,
    );
    expect(vi.mocked(recordAuditEventInTransaction).mock.invocationCallOrder[1]).toBeLessThan(
      updateMany.mock.invocationCallOrder[0]!,
    );
  });

  it("records only a cancelled stage for an effect that never started", async () => {
    const settleEffect = vi.fn(async () => ({ count: 1 }));
    const prisma = database({
      externalEffect: {
        findMany: vi.fn(async () => [
          {
            id: "effect-1",
            runId: "run-1",
            kind: "send_message",
            idempotencyKey: "effect-key-1",
            status: "approved",
            approvalDestination: null,
            approvalManifestVersion: null,
            approvalRequestHash: null,
            run: { botId: "bot-1", threadId: "thread-1" },
          },
        ]),
        updateMany: settleEffect,
      },
    });

    await finishRunCancellation(
      { prisma, sandbox: {} as never },
      { spaceId: "space-1", userId: "user-1" },
      {
        runIds: ["run-1"],
        computers: [],
        leases: [],
        eventSeqByThread: new Map(),
        stoppedHelpers: [],
      },
    );

    expect(settleEffect).toHaveBeenCalledWith({
      where: { id: "effect-1", status: "approved" },
      data: {
        status: "cancelled",
        result: { error: "Tool execution was cancelled during run cancellation.", cancelled: true },
      },
    });
    expect(recordAuditEventInTransaction).toHaveBeenCalledOnce();
    expect(vi.mocked(recordAuditEventInTransaction).mock.calls[0]?.[1]).toMatchObject({
      action: "tool.cancelled",
      metadata: {
        contractVersion: TOOL_EXECUTION_AUDIT_CONTRACT_VERSION,
        stage: "cancelled",
        cleanupState: "cancelled",
        summary: "Tool execution was cancelled during run cancellation.",
      },
    });
    expect(vi.mocked(recordAuditEventInTransaction).mock.calls[0]?.[1].metadata).not.toHaveProperty(
      "manifestVersion",
    );
  });

  it("does not write a second terminal lifecycle when completion won the effect race", async () => {
    const settleEffect = vi.fn(async () => ({ count: 0 }));
    const prisma = database({
      externalEffect: {
        findMany: vi.fn(async () => [
          {
            id: "effect-1",
            runId: "run-1",
            kind: "shell",
            idempotencyKey: "effect-key-1",
            status: "executing",
            approvalDestination: null,
            approvalManifestVersion: null,
            approvalRequestHash: null,
            run: { botId: "bot-1", threadId: "thread-1" },
          },
        ]),
        updateMany: settleEffect,
      },
    });

    await finishRunCancellation(
      { prisma, sandbox: {} as never },
      { spaceId: "space-1", userId: "user-1" },
      {
        runIds: ["run-1"],
        computers: [],
        leases: [],
        eventSeqByThread: new Map(),
        stoppedHelpers: [],
      },
    );

    expect(settleEffect).toHaveBeenCalledOnce();
    expect(recordAuditEventInTransaction).not.toHaveBeenCalled();
  });

  it("does not complete cleanup or wake runs when cancellation audits cannot be recorded", async () => {
    const failure = new Error("audit unavailable");
    vi.mocked(recordAuditEventInTransaction).mockRejectedValueOnce(failure);
    const enqueue = vi.fn(async () => undefined);
    const expireLeases = vi.fn(async () => ({ count: 1 }));
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = database({
      computerExecutionLease: { updateMany: expireLeases },
      externalEffect: {
        findMany: vi.fn(async () => [
          {
            id: "effect-1",
            runId: "run-1",
            kind: "shell",
            idempotencyKey: "effect-key-1",
            status: "intended",
            approvalDestination: null,
            approvalManifestVersion: null,
            approvalRequestHash: null,
            run: { botId: "bot-1", threadId: "thread-1" },
          },
        ]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      runControlRequest: {
        findFirst: vi.fn(async () => ({
          id: "control-1",
          runId: "run-1",
          action: "cancel",
          cleanupCompletedAt: null,
          run: { botId: "bot-1", threadId: "thread-1", spaceId: "space-1" },
        })),
        updateMany,
      },
      $queryRaw: vi.fn(async () => [{ id: "bot-1", archivedAt: null }]),
      run: { findMany: vi.fn(async () => []) },
    });

    await expect(
      finishRunCancellation(
        { prisma, sandbox: {} as never, jobs: { enqueue } },
        { spaceId: "space-1", userId: "user-1" },
        {
          runIds: ["run-1"],
          computers: [],
          leases: [],
          eventSeqByThread: new Map(),
          stoppedHelpers: [],
        },
        "control-1",
      ),
    ).rejects.toBe(failure);

    expect(expireLeases).toHaveBeenCalledOnce();
    expect(updateMany).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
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

function storedCleanup(id = "control-1") {
  return StoredRunCancellationCleanupSchema.parse({
    spaceId: "space-1",
    userId: "user-1",
    runIds: [`run-${id}`],
    computers: [],
    leases: [],
    eventSeqByThread: [{ threadId: "thread-1", eventSeq: 7 }],
    stoppedHelpers: [],
  });
}

describe("run cancellation cleanup recovery", () => {
  it("retries committed cleanup after a lost callback and wakes its timeout continuation", async () => {
    const timeout = storedCleanup("timeout");
    const cancel = storedCleanup("cancel");
    const findMany = vi.fn(async () => [
      { id: "control-timeout", spaceId: "space-1", actorId: "user-1", cleanup: timeout },
      { id: "control-cancel", spaceId: "space-1", actorId: "user-1", cleanup: cancel },
    ]);
    const prisma = database({
      runControlRequest: { findMany },
      run: { findMany: vi.fn(async () => []) },
    });
    const enqueue = vi.fn(async () => undefined);
    vi.mocked(completeRunCancellationCleanup)
      .mockResolvedValueOnce("continuation-1")
      .mockResolvedValueOnce(null);

    await expect(
      recoverRunCancellationCleanups(
        { prisma, sandbox: {} as never, jobs: { enqueue } },
        { batchSize: 2 },
      ),
    ).resolves.toBe(2);

    expect(findMany).toHaveBeenCalledWith({
      where: {
        action: { in: ["cancel", "timeout"] },
        cleanup: { not: expect.anything() },
        cleanupCompletedAt: null,
      },
      select: { id: true, spaceId: true, actorId: true, cleanup: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 2,
    });
    expect(completeRunCancellationCleanup).toHaveBeenCalledTimes(2);
    expect(completeRunCancellationCleanup).toHaveBeenNthCalledWith(
      1,
      prisma,
      expect.objectContaining({ controlRequestId: "control-timeout", spaceId: "space-1" }),
    );
    expect(enqueue).toHaveBeenCalledExactlyOnceWith({
      name: "run.continue",
      payload: { runId: "continuation-1" },
      replaceKey: "run:continuation-1",
    });
  });

  it("leaves failed teardown pending without blocking the next durable cleanup", async () => {
    const orphan = storedCleanup("orphan");
    orphan.runIds = ["run-orphan"];
    orphan.computers = [
      { id: "computer-1", homeKey: "home-1", kind: "fixture", providerRef: "provider-1" },
    ];
    orphan.leases = [{ computerId: "computer-1", botId: "bot-1", runId: "run-orphan", fence: 1 }];
    const failure = new Error("provider still stopping");
    const prisma = database({
      runControlRequest: {
        findMany: vi.fn(async () => [
          { id: "control-orphan", spaceId: "space-1", actorId: "user-1", cleanup: orphan },
          {
            id: "control-next",
            spaceId: "space-1",
            actorId: "user-1",
            cleanup: storedCleanup("next"),
          },
        ]),
      },
      run: { findMany: vi.fn(async () => []) },
    });
    const cancelRunWork = vi.fn(async () => {
      throw failure;
    });

    await expect(
      recoverRunCancellationCleanups({
        prisma,
        sandbox: { cancelRunWork } as never,
        jobs: { enqueue: vi.fn(async () => undefined) },
      }),
    ).resolves.toBe(1);

    expect(cancelRunWork).toHaveBeenCalledOnce();
    expect(completeRunCancellationCleanup).toHaveBeenCalledExactlyOnceWith(
      prisma,
      expect.objectContaining({ controlRequestId: "control-next" }),
    );
  });

  it("skips a malformed snapshot without teardown and continues recovering valid rows", async () => {
    const prisma = database({
      runControlRequest: {
        findMany: vi.fn(async () => [
          {
            id: "control-bad",
            spaceId: "space-1",
            actorId: "user-1",
            cleanup: { ...storedCleanup("bad"), runIds: "not-an-array" },
          },
          {
            id: "control-good",
            spaceId: "space-1",
            actorId: "user-1",
            cleanup: storedCleanup("good"),
          },
        ]),
      },
      run: { findMany: vi.fn(async () => []) },
    });
    const cancelRunWork = vi.fn();

    await expect(
      recoverRunCancellationCleanups({
        prisma,
        sandbox: { cancelRunWork } as never,
        jobs: { enqueue: vi.fn(async () => undefined) },
      }),
    ).resolves.toBe(1);

    expect(cancelRunWork).not.toHaveBeenCalled();
    expect(completeRunCancellationCleanup).toHaveBeenCalledExactlyOnceWith(
      prisma,
      expect.objectContaining({ controlRequestId: "control-good" }),
    );
  });

  it("settles a stored timeout from its durable snapshot", async () => {
    const prisma = database({
      runControlRequest: {
        findUniqueOrThrow: vi.fn(async () => ({
          spaceId: "space-1",
          actorId: "user-1",
          action: "timeout",
          cleanup: storedCleanup(),
        })),
      },
      run: { findMany: vi.fn(async () => []) },
    });
    vi.mocked(completeRunCancellationCleanup).mockResolvedValueOnce("continuation-1");

    await expect(
      finishRunTimeoutCleanup({ prisma, sandbox: {} as never }, "control-1"),
    ).resolves.toBe("continuation-1");
    expect(completeRunCancellationCleanup).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ controlRequestId: "control-1", spaceId: "space-1" }),
    );
  });

  it("refuses to treat an ordinary cancellation as a timeout", async () => {
    const prisma = database({
      runControlRequest: {
        findUniqueOrThrow: vi.fn(async () => ({
          spaceId: "space-1",
          actorId: "user-1",
          action: "cancel",
          cleanup: storedCleanup(),
        })),
      },
    });

    await expect(
      finishRunTimeoutCleanup({ prisma, sandbox: {} as never }, "control-1"),
    ).rejects.toThrow();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(completeRunCancellationCleanup).not.toHaveBeenCalled();
  });
});

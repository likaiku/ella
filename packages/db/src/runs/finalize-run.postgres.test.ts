import { randomUUID } from "node:crypto";
import { deferred } from "@ella/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { finalizeRun } from "../threads/events.js";
import { createThreadMessage } from "../threads/messages.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

// Longer than Prisma's default five-second interactive transaction.
const THREAD_LOCK_HOLD_MS = 6_000;

describePostgres("finalizing a run (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let provisioned = false;
  let userId: string;
  let spaceId: string;
  let botId: string;
  let threadId: string;
  const address = `+1555${Math.floor(Math.random() * 9_000_000 + 1_000_000)}`;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      try {
        await db.prisma.$disconnect();
      } finally {
        await db.pool.end();
      }
    };
    const provisionedIdentity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "sendblue", address }),
    );
    userId = provisionedIdentity.userId!;
    spaceId = provisionedIdentity.spaceId;
    botId = provisionedIdentity.botId;
    threadId = provisionedIdentity.threadId;
    provisioned = true;
  });

  afterAll(async () => {
    try {
      if (prisma && provisioned) {
        await system.messagingIdentity.deleteMany({ where: { provider: "sendblue", address } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await close?.();
    }
  });

  it("persists a versioned timeout failure with redacted user-facing metadata", async () => {
    const task = await system.task.create({
      data: { spaceId, botId, threadId, userId, prompt: "sample timeout", status: "running" },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        botId,
        threadId,
        taskId: task.id,
        userId,
        status: "running",
        trigger: "user",
        leaseOwner: "worker-1",
        leaseFence: 1,
      },
    });
    const attempt = await system.attempt.create({
      data: { runId: run.id, fence: 1, status: "running" },
    });
    const steering = await createThreadMessage(system, {
      threadId,
      role: "user",
      blocks: [{ kind: "text", text: `continue after timeout ${randomUUID()}` }],
    });
    await system.steeringMessage.create({
      data: { messageId: steering.id, botId, userId, runId: run.id },
    });
    const computer = await system.computer.create({
      data: {
        spaceId,
        userId,
        scopeKey: `timeout-${randomUUID()}`,
        homeKey: `timeout-home-${randomUUID()}`,
        kind: "fake",
        providerRef: `sandbox-${randomUUID()}`,
      },
    });
    await system.computerExecutionLease.create({
      data: {
        computerId: computer.id,
        botId,
        runId: run.id,
        fence: 1,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const finalized = await runAsTenant({ spaceId, userId }, () =>
      finalizeRun(prisma, {
        spaceId,
        threadId,
        botId,
        runId: run.id,
        taskId: task.id,
        attemptId: attempt.id,
        leaseOwner: "worker-1",
        leaseFence: 1,
        outcome: "failed",
        error: "raw timeout diagnostics",
        failure: {
          code: "run_deadline_exceeded",
          kind: "timeout",
          retryable: true,
          userSummary: "This run took too long. Try again.",
        },
      }),
    );
    expect(finalized).toEqual({
      continuationRunId: null,
      cleanupControlRequestId: expect.any(String),
    });
    if (finalized === false || !finalized.cleanupControlRequestId)
      throw new Error("Timeout cleanup was not recorded");
    const controlRequest = await system.runControlRequest.findUniqueOrThrow({
      where: { id: finalized.cleanupControlRequestId },
    });
    expect(controlRequest).toMatchObject({
      runId: run.id,
      action: "timeout",
      cleanupCompletedAt: null,
      result: { runId: run.id, status: "failed" },
    });
    expect(controlRequest.cleanup).toMatchObject({
      runIds: [run.id],
      leases: [{ computerId: computer.id, botId, runId: run.id, fence: 1 }],
    });
    expect(
      await system.run.findMany({ where: { threadId, status: "queued" }, select: { id: true } }),
    ).toEqual([]);
    const [cleanupIndex] = await system.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes
      WHERE indexname = 'run_control_requests_pending_cleanup_idx'
    `;
    expect(cleanupIndex?.indexdef).toContain("'timeout'::text");
    expect(cleanupIndex?.indexdef).toContain("'cancel'::text");
    const event = await system.event.findFirstOrThrow({
      where: { runId: run.id, type: "run.failed" },
    });
    expect(event).toMatchObject({
      payloadVersion: 1,
      actorType: "system",
      actorId: run.id,
      traceId: run.id,
      payload: {
        code: "run_deadline_exceeded",
        kind: "timeout",
        retryable: true,
        userSummary: "This run took too long. Try again.",
      },
    });
    expect(event.payload).not.toHaveProperty("error");
  });

  it(
    "completes a run that waited behind a long thread read, steering included",
    async () => {
      const task = await system.task.create({
        data: { spaceId, botId, threadId, userId, prompt: "update the routine", status: "running" },
      });
      const run = await system.run.create({
        data: {
          spaceId,
          botId,
          threadId,
          taskId: task.id,
          userId,
          status: "running",
          trigger: "user",
          startedAt: new Date(),
          leaseOwner: "worker-1",
          leaseFence: 1,
        },
      });
      const attempt = await system.attempt.create({
        data: { runId: run.id, fence: 1, status: "running" },
      });
      const steering = await createThreadMessage(system, {
        threadId,
        role: "user",
        blocks: [{ kind: "text", text: `also this ${randomUUID()}` }],
      });
      await system.steeringMessage.create({
        data: { messageId: steering.id, botId, userId, runId: run.id },
      });

      // A thread snapshot reads under a share lock; finalizing waits for it.
      const lockTaken = deferred();
      const reader = system.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR SHARE`;
          lockTaken.resolve();
          await new Promise((resolve) => setTimeout(resolve, THREAD_LOCK_HOLD_MS));
        },
        { timeout: THREAD_LOCK_HOLD_MS * 3 },
      );
      await lockTaken.promise;

      const finalized = runAsTenant({ spaceId, userId }, () =>
        finalizeRun(prisma, {
          spaceId,
          threadId,
          botId,
          runId: run.id,
          taskId: task.id,
          attemptId: attempt.id,
          leaseOwner: "worker-1",
          leaseFence: 1,
          outcome: "completed",
          blocks: [{ kind: "text", text: "Updated." }],
        }),
      );

      await expect(finalized).resolves.toEqual({ continuationRunId: expect.any(String) });
      await reader;
      expect(await system.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
        status: "completed",
        error: null,
      });
    },
    THREAD_LOCK_HOLD_MS * 4,
  );
});

import { randomUUID } from "node:crypto";
import type { BackgroundJob, JobPublisher } from "@ella/adapter-kit";
import { RUN_DEADLINE_FAILURE } from "@ella/core";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@ella/db";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { FakeSandboxProvider } from "../../providers/computer/fake/fake-sandbox.js";
import { recoverRunCancellationCleanups } from "../lifecycle/run-cancellation-cleanup.js";
import { reconcileRunDeadlines } from "../lifecycle/run-deadlines.js";
import { createJobReconciler, createPostgresReconciliationLeadership } from "./job-reconciler.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("job reconciliation leadership (PostgreSQL contract)", () => {
  it("elects one session and hands leadership to a follower after release", async () => {
    const pool = new Pool({ connectionString: databaseUrl!, max: 2 });
    const lockId = -Math.min(process.pid, 2_000_000_000);
    const first = createPostgresReconciliationLeadership(pool, { lockId });
    const second = createPostgresReconciliationLeadership(pool, { lockId });

    try {
      await expect(first.tryAcquire()).resolves.toBe(true);
      await expect(second.tryAcquire()).resolves.toBe(false);

      await first.release();
      await expect(second.tryAcquire()).resolves.toBe(true);
    } finally {
      await first.release();
      await second.release();
      await pool.end();
    }
  });
});

describePostgres("product run deadlines (PostgreSQL contract)", () => {
  it("expires queued, confirmed paused and abandoned runs without resetting creation or touching terminal rows", async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const address = `deadline-${randomUUID()}@example.test`;
    let identity:
      | (Awaited<ReturnType<typeof provisionMessagingIdentity>> & { userId: string })
      | undefined;
    try {
      const provisioned = await runAsSystem("deadline fixture", () =>
        provisionMessagingIdentity(db.prisma, { provider: "email", address }),
      );
      identity = { ...provisioned, userId: provisioned.userId! };
      const { spaceId, userId, botId, threadId } = identity;
      const createdAt = new Date(Date.now() - 120_000);
      const makeRun = async (name: string, status: string, extra: Record<string, unknown> = {}) => {
        const task = await system.task.create({
          data: {
            spaceId,
            botId,
            threadId,
            userId,
            prompt: name,
            status: status === "completed" ? "completed" : status,
          },
        });
        return system.run.create({
          data: {
            spaceId,
            botId,
            threadId,
            userId,
            taskId: task.id,
            trigger: "user",
            status,
            createdAt,
            ...extra,
          },
        });
      };
      const queued = await makeRun("queued", "queued");
      const paused = await makeRun("paused", "waiting_input", { pausedAt: createdAt });
      const abandoned = await makeRun("abandoned", "running", {
        leaseOwner: "gone-worker",
        leaseFence: 2,
        leaseExpiresAt: new Date(Date.now() - 1_000),
      });
      const live = await makeRun("live", "running", {
        leaseOwner: "live-worker",
        leaseFence: 1,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      });
      const terminal = await makeRun("completed", "completed", { completedAt: createdAt });
      const jobs: JobPublisher = {
        enqueue: async () => undefined,
        enqueueIn: async () => undefined,
        enqueueManyIn: async () => undefined,
        cancelIn: async () => undefined,
        cancel: async () => undefined,
        close: async () => undefined,
      };
      await runAsSystem("expire product deadlines", () =>
        createJobReconciler(
          {
            prisma: db.prisma,
            jobs,
            sandbox: new FakeSandboxProvider(),
            runLifetimeTimeoutMs: 60_000,
          },
          { batchSize: 100 },
        ).reconcileOnce(),
      );
      for (const run of [queued, paused, abandoned]) {
        const stored = await system.run.findUniqueOrThrow({ where: { id: run.id } });
        expect(stored).toMatchObject({
          status: "failed",
          error: RUN_DEADLINE_FAILURE.userSummary,
          createdAt,
          leaseOwner: null,
          leaseExpiresAt: null,
        });
        const event = await system.event.findFirstOrThrow({
          where: { runId: run.id, type: "run.failed" },
        });
        expect(event.payload).toEqual(RUN_DEADLINE_FAILURE);
        expect(event.payload).not.toHaveProperty("error");
      }
      expect(await system.run.findUniqueOrThrow({ where: { id: live.id } })).toMatchObject({
        status: "running",
        leaseOwner: "live-worker",
        createdAt,
      });
      expect(await system.run.findUniqueOrThrow({ where: { id: terminal.id } })).toMatchObject({
        status: "completed",
        createdAt,
        completedAt: createdAt,
      });
    } finally {
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});

describePostgres("bounded routine reconciliation (PostgreSQL contract)", () => {
  it("creates a pending steering continuation only after timeout teardown succeeds", async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const address = `continuation-${randomUUID()}@example.test`;
    let identity:
      | (Awaited<ReturnType<typeof provisionMessagingIdentity>> & { userId: string })
      | undefined;
    try {
      const provisioned = await runAsSystem("continuation fixture", () =>
        provisionMessagingIdentity(db.prisma, { provider: "email", address }),
      );
      identity = { ...provisioned, userId: provisioned.userId! };
      const { spaceId, userId, botId, threadId } = identity;
      const task = await system.task.create({
        data: { spaceId, botId, threadId, userId, prompt: "fixture", status: "queued" },
      });
      const run = await system.run.create({
        data: {
          spaceId,
          botId,
          threadId,
          userId,
          taskId: task.id,
          trigger: "user",
          status: "queued",
          createdAt: new Date(Date.now() - 120_000),
        },
      });
      const message = await system.message.create({
        data: {
          threadId,
          seq: 1,
          role: "user",
          authorUserId: userId,
          blocks: [{ kind: "text", text: "Keep going." }],
        },
      });
      await system.steeringMessage.create({
        data: { messageId: message.id, botId, userId },
      });
      const computer = await system.computer.create({
        data: {
          spaceId,
          userId,
          scopeKey: `continuation-${randomUUID()}`,
          homeKey: `continuation-home-${randomUUID()}`,
          kind: "fake",
          providerRef: `sandbox-${randomUUID()}`,
        },
      });
      const lease = await system.computerExecutionLease.create({
        data: {
          computerId: computer.id,
          botId,
          runId: run.id,
          fence: 1,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      class ToggleSandboxProvider extends FakeSandboxProvider {
        fail = true;
        async cancelRunWork() {
          if (this.fail) throw new Error("provider unavailable");
        }
      }
      const sandbox = new ToggleSandboxProvider();
      const enqueued: string[] = [];
      const jobs: JobPublisher = {
        enqueue: async (job) => {
          if (job.name === "run.continue" && "runId" in job.payload)
            enqueued.push(job.payload.runId);
        },
        enqueueIn: async () => undefined,
        enqueueManyIn: async () => undefined,
        cancelIn: async () => undefined,
        cancel: async () => undefined,
        close: async () => undefined,
      };
      const events = { notify: async () => undefined, publishSpaceChange: async () => undefined };
      const now = new Date();
      await runAsSystem("reconcile timeout continuation", () =>
        reconcileRunDeadlines({
          prisma: db.prisma,
          jobs,
          sandbox,
          events,
          now,
          lifetimeMs: 60_000,
          batchSize: 100,
          maxPagesPerPass: 1,
        }),
      );

      expect(await system.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
        status: "failed",
      });
      const pending = await system.runControlRequest.findFirstOrThrow({
        where: { runId: run.id, action: "timeout" },
      });
      expect(pending.cleanupCompletedAt).toBeNull();
      expect(await system.run.count({ where: { threadId, id: { not: run.id } } })).toBe(0);
      expect(enqueued).toEqual([]);
      expect(
        await system.computerExecutionLease.findUniqueOrThrow({
          where: { computerId_botId: { computerId: computer.id, botId } },
        }),
      ).toMatchObject({ runId: run.id, fence: 1, expiresAt: lease.expiresAt });

      sandbox.fail = false;
      await expect(
        runAsSystem("recover timeout cleanup", () =>
          recoverRunCancellationCleanups({ prisma: db.prisma, jobs, sandbox, events }),
        ),
      ).resolves.toBe(1);
      const completed = await system.runControlRequest.findUniqueOrThrow({
        where: { id: pending.id },
      });
      const continuationRunId = (completed.result as { continuationRunId: string })
        .continuationRunId;
      expect(continuationRunId).toEqual(expect.any(String));
      expect(completed.cleanupCompletedAt).toEqual(expect.any(Date));
      expect(
        await system.run.findUniqueOrThrow({ where: { id: continuationRunId } }),
      ).toMatchObject({
        threadId,
        taskId: expect.not.stringMatching(`^${task.id}$`),
        status: "queued",
        trigger: "follow_up",
      });
      expect(await system.run.count({ where: { threadId, status: "queued" } })).toBe(1);
      expect(
        await system.steeringMessage.findUniqueOrThrow({
          where: { messageId_botId: { messageId: message.id, botId } },
        }),
      ).toMatchObject({
        runId: continuationRunId,
        claimedAt: null,
      });
      expect(enqueued).toEqual([continuationRunId]);
      expect(
        await system.computerExecutionLease.findUniqueOrThrow({
          where: { computerId_botId: { computerId: computer.id, botId } },
        }),
      ).toMatchObject({ runId: run.id, fence: 1, expiresAt: new Date(0) });

      await expect(
        runAsSystem("repeat timeout cleanup recovery", () =>
          recoverRunCancellationCleanups({ prisma: db.prisma, jobs, sandbox, events }),
        ),
      ).resolves.toBe(0);
      expect(await system.run.count({ where: { threadId, status: "queued" } })).toBe(1);
      expect(enqueued).toEqual([continuationRunId]);
    } finally {
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("reads stable routine pages from the current schema in one pass", async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const address = `reconciler-${randomUUID()}@example.test`;
    let identity:
      | (Awaited<ReturnType<typeof provisionMessagingIdentity>> & { userId: string })
      | undefined;
    try {
      const provisioned = await runAsSystem("reconciliation fixture", () =>
        provisionMessagingIdentity(db.prisma, { provider: "email", address }),
      );
      identity = { ...provisioned, userId: provisioned.userId! };
      const nextRunAt = new Date(Date.now() - 1_000);
      const prefix = `routine-${randomUUID()}-`;
      await system.routine.createMany({
        data: Array.from({ length: 250 }, (_, i) => ({
          spaceId: identity!.spaceId,
          userId: identity!.userId,
          botId: identity!.botId,
          threadId: identity!.threadId,
          id: `${prefix}${String(i).padStart(4, "0")}`,
          name: "Recovery fixture",
          prompt: "fixture",
          crons: ["* * * * *"],
          active: true,
          nextRunAt,
        })),
      });
      const published: BackgroundJob[] = [];
      const jobs: JobPublisher = {
        enqueue: async (job) => {
          published.push(job);
        },
        enqueueIn: async () => undefined,
        enqueueManyIn: async () => undefined,
        cancelIn: async () => undefined,
        cancel: async () => undefined,
        close: async () => undefined,
      };
      const run = (maxPagesPerPass: number) =>
        runAsSystem("reconcile jobs", () =>
          createJobReconciler(
            { prisma: db.prisma, jobs, sandbox: new FakeSandboxProvider() },
            { maxPagesPerPass },
          ).reconcileOnce(),
        );
      // Other due routines in a shared database can join a page, so only one page's
      // size is asserted globally and the drained set is checked for this fixture.
      await run(1);
      expect(published.filter((job) => job.name === "routine.wakeup")).toHaveLength(100);
      published.length = 0;
      await run(10);
      const routines = published.filter((job) => job.replaceKey?.startsWith(`routine:${prefix}`));
      expect(routines).toHaveLength(250);
      expect(new Set(routines.map((job) => job.replaceKey)).size).toBe(250);
      expect(routines.every((job) => job.availableAt?.getTime() === nextRunAt.getTime())).toBe(
        true,
      );
    } finally {
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});

import type { AdapterContext, ComputerRef } from "@ella/adapter-kit";
import type { RunCancellationCleanup } from "@ella/adapters";
import {
  acquireComputerExecutionLease,
  acquireDedicatedScreenLeaseFence,
  FakeSandboxProvider,
  finishRunCancellation,
  recoverRunCancellationCleanups,
} from "@ella/adapters";
import type { Actor } from "@ella/contracts";
import { BACKGROUND_HELPER_TRIGGER } from "@ella/core";
import { deferred } from "@ella/core/test-async";
import type { Prisma, PrismaClient } from "@ella/db";
import {
  clearCrashedPauseRequests,
  completeRunPause,
  createDb,
  expireRunDeadline,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cancelSpaceRun,
  pauseSpaceRun,
  RunControlConflictError,
  resumeSpaceRun,
  retrySpaceRun,
} from "./run-controls.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

function pauseAcquisitionAfterCleanupCheck(prisma: PrismaClient) {
  const checked = deferred<void>();
  const release = deferred<void>();
  let backendPid = 0;
  const gated = new Proxy(prisma, {
    get(target, property) {
      if (property !== "$transaction") return Reflect.get(target, property, target);
      return (...args: unknown[]) => {
        const callback = args[0] as (tx: Prisma.TransactionClient) => Promise<unknown>;
        return target.$transaction(async (tx) => {
          const gatedTx = new Proxy(tx, {
            get(client, key) {
              if (key !== "computerExecutionLease") return Reflect.get(client, key, client);
              return new Proxy(client.computerExecutionLease, {
                get(delegate, method) {
                  if (method !== "updateManyAndReturn")
                    return Reflect.get(delegate, method, delegate);
                  return async () => {
                    const rows = await client.$queryRaw<Array<{ pid: number }>>`
                      SELECT pg_backend_pid() AS pid
                    `;
                    backendPid = rows[0]!.pid;
                    checked.resolve();
                    await release.promise;
                    throw new Error("acquisition rolled back for interleaving test");
                  };
                },
              });
            },
          });
          return callback(gatedTx);
        });
      };
    },
  });
  return {
    prisma: gated,
    checked: checked.promise,
    release: () => release.resolve(),
    backendPid: () => backendPid,
  };
}

describe.skipIf(!enabled)("single-run controls (PostgreSQL)", () => {
  it("cancels once and returns the committed result for repeated requests", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-control-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const fixture = await runAsTenant(actor, async () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        const task = await prisma.task.create({
          data: { ...scope, prompt: "Cancel this run", status: "running" },
        });
        const run = await prisma.run.create({
          data: { ...scope, taskId: task.id, status: "running", trigger: "user" },
        });
        const attempt = await prisma.attempt.create({
          data: { runId: run.id, fence: 1, status: "running" },
        });
        return { run, attempt };
      });
      const request = { runId: fixture.run.id, idempotencyKey: crypto.randomUUID() };
      const onCommitted = vi.fn(
        async (_cleanup: RunCancellationCleanup, _requestId: string) => undefined,
      );
      const [first, second] = await Promise.all([
        runAsTenant(actor, () => cancelSpaceRun(prisma, actor, request, onCommitted)),
        runAsTenant(actor, () => cancelSpaceRun(prisma, actor, request, onCommitted)),
      ]);
      expect(onCommitted).toHaveBeenCalledTimes(1);
      expect(first).toEqual({ runId: fixture.run.id, status: "cancelled" });
      expect(second).toEqual(first);
      await runAsTenant(actor, async () => {
        expect(
          await prisma.attempt.findUniqueOrThrow({ where: { id: fixture.attempt.id } }),
        ).toMatchObject({ status: "cancelled", finishedAt: expect.any(Date) });
        expect(
          await prisma.task.findUniqueOrThrow({ where: { id: fixture.run.taskId } }),
        ).toMatchObject({ status: "cancelled" });
        expect(
          await prisma.event.count({
            where: { runId: fixture.run.id, type: "run.cancelled", payloadVersion: 1 },
          }),
        ).toBe(1);
        expect(await prisma.runControlRequest.count({ where: { runId: fixture.run.id } })).toBe(1);
        const onCommittedCleanup = onCommitted.mock.calls[0]?.[0];
        const requestId = onCommitted.mock.calls[0]?.[1];
        expect(requestId).toEqual(expect.any(String));
        await finishRunCancellation(
          {
            prisma,
            sandbox: new FakeSandboxProvider(),
            events: { notify: vi.fn(), publishSpaceChange: vi.fn() },
          },
          actor,
          onCommittedCleanup!,
          requestId,
        );
        await runAsTenant(actor, async () => {
          expect(
            await prisma.runControlRequest.findUniqueOrThrow({ where: { id: requestId! } }),
          ).toMatchObject({ cleanupCompletedAt: expect.any(Date) });
        });
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("records a pause request without stealing the worker lease and resumes only its checkpoint", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-pause-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const fixture = await runAsTenant(actor, () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        return prisma.task
          .create({ data: { ...scope, prompt: "Pause at a safe boundary", status: "running" } })
          .then((task) =>
            prisma.run.create({
              data: {
                ...scope,
                taskId: task.id,
                status: "running",
                trigger: "user",
                leaseOwner: "worker",
                leaseFence: 3,
                leaseExpiresAt: new Date(Date.now() + 60_000),
              },
            }),
          )
          .then((run) =>
            prisma.attempt
              .create({ data: { runId: run.id, fence: 3, status: "running" } })
              .then((attempt) => ({ run, attempt })),
          );
      });
      const request = { runId: fixture.run.id, idempotencyKey: crypto.randomUUID() };
      const onCommitted = vi.fn(async () => undefined);
      const [first, repeated] = await Promise.all([
        runAsTenant(actor, () => pauseSpaceRun(prisma, actor, request, onCommitted)),
        runAsTenant(actor, () => pauseSpaceRun(prisma, actor, request, onCommitted)),
      ]);
      expect(onCommitted).toHaveBeenCalledOnce();
      expect(first).toEqual({ runId: fixture.run.id, status: "pausing", generation: 1 });
      expect(repeated).toEqual(first);
      await expect(
        runAsTenant(actor, () =>
          resumeSpaceRun(prisma, actor, {
            runId: fixture.run.id,
            generation: 1,
            idempotencyKey: crypto.randomUUID(),
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await runAsTenant(actor, () =>
        expect(
          prisma.run.findUniqueOrThrow({ where: { id: fixture.run.id } }),
        ).resolves.toMatchObject({
          status: "running",
          leaseOwner: "worker",
          leaseFence: 3,
          pausedAt: expect.any(Date),
          pauseGeneration: 1,
        }),
      );

      const committed = await runAsTenant(actor, () =>
        completeRunPause(prisma, {
          runId: fixture.run.id,
          spaceId: identity.spaceId,
          threadId: identity.threadId,
          botId: identity.botId,
          workerId: "worker",
          fence: 3,
          attemptId: fixture.attempt.id,
          checkpoint: '{"messages":[]}',
        }),
      );
      expect(committed).toEqual({ threadId: identity.threadId, seq: expect.any(Number) });
      await runAsTenant(actor, async () => {
        expect(await prisma.run.findUniqueOrThrow({ where: { id: fixture.run.id } })).toMatchObject(
          {
            status: "waiting_input",
            leaseOwner: null,
            leaseExpiresAt: null,
            pauseGeneration: 1,
          },
        );
        expect(
          await prisma.attempt.findUniqueOrThrow({ where: { id: fixture.attempt.id } }),
        ).toMatchObject({ status: "completed", finishedAt: expect.any(Date) });
        expect(
          await prisma.event.findFirstOrThrow({
            where: { runId: fixture.run.id, type: "run.paused", payloadVersion: 1 },
          }),
        ).toMatchObject({ payload: { generation: 1, reasonCode: "user_pause" } });
      });
      await expect(
        runAsTenant(actor, () =>
          resumeSpaceRun(prisma, actor, {
            runId: fixture.run.id,
            generation: 0,
            idempotencyKey: crypto.randomUUID(),
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const resumeRequest = {
        runId: fixture.run.id,
        generation: 1,
        idempotencyKey: crypto.randomUUID(),
      };
      const [resumed, resumedAgain] = await Promise.all([
        runAsTenant(actor, () => resumeSpaceRun(prisma, actor, resumeRequest)),
        runAsTenant(actor, () => resumeSpaceRun(prisma, actor, resumeRequest)),
      ]);
      expect(resumed).toEqual({ runId: fixture.run.id, status: "queued", generation: 1 });
      expect(resumedAgain).toEqual(resumed);
      await runAsTenant(actor, async () => {
        expect(await prisma.run.findUniqueOrThrow({ where: { id: fixture.run.id } })).toMatchObject(
          {
            status: "queued",
            pausedAt: null,
            pauseGeneration: 1,
          },
        );
        expect(
          await prisma.event.findFirstOrThrow({
            where: { runId: fixture.run.id, type: "run.resumed", payloadVersion: 1 },
          }),
        ).toMatchObject({ payload: { generation: 1, reasonCode: "user_resume" } });
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("does not hold the bot lock while a control waits for the thread", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-lock-order-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    const holder = await runAsSystem("thread lock barrier", () => pool.connect());
    const probe = await runAsSystem("lock order probe", () => pool.connect());
    let pause: Promise<unknown> | undefined;
    try {
      const run = await runAsTenant(actor, async () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        const task = await prisma.task.create({
          data: { ...scope, prompt: "Lock order", status: "running" },
        });
        return prisma.run.create({
          data: { ...scope, taskId: task.id, status: "running", trigger: "user" },
        });
      });
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM threads WHERE id = $1 FOR UPDATE", [identity.threadId]);
      const { rows: own } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      pause = runAsTenant(actor, () =>
        pauseSpaceRun(prisma, actor, {
          runId: run.id,
          idempotencyKey: crypto.randomUUID(),
        }),
      );
      await vi.waitFor(
        async () => {
          const { rows } = await probe.query(
            "SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int]",
            [own[0]!.pid],
          );
          expect(rows).toHaveLength(1);
        },
        { interval: 50, timeout: 4_000 },
      );
      await expect(
        probe.query("SELECT id FROM bots WHERE id = $1 FOR UPDATE NOWAIT", [identity.botId]),
      ).resolves.toMatchObject({ rows: [{ id: identity.botId }] });
      await holder.query("COMMIT");
      await pause;
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
      probe.release();
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("clears only expired unconfirmed pause requests during recovery", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-pause-recovery-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const ids = await runAsTenant(actor, async () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        const task = await prisma.task.create({
          data: { ...scope, prompt: "Recover stale pause requests", status: "running" },
        });
        const rows = await Promise.all(
          [
            { status: "running" as const, pausedAt: new Date(0), leaseExpiresAt: new Date(0) },
            { status: "leased" as const, pausedAt: new Date(0), leaseExpiresAt: new Date(0) },
            {
              status: "running" as const,
              pausedAt: new Date(0),
              leaseExpiresAt: new Date(Date.now() + 60_000),
            },
            { status: "waiting_input" as const, pausedAt: new Date(0), leaseExpiresAt: null },
            { status: "running" as const, pausedAt: null, leaseExpiresAt: new Date(0) },
          ].map((row) =>
            prisma.run.create({
              data: { ...scope, ...row, taskId: task.id, trigger: "user" },
            }),
          ),
        );
        await prisma.$transaction((tx) =>
          clearCrashedPauseRequests(
            tx,
            rows.map((row) => row.id),
            new Date(),
          ),
        );
        return rows.map((row) => row.id);
      });
      await runAsTenant(actor, async () => {
        const rows = await prisma.run.findMany({
          where: { id: { in: ids } },
          orderBy: { id: "asc" },
        });
        const cleared = rows.filter((row) => row.pausedAt === null).map((run) => run.id);
        expect(cleared.sort()).toEqual([ids[0], ids[1], ids[4]].sort());
        expect(rows.find((row) => row.id === ids[2])?.pausedAt).toEqual(new Date(0));
        expect(rows.find((row) => row.id === ids[3])).toMatchObject({
          status: "waiting_input",
          pausedAt: new Date(0),
        });
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("does not save a checkpoint after another worker takes over a pending pause", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-pause-stale-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const fixture = await runAsTenant(actor, async () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        const task = await prisma.task.create({
          data: { ...scope, prompt: "Pause only for the current lease", status: "running" },
        });
        const run = await prisma.run.create({
          data: {
            ...scope,
            taskId: task.id,
            status: "running",
            trigger: "user",
            leaseOwner: "worker",
            leaseFence: 3,
            leaseExpiresAt: new Date(Date.now() + 60_000),
            pausedAt: new Date(),
          },
        });
        const attempt = await prisma.attempt.create({
          data: { runId: run.id, fence: 3, status: "running" },
        });
        await prisma.run.update({
          where: { id: run.id },
          data: { leaseOwner: "replacement", leaseFence: 4 },
        });
        return { run, attempt };
      });
      const committed = await runAsTenant(actor, () =>
        completeRunPause(prisma, {
          runId: fixture.run.id,
          spaceId: identity.spaceId,
          threadId: identity.threadId,
          botId: identity.botId,
          workerId: "worker",
          fence: 3,
          attemptId: fixture.attempt.id,
          checkpoint: '{"messages":[]}',
        }),
      );
      expect(committed).toBeNull();
      await runAsTenant(actor, async () => {
        expect(await prisma.run.findUniqueOrThrow({ where: { id: fixture.run.id } })).toMatchObject(
          {
            status: "running",
            leaseOwner: "replacement",
            leaseFence: 4,
            pausedAt: expect.any(Date),
          },
        );
        expect(
          await prisma.externalEffect.count({
            where: { runId: fixture.run.id, kind: "runtime_checkpoint" },
          }),
        ).toBe(0);
        expect(
          await prisma.event.count({ where: { runId: fixture.run.id, type: "run.paused" } }),
        ).toBe(0);
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("creates one fresh retry with the original input and model pin", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-retry-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const { run: source, currentRevisionId } = await runAsTenant(actor, async () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        const task = await prisma.task.create({
          data: { ...scope, prompt: "Retry this exact request", status: "failed" },
        });
        const message = await prisma.message.create({
          data: {
            threadId: identity.threadId,
            seq: 0,
            role: "user",
            blocks: [{ kind: "text", text: "Original request" }],
            authorUserId: identity.userId,
          },
        });
        // The run was created while revision 1 was published; revision 2 is current by retry time.
        const boundRevision = await prisma.botRevision.create({
          data: {
            id: crypto.randomUUID(),
            spaceId: identity.spaceId,
            botId: identity.botId,
            revisionNumber: 1,
            schemaVersion: 1,
            config: {},
            configDigest: "a".repeat(64),
            publishedByUserId: identity.userId,
          },
        });
        const currentRevision = await prisma.botRevision.create({
          data: {
            id: crypto.randomUUID(),
            spaceId: identity.spaceId,
            botId: identity.botId,
            revisionNumber: 2,
            schemaVersion: 1,
            config: {},
            configDigest: "b".repeat(64),
            publishedByUserId: identity.userId,
          },
        });
        await prisma.bot.update({
          where: { id: identity.botId },
          data: { publishedRevisionId: currentRevision.id },
        });
        const run = await prisma.run.create({
          data: {
            ...scope,
            taskId: task.id,
            status: "failed",
            trigger: "user",
            sourceMessageId: message.id,
            modelProvider: "fixture-provider",
            modelId: "fixture-model",
            thinkingLevel: "high",
            modelPinned: true,
            agentRevisionId: boundRevision.id,
            agentConfigDigest: boundRevision.configDigest,
            agentConfigSchemaVersion: 1,
            agentRevisionNumber: 1,
            agentBindingStatus: "PINNED",
            agentBoundAt: new Date(),
          },
        });
        return { run, currentRevisionId: currentRevision.id };
      });
      const request = { runId: source.id, idempotencyKey: crypto.randomUUID() };
      const onCommitted = vi.fn(async () => undefined);
      const [first, repeated] = await Promise.all([
        runAsTenant(actor, () => retrySpaceRun(prisma, actor, request, onCommitted)),
        runAsTenant(actor, () => retrySpaceRun(prisma, actor, request, onCommitted)),
      ]);
      expect(first).toEqual({ runId: source.id, status: "queued", retryRunId: expect.any(String) });
      expect(repeated).toEqual(first);
      expect(onCommitted).toHaveBeenCalledTimes(1);
      await expect(
        runAsTenant(actor, () =>
          retrySpaceRun(prisma, actor, { runId: source.id, idempotencyKey: crypto.randomUUID() }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await runAsTenant(actor, async () => {
        const retry = await prisma.run.findUniqueOrThrow({ where: { id: first.retryRunId } });
        expect(retry).toMatchObject({
          taskId: expect.not.stringMatching(source.taskId),
          spaceId: source.spaceId,
          botId: source.botId,
          threadId: source.threadId,
          userId: source.userId,
          sourceMessageId: source.sourceMessageId,
          trigger: "user",
          status: "queued",
          retryOfRunId: source.id,
          modelProvider: "fixture-provider",
          modelId: "fixture-model",
          thinkingLevel: "high",
          modelPinned: true,
          agentRevisionId: source.agentRevisionId,
          agentConfigDigest: source.agentConfigDigest,
          agentConfigSchemaVersion: 1,
          agentRevisionNumber: 1,
          agentBindingStatus: "PINNED",
          agentBoundAt: source.agentBoundAt,
        });
        // Retrying keeps the revision the run was created with, not the one published since.
        expect(retry.agentRevisionId).not.toBe(currentRevisionId);
        expect(await prisma.task.findUniqueOrThrow({ where: { id: retry.taskId } })).toMatchObject({
          prompt: "Retry this exact request",
          status: "queued",
        });
        expect(
          await prisma.event.findFirstOrThrow({
            where: { runId: source.id, type: "run.retry.scheduled" },
          }),
        ).toMatchObject({
          payloadVersion: 1,
          payload: { attempt: 1, retryOfRunId: retry.id, reasonCode: "manual_retry" },
        });
        expect(await prisma.runControlRequest.count({ where: { runId: source.id } })).toBe(1);
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("refuses a manual retry while timeout provider cleanup is pending", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-retry-timeout-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const source = await runAsTenant(actor, async () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        const task = await prisma.task.create({
          data: { ...scope, prompt: "Wait for provider teardown", status: "failed" },
        });
        const run = await prisma.run.create({
          data: { ...scope, taskId: task.id, status: "failed", trigger: "user" },
        });
        await prisma.runControlRequest.create({
          data: {
            spaceId: identity.spaceId,
            runId: run.id,
            actorId: identity.userId,
            action: "timeout",
            idempotencyKey: `timeout:${run.id}`,
            requestHash: `timeout:${run.id}`,
            result: { runId: run.id, status: "failed" },
            cleanup: {
              spaceId: identity.spaceId,
              userId: identity.userId,
              runIds: [run.id],
              computers: [],
              leases: [],
              eventSeqByThread: [],
              stoppedHelpers: [],
            },
          },
        });
        return run;
      });
      await expect(
        runAsTenant(actor, () =>
          retrySpaceRun(prisma, actor, {
            runId: source.id,
            idempotencyKey: crypto.randomUUID(),
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await runAsTenant(actor, async () => {
        expect(await prisma.run.count({ where: { retryOfRunId: source.id } })).toBe(0);
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("refuses non-retryable failures and runs with external effects", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-retry-refused-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const sources = await runAsTenant(actor, async () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        const runs = [];
        for (let index = 0; index < 3; index += 1) {
          const task = await prisma.task.create({
            data: { ...scope, prompt: "Do not repeat side effects", status: "failed" },
          });
          runs.push(
            await prisma.run.create({
              data: { ...scope, taskId: task.id, status: "failed", trigger: "user" },
            }),
          );
        }
        for (const [index, status] of ["uncertain", "completed"].entries()) {
          await prisma.externalEffect.create({
            data: {
              spaceId: identity.spaceId,
              runId: runs[index + 1]!.id,
              kind: "fixture",
              idempotencyKey: crypto.randomUUID(),
              status,
              request: {},
            },
          });
        }
        return runs;
      });
      await runAsTenant(actor, async () => {
        await prisma.event.create({
          data: {
            spaceId: identity.spaceId,
            threadId: identity.threadId,
            botId: identity.botId,
            runId: sources[0]!.id,
            seq: 0,
            type: "run.failed",
            payloadVersion: 1,
            actorType: "system",
            actorId: sources[0]!.id,
            traceId: sources[0]!.id,
            payload: {
              code: "account_refused",
              kind: "auth",
              retryable: false,
              userSummary: "Fix the account before trying again.",
            },
          },
        });
      });
      for (const source of sources) {
        await expect(
          runAsTenant(actor, () =>
            retrySpaceRun(prisma, actor, { runId: source.id, idempotencyKey: crypto.randomUUID() }),
          ),
        ).rejects.toMatchObject({ code: "CONFLICT" });
      }
      await runAsTenant(actor, async () => {
        expect(
          await prisma.run.count({ where: { retryOfRunId: { in: sources.map((run) => run.id) } } }),
        ).toBe(0);
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("rejects reuse of an idempotency key for a different run", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-control-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      const task = await runAsTenant(actor, () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        return prisma.task.create({
          data: { ...scope, prompt: "Control conflict", status: "running" },
        });
      });
      const runs = await runAsTenant(actor, () => {
        const scope = {
          spaceId: identity.spaceId,
          botId: identity.botId,
          threadId: identity.threadId,
          userId: identity.userId,
        };
        return Promise.all(
          ["running", "queued"].map((status) =>
            prisma.run.create({
              data: { ...scope, taskId: task.id, status, trigger: "user" },
            }),
          ),
        );
      });
      const idempotencyKey = crypto.randomUUID();
      await runAsTenant(actor, () =>
        cancelSpaceRun(prisma, actor, { runId: runs[0]!.id, idempotencyKey }),
      );
      await expect(
        runAsTenant(actor, () =>
          cancelSpaceRun(prisma, actor, { runId: runs[1]!.id, idempotencyKey }),
        ),
      ).rejects.toBeInstanceOf(RunControlConflictError);
      await runAsTenant(actor, async () => {
        expect(await prisma.run.findUniqueOrThrow({ where: { id: runs[1]!.id } })).toMatchObject({
          status: "queued",
        });
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
        await prisma.user.deleteMany({ where: { id: actor.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });
});

describe.skipIf(!enabled)("cleanup creation versus computer lease acquisition (PostgreSQL)", () => {
  let prisma: ReturnType<typeof createDb>["prisma"];
  let pool: ReturnType<typeof createDb>["pool"];
  const actors: Actor[] = [];

  beforeAll(() => {
    const db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    pool = db.pool;
  });

  afterAll(async () => {
    await runAsSystem("test cleanup", async () => {
      for (const actor of actors)
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
      for (const actor of actors) await prisma.user.deleteMany({ where: { id: actor.userId } });
    });
    await prisma.$disconnect();
    await pool.end();
  });

  it.each([
    ["team-worker", "cancel"],
    ["team-worker", "timeout"],
    ["dedicated-worker", "cancel"],
    ["dedicated-worker", "timeout"],
    ["team-api", "cancel"],
    ["team-api", "timeout"],
  ] as const)(
    "serializes %s acquisition with %s cleanup creation",
    async (acquisitionKind, cleanupKind) => {
      const identity = await runAsSystem("test fixture", () =>
        provisionMessagingIdentity(prisma, {
          provider: "sendblue",
          address: `run-control-race-${crypto.randomUUID()}`,
        }),
      );
      const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
      actors.push(actor);
      const gate = pauseAcquisitionAfterCleanupCheck(prisma);
      let previousScope: string | null = null;
      let computerId: string | undefined;
      try {
        const fixture = await runAsTenant(actor, async () => {
          const scope = {
            spaceId: actor.spaceId,
            botId: identity.botId,
            threadId: identity.threadId,
            userId: actor.userId,
          };
          const computer = await prisma.computer.create({
            data: {
              spaceId: actor.spaceId,
              userId: actor.userId,
              scopeKey: crypto.randomUUID(),
              homeKey: `home-${crypto.randomUUID()}`,
              kind: "fake",
              providerRef: `fake-${identity.botId}`,
              scope: acquisitionKind === "dedicated-worker" ? "dedicated" : "team",
              state: "running",
            },
          });
          computerId = computer.id;
          const previous = await prisma.computer.findUniqueOrThrow({
            where: { id: computer.id },
            select: { scope: true },
          });
          previousScope = previous.scope;
          await prisma.bot.update({
            where: { id: identity.botId },
            data: { computerId: computer.id },
          });
          const oldTask = await prisma.task.create({
            data: { ...scope, prompt: "Old run", status: "running" },
          });
          const oldRun = await prisma.run.create({
            data: {
              ...scope,
              taskId: oldTask.id,
              status: "running",
              trigger: "user",
              leaseOwner: "worker-old",
              leaseFence: 1,
              leaseExpiresAt: new Date(0),
            },
          });
          const lease = await prisma.computerExecutionLease.create({
            data: {
              computerId: computer.id,
              botId: identity.botId,
              runId: oldRun.id,
              fence: 1,
              expiresAt: new Date(0),
            },
          });
          const nextTask = await prisma.task.create({
            data: { ...scope, prompt: "Next run", status: "running" },
          });
          const nextRun = await prisma.run.create({
            data: {
              ...scope,
              taskId: nextTask.id,
              status: "running",
              trigger: "user",
              leaseOwner: "worker-next",
              leaseFence: 2,
              leaseExpiresAt: new Date(Date.now() + 60_000),
            },
          });
          return { computer, oldRun, lease, nextRun };
        });

        const acquisitionInput =
          acquisitionKind === "team-api"
            ? {
                computerId: fixture.computer.id,
                botId: identity.botId,
                runId: fixture.nextRun.id,
              }
            : {
                computerId: fixture.computer.id,
                botId: identity.botId,
                runId: fixture.nextRun.id,
                workerId: "worker-next",
                runFence: 2,
              };
        const acquisition = runAsTenant(actor, async () => {
          if (acquisitionKind === "dedicated-worker") {
            return acquireDedicatedScreenLeaseFence(gate.prisma, {
              computerId: fixture.computer.id,
              botId: identity.botId,
              runId: fixture.nextRun.id,
              workerId: "worker-next",
              runFence: 2,
            });
          }
          return acquireComputerExecutionLease(gate.prisma, acquisitionInput);
        });
        const acquisitionOutcome = acquisition.then(
          () => "acquired" as const,
          () => "rolled-back" as const,
        );
        await Promise.race([
          gate.checked,
          acquisition.then(
            () => {
              throw new Error("acquisition finished before the cleanup-check gate");
            },
            (error: unknown) => {
              throw error;
            },
          ),
        ]);

        const cleanup = runAsTenant(actor, async () => {
          if (cleanupKind === "cancel") {
            return cancelSpaceRun(prisma, actor, {
              runId: fixture.oldRun.id,
              idempotencyKey: crypto.randomUUID(),
            });
          }
          return prisma.$transaction((tx) =>
            expireRunDeadline(tx, {
              runId: fixture.oldRun.id,
              threadId: identity.threadId,
              status: "running",
              createdAt: fixture.oldRun.createdAt,
              leaseExpiresAt: fixture.oldRun.leaseExpiresAt,
              now: new Date(),
            }),
          );
        });
        const cleanupOutcome = cleanup.then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );

        await vi.waitFor(async () => {
          const blockers = await runAsSystem(
            "assert cleanup waits for acquisition",
            () =>
              prisma.$queryRaw<Array<{ count: number }>>`
              SELECT count(*)::int AS count FROM pg_stat_activity
              WHERE wait_event_type = 'Lock'
                AND ${gate.backendPid()} = ANY(pg_blocking_pids(pid))
            `,
          );
          expect(blockers[0]?.count).toBeGreaterThan(0);
        });

        gate.release();
        expect(await acquisitionOutcome).toBe("rolled-back");
        const outcome = await cleanupOutcome;
        if ("error" in outcome) throw outcome.error;
        if (cleanupKind === "timeout") expect(outcome.value).not.toBeNull();

        const request = await runAsSystem("assert durable cleanup snapshot", () =>
          prisma.runControlRequest.findFirstOrThrow({
            where: { runId: fixture.oldRun.id, action: cleanupKind },
          }),
        );
        expect(request.cleanup).toMatchObject({
          runIds: [fixture.oldRun.id],
          leases: [
            {
              computerId: fixture.computer.id,
              botId: identity.botId,
              runId: fixture.oldRun.id,
              fence: 1,
            },
          ],
        });
        expect(
          await runAsSystem("assert old lease was not reclaimed", () =>
            prisma.computerExecutionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } }),
          ),
        ).toMatchObject({ runId: fixture.oldRun.id, fence: 1 });
        expect(
          await runAsSystem("assert next run did not acquire the computer", () =>
            prisma.run.findUniqueOrThrow({ where: { id: fixture.nextRun.id } }),
          ),
        ).toMatchObject({ computerUseStartedAt: null });
      } finally {
        gate.release();
        if (previousScope !== null && computerId !== undefined) {
          const scope = previousScope;
          const id = computerId;
          await runAsTenant(actor, () =>
            prisma.computer.update({ where: { id }, data: { scope } }),
          );
        }
      }
    },
  );
});

class RecoverySandbox extends FakeSandboxProvider {
  readonly cancelled = vi.fn(
    async (_computer: ComputerRef, _computerId: string, _runId: string, _context: AdapterContext) =>
      undefined,
  );
  readonly released = vi.fn(async (_computer: ComputerRef, _context: AdapterContext) => undefined);

  async cancelRunWork(
    computer: ComputerRef,
    computerId: string,
    runId: string,
    context: AdapterContext,
  ): Promise<void> {
    await this.cancelled(computer, computerId, runId, context);
  }

  override async releaseScreen(computer: ComputerRef, context: AdapterContext): Promise<void> {
    await this.released(computer, context);
  }
}

describe.skipIf(!enabled)("run cancellation cleanup recovery (PostgreSQL)", () => {
  let prisma: ReturnType<typeof createDb>["prisma"];
  let pool: ReturnType<typeof createDb>["pool"];
  const actors: Actor[] = [];
  const sandboxes: RecoverySandbox[] = [];

  beforeAll(() => {
    const db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    pool = db.pool;
  });

  afterAll(async () => {
    await runAsSystem("test cleanup", async () => {
      for (const actor of actors)
        await prisma.organization.deleteMany({ where: { id: actor.spaceId } });
      for (const actor of actors) await prisma.user.deleteMany({ where: { id: actor.userId } });
    });
    for (const sandbox of sandboxes) sandbox.close();
    await prisma.$disconnect();
    await pool.end();
  });

  async function createFixture(helper = false) {
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "sendblue",
        address: `run-recovery-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    actors.push(actor);
    const providerRef = `fake-${identity.botId}`;
    const computer = await runAsSystem("test fixture", () =>
      prisma.computer.create({
        data: {
          spaceId: identity.spaceId,
          userId: identity.userId,
          scopeKey: crypto.randomUUID(),
          homeKey: `home-${crypto.randomUUID()}`,
          kind: "fake",
          providerRef,
          state: "running",
        },
      }),
    );
    const { run, lease } = await runAsTenant(actor, async () => {
      await prisma.bot.update({ where: { id: identity.botId }, data: { computerId: computer.id } });
      const scope = {
        spaceId: identity.spaceId,
        botId: identity.botId,
        threadId: identity.threadId,
        userId: identity.userId,
      };
      const task = await prisma.task.create({
        data: { ...scope, prompt: "private-prompt-marker", status: "running" },
      });
      const run = await prisma.run.create({
        data: {
          ...scope,
          taskId: task.id,
          status: "running",
          trigger: helper ? BACKGROUND_HELPER_TRIGGER : "user",
          error: "private-tool-output-marker",
        },
      });
      await prisma.attempt.create({ data: { runId: run.id, fence: 4, status: "running" } });
      const thread = await prisma.thread.findUniqueOrThrow({ where: { id: identity.threadId } });
      const toolEventSeq = thread.nextEventSeq;
      await prisma.event.create({
        data: {
          spaceId: identity.spaceId,
          threadId: identity.threadId,
          botId: identity.botId,
          runId: run.id,
          seq: toolEventSeq,
          type: "tool.output",
          payload: { text: "private-tool-output-marker" },
        },
      });
      await prisma.thread.update({
        where: { id: identity.threadId },
        data: { nextEventSeq: toolEventSeq + 1 },
      });
      const lease = await prisma.computerExecutionLease.create({
        data: {
          computerId: computer.id,
          botId: identity.botId,
          runId: run.id,
          fence: 4,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      return { run, lease };
    });
    const sandbox = new RecoverySandbox();
    sandboxes.push(sandbox);
    await sandbox.provision(
      { botId: identity.botId, homePath: computer.homeKey },
      {
        ...actor,
        operationId: "fixture",
        traceId: "fixture",
        signal: new AbortController().signal,
      },
    );
    const events = {
      notify: vi.fn(async () => undefined),
      publishSpaceChange: vi.fn(async () => undefined),
    };
    const jobs = { enqueue: vi.fn(async () => undefined) };
    const deps = { prisma, sandbox, events, jobs };
    const cancel = (idempotencyKey = crypto.randomUUID()) =>
      runAsTenant(actor, () => cancelSpaceRun(prisma, actor, { runId: run.id, idempotencyKey }));
    return {
      actor,
      botId: identity.botId,
      threadId: identity.threadId,
      computer,
      run,
      lease,
      sandbox,
      events,
      deps,
      cancel,
    };
  }

  it("recovers a committed cancellation whose callback never ran", async () => {
    const fixture = await createFixture(true);
    const idempotencyKey = crypto.randomUUID();
    await fixture.cancel(idempotencyKey);
    const onCommitted = vi.fn();
    await runAsTenant(fixture.actor, () =>
      cancelSpaceRun(prisma, fixture.actor, { runId: fixture.run.id, idempotencyKey }, onCommitted),
    );
    expect(onCommitted).not.toHaveBeenCalled();
    const before = await runAsSystem("assert pending cleanup", () =>
      prisma.runControlRequest.findFirstOrThrow({ where: { runId: fixture.run.id } }),
    );
    expect(before.cleanupCompletedAt).toBeNull();
    expect(before.cleanup).toMatchObject({
      stoppedHelpers: [
        {
          id: fixture.run.id,
          userId: fixture.actor.userId,
          spaceId: fixture.actor.spaceId,
          botId: fixture.botId,
          threadId: fixture.threadId,
          sourceMessageId: null,
        },
      ],
    });
    expect(
      await prisma.computerExecutionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } }),
    ).toMatchObject({ expiresAt: expect.any(Date) });

    await recoverRunCancellationCleanups(fixture.deps);

    expect(fixture.sandbox.cancelled).toHaveBeenCalledOnce();
    expect(fixture.sandbox.released).toHaveBeenCalledOnce();
    expect(fixture.events.notify).toHaveBeenCalledWith(fixture.threadId, expect.any(Number));
    expect(fixture.events.publishSpaceChange).toHaveBeenCalledWith(fixture.actor.spaceId, "runs");
    expect(
      await runAsSystem("assert helper outcome", () =>
        prisma.run.findUniqueOrThrow({ where: { id: fixture.run.id } }),
      ),
    ).toMatchObject({ botOutcomeReturnedAt: expect.any(Date) });
    expect(
      await prisma.computerExecutionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } }),
    ).toMatchObject({ expiresAt: new Date(0) });
    expect(
      await runAsSystem("assert completed cleanup", () =>
        prisma.runControlRequest.findUniqueOrThrow({ where: { id: before.id } }),
      ),
    ).toMatchObject({ cleanupCompletedAt: expect.any(Date) });
  });

  it("keeps the screen lease and terminal notification when provider teardown fails", async () => {
    const fixture = await createFixture();
    await fixture.cancel();
    fixture.sandbox.cancelled.mockRejectedValueOnce(new Error("provider unavailable"));

    expect(await recoverRunCancellationCleanups(fixture.deps)).toBe(0);

    expect(fixture.events.notify).toHaveBeenCalledWith(fixture.threadId, expect.any(Number));
    expect(fixture.events.publishSpaceChange).toHaveBeenCalledWith(fixture.actor.spaceId, "runs");
    expect(
      await runAsSystem("assert pending cleanup", () =>
        prisma.runControlRequest.findFirstOrThrow({ where: { runId: fixture.run.id } }),
      ),
    ).toMatchObject({ cleanupCompletedAt: null });
    expect(
      await prisma.computerExecutionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } }),
    ).not.toMatchObject({ expiresAt: new Date(0) });

    expect(await recoverRunCancellationCleanups(fixture.deps)).toBe(1);
    expect(
      await prisma.computerExecutionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } }),
    ).toMatchObject({ expiresAt: new Date(0) });
  });

  it("keeps a partial lease-expiry failure pending and completes it on a later pass", async () => {
    const fixture = await createFixture();
    await fixture.cancel();
    const transaction = prisma.$transaction.bind(prisma);
    let failExpiry = true;
    const expiry = vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (
      input: Parameters<typeof prisma.$transaction>[0],
      options?: Parameters<typeof prisma.$transaction>[1],
    ) => {
      if (typeof input !== "function") return transaction(input, options);
      return transaction(async (tx) => {
        return input(
          new Proxy(tx, {
            get(target, property, receiver) {
              if (property !== "computerExecutionLease")
                return Reflect.get(target, property, receiver);
              return new Proxy(target.computerExecutionLease, {
                get(leases, key) {
                  if (key === "updateMany" && failExpiry) {
                    failExpiry = false;
                    return async () => {
                      throw new Error("lease expiry unavailable");
                    };
                  }
                  const value = Reflect.get(leases, key);
                  return typeof value === "function" ? value.bind(leases) : value;
                },
              });
            },
          }),
        );
      }, options);
    }) as typeof prisma.$transaction);
    try {
      await recoverRunCancellationCleanups(fixture.deps);
      const pending = await runAsSystem("assert pending cleanup", () =>
        prisma.runControlRequest.findFirstOrThrow({ where: { runId: fixture.run.id } }),
      );
      expect(pending.cleanupCompletedAt).toBeNull();
      expect(fixture.sandbox.cancelled).toHaveBeenCalledOnce();
      expect(
        await prisma.computerExecutionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } }),
      ).not.toMatchObject({ expiresAt: new Date(0) });

      await recoverRunCancellationCleanups(fixture.deps);
      expect(fixture.sandbox.cancelled).toHaveBeenCalledTimes(2);
      expect(
        await prisma.computerExecutionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } }),
      ).toMatchObject({ expiresAt: new Date(0) });
      expect(
        await runAsSystem("assert completed cleanup", () =>
          prisma.runControlRequest.findUniqueOrThrow({ where: { id: pending.id } }),
        ),
      ).toMatchObject({ cleanupCompletedAt: expect.any(Date) });
    } finally {
      expiry.mockRestore();
    }
  });

  it("does not select or repeat completed cleanup", async () => {
    const fixture = await createFixture();
    await fixture.cancel();
    await recoverRunCancellationCleanups(fixture.deps);
    fixture.sandbox.cancelled.mockClear();
    fixture.sandbox.released.mockClear();
    fixture.events.notify.mockClear();
    fixture.events.publishSpaceChange.mockClear();

    expect(await recoverRunCancellationCleanups(fixture.deps)).toBe(0);
    expect(fixture.sandbox.cancelled).not.toHaveBeenCalled();
    expect(fixture.sandbox.released).not.toHaveBeenCalled();
    expect(fixture.events.notify).not.toHaveBeenCalled();
    expect(fixture.events.publishSpaceChange).not.toHaveBeenCalled();
  });

  it("persists only strict stable references and rejects an invalid payload without cleaning it", async () => {
    const fixture = await createFixture();
    await fixture.cancel();
    const request = await runAsSystem("read cleanup snapshot", () =>
      prisma.runControlRequest.findFirstOrThrow({ where: { runId: fixture.run.id } }),
    );
    expect(request.cleanup).toEqual({
      spaceId: fixture.actor.spaceId,
      userId: fixture.actor.userId,
      runIds: [fixture.run.id],
      computers: [
        {
          id: fixture.computer.id,
          homeKey: fixture.computer.homeKey,
          kind: "fake",
          providerRef: fixture.computer.providerRef,
        },
      ],
      leases: [
        {
          computerId: fixture.computer.id,
          botId: fixture.botId,
          runId: fixture.run.id,
          fence: 4,
        },
      ],
      eventSeqByThread: [{ threadId: fixture.threadId, eventSeq: expect.any(Number) }],
      stoppedHelpers: [],
    });
    expect(JSON.stringify(request.cleanup)).not.toContain("private-prompt-marker");
    expect(JSON.stringify(request.cleanup)).not.toContain("private-tool-output-marker");
    const valid = await createFixture();
    await valid.cancel();

    await runAsSystem("corrupt cleanup snapshot", () =>
      prisma.runControlRequest.update({
        where: { id: request.id },
        data: { cleanup: { ...(request.cleanup as object), prompt: "private-prompt-marker" } },
      }),
    );
    expect(await recoverRunCancellationCleanups(valid.deps)).toBe(1);
    expect(valid.sandbox.cancelled).toHaveBeenCalledOnce();
    expect(valid.sandbox.cancelled.mock.calls[0]?.[1]).toBe(valid.computer.id);
    expect(
      await runAsSystem("assert invalid cleanup remains pending", () =>
        prisma.runControlRequest.findUniqueOrThrow({ where: { id: request.id } }),
      ),
    ).toMatchObject({ cleanupCompletedAt: null });
    expect(
      await runAsSystem("assert valid cleanup completed", () =>
        prisma.runControlRequest.findFirstOrThrow({ where: { runId: valid.run.id } }),
      ),
    ).toMatchObject({ cleanupCompletedAt: expect.any(Date) });
  });
});

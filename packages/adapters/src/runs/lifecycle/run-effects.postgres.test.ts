import { randomUUID } from "node:crypto";
import {
  createDb,
  createThreadEvents,
  installAuditEventStore,
  RunHistoryWriteError,
  runAsSystem,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import { withRunLease } from "../assembly/run-messages.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { createToolCall, ToolAuthorizationClaimError } from "../tools/run-tool-call.js";
import { connectorTool } from "../tools/run-tools-integrations.js";
import { claimEffect, completeEffect, recordEffect } from "./run-effects.js";

const postgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

postgres("tool effects under the run lease (PostgreSQL)", () => {
  const { prisma, pool } = createDb(process.env.DATABASE_URL ?? "");
  const id = `effect-lease-${randomUUID()}`;
  const spaceId = `${id}-space`;
  const fixture = <T>(fn: () => Promise<T>) => runAsSystem("test fixture", fn);
  let run: { id: string; spaceId: string; threadId: string; botId: string };

  beforeAll(async () => {
    installAuditEventStore(prisma);
    run = await fixture(async () => {
      const userId = `${id}-user`;
      const organizationId = `${id}-org`;
      await prisma.user.create({
        data: { id: userId, name: "Effect tester", email: `${id}@ella.test` },
      });
      await prisma.organization.create({
        data: { id: organizationId, name: "Effect tests", slug: id, createdAt: new Date() },
      });
      await prisma.space.create({ data: { id: spaceId, organizationId, name: "Effect tests" } });
      const bot = await prisma.bot.create({
        data: {
          spaceId,
          userId,
          name: "Effects",
          color: "ink",
          thread: { create: { spaceId, userId } },
        },
        include: { thread: true },
      });
      const threadId = bot.thread!.id;
      const task = await prisma.task.create({
        data: {
          spaceId,
          userId,
          botId: bot.id,
          threadId,
          prompt: "Effect test",
          status: "running",
        },
      });
      return prisma.run.create({
        data: {
          spaceId,
          userId,
          botId: bot.id,
          threadId,
          taskId: task.id,
          status: "running",
          trigger: "user_message",
          leaseOwner: "worker-1",
          leaseFence: 1,
        },
        select: { id: true, spaceId: true, threadId: true, botId: true },
      });
    });
  });

  afterAll(async () => {
    installAuditEventStore(undefined);
    try {
      await prisma.$disconnect();
    } finally {
      await pool.end();
    }
  });

  const attempt = (owner: string, fence: number) =>
    withRunLease(
      { prisma, events: createThreadEvents(prisma) } as unknown as ExecutorDeps,
      run.id,
      { owner, fence },
    );
  const send = vi.fn();
  // A tool records its effect, then reaches outside Ella.
  const sendTool = (deps: ExecutorDeps, key: string) =>
    runAsSystem("agent run tool call", async () => {
      const applied = await recordEffect(deps, run, "send_fixture", key, { to: key });
      send(key);
      return applied;
    });
  const takeOver = (owner: string, fence: number) =>
    fixture(() =>
      prisma.run.update({ where: { id: run.id }, data: { leaseOwner: owner, leaseFence: fence } }),
    );
  const effectCount = (idempotencyKey: string) =>
    fixture(() => prisma.externalEffect.count({ where: { idempotencyKey } }));

  it("runs the tool for the attempt that holds the lease", async () => {
    const applied = await sendTool(attempt("worker-1", 1), `${id}-current`);
    expect(applied.effect.status).toBe("intended");
    expect(send).toHaveBeenCalledWith(`${id}-current`);
    expect(
      await runAsSystem("agent run tool call", () =>
        claimEffect(attempt("worker-1", 1), run.id, applied.effect.id, "intended"),
      ),
    ).toBe(true);
  });

  it("refuses a superseded attempt's effect before the tool reaches outside", async () => {
    const stale = attempt("worker-1", 1);
    const pending = await sendTool(stale, `${id}-pending`);
    send.mockClear();
    await takeOver("worker-2", 2);

    await expect(sendTool(stale, `${id}-superseded`)).rejects.toBeInstanceOf(RunHistoryWriteError);
    expect(send).not.toHaveBeenCalled();
    expect(await effectCount(`${id}-superseded`)).toBe(0);

    await expect(
      runAsSystem("agent run tool call", () =>
        claimEffect(stale, run.id, pending.effect.id, "intended"),
      ),
    ).rejects.toBeInstanceOf(RunHistoryWriteError);
    const unclaimed = await fixture(() =>
      prisma.externalEffect.findUniqueOrThrow({ where: { id: pending.effect.id } }),
    );
    expect(unclaimed.status).toBe("intended");

    await sendTool(attempt("worker-2", 2), `${id}-takeover`);
    expect(send).toHaveBeenCalledWith(`${id}-takeover`);
  });

  it("rolls back the claim and never invokes the handler when authorization is revoked", async () => {
    await takeOver("worker-2", 2);
    const deps = attempt("worker-2", 2);
    const key = `${id}-revoked`;
    const applied = await runAsSystem("agent run tool call", () =>
      recordEffect(deps, run, "send_fixture", key, { to: key }),
    );
    const execute = vi.fn();
    const ctx = {
      deps: { ...deps, connector: { execute }, secrets: [] },
      run: { ...run, trigger: "user_message" },
      runId: run.id,
      bot: { id: run.botId, name: "Effects" },
      thread: { id: run.threadId },
      context: { signal: new AbortController().signal },
      secrets: [],
    } as unknown as RunContext;
    const call = createToolCall(ctx, {
      name: "send_fixture",
      args: { to: key },
      executionId: key,
      observer: undefined,
      connectorCall: { tool: "send_fixture", args: { to: key }, executionId: key },
      effectKey: key,
      applied,
      approvalBinding: undefined,
      audit: { policyVersion: 1, manifestVersion: 1, requestHash: key },
      nextApprovedTool: undefined,
      bypassApproval: true,
      spend: undefined,
      beforeClaim: async () => {
        throw new ToolAuthorizationClaimError({
          allowed: false,
          reasonCode: "membership_revoked",
          roleIds: [],
          departmentIds: [],
          authorizationSource: "live",
        });
      },
    });

    const result = await runAsSystem("agent run tool call", async () => {
      const early = await call.claimOrReturn("intended");
      return early === undefined ? connectorTool(ctx, call) : early;
    });

    expect(result).toMatchObject({ error: expect.stringContaining("not permitted") });
    expect(execute).not.toHaveBeenCalled();
    expect(
      await fixture(() =>
        prisma.externalEffect.findUniqueOrThrow({ where: { idempotencyKey: key } }),
      ),
    ).toMatchObject({ status: "intended" });
    expect(
      await fixture(() =>
        prisma.auditEvent.findMany({
          where: { runId: run.id },
          select: { action: true, metadata: true },
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        action: "tool.denied",
        metadata: expect.objectContaining({ authorizationReasonCode: "membership_revoked" }),
      }),
    ]);
  });

  it("performs one connector side effect when two calls claim the same idempotency key", async () => {
    await takeOver("worker-2", 2);
    const deps = attempt("worker-2", 2);
    const key = `${id}-concurrent`;
    const applied = await runAsSystem("agent run tool call", () =>
      recordEffect(deps, run, "send_fixture", key, { to: key }),
    );
    const execute = vi.fn(async function* () {
      yield { type: "result" as const, data: { sent: true } };
    });
    const ctx = {
      deps: { ...deps, connector: { execute }, secrets: [] },
      run: { ...run, trigger: "user_message" },
      runId: run.id,
      bot: { id: run.botId, name: "Effects" },
      thread: { id: run.threadId },
      context: { signal: new AbortController().signal },
      secrets: [],
    } as unknown as RunContext;
    const call = () =>
      createToolCall(ctx, {
        name: "send_fixture",
        args: { to: key },
        executionId: key,
        observer: undefined,
        connectorCall: { tool: "send_fixture", args: { to: key }, executionId: key },
        effectKey: key,
        applied,
        approvalBinding: undefined,
        audit: { policyVersion: 1, manifestVersion: 1, requestHash: key },
        nextApprovedTool: undefined,
        bypassApproval: true,
        spend: undefined,
      });
    const invoke = async () => {
      const tool = call();
      const early = await tool.claimOrReturn("intended");
      return early === undefined ? connectorTool(ctx, tool) : early;
    };

    const results = await Promise.all([
      runAsSystem("agent run tool call", invoke),
      runAsSystem("agent run tool call", invoke),
    ]);

    expect(results).toEqual([{ sent: true }, { sent: true }]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(
      await fixture(() =>
        prisma.externalEffect.findUniqueOrThrow({ where: { idempotencyKey: key } }),
      ),
    ).toMatchObject({ status: "completed", result: { sent: true } });
    expect(await effectCount(key)).toBe(1);
  });

  it("commits each lifecycle record with the state change it describes", async () => {
    const deps = attempt("worker-2", 2);
    const seen: [string, string][] = [];
    const recorded = await runAsSystem("agent run tool call", () =>
      recordEffect(
        deps,
        run,
        "send_fixture",
        `${id}-staged`,
        { to: "stage" },
        undefined,
        undefined,
        undefined,
        undefined,
        async (tx) => {
          const effect = await tx.externalEffect.findFirstOrThrow({
            where: { idempotencyKey: `${id}-staged` },
          });
          seen.push(["recorded", effect.status]);
        },
      ),
    );

    expect(
      await runAsSystem("agent run tool call", () =>
        claimEffect(deps, run.id, recorded.effect.id, "intended", undefined, async (tx) => {
          const effect = await tx.externalEffect.findUniqueOrThrow({
            where: { id: recorded.effect.id },
          });
          seen.push(["claimed", effect.status]);
        }),
      ),
    ).toBe(true);

    await runAsSystem("agent run tool call", async () => {
      await completeEffect(deps, recorded.effect.id, "executing", { ok: true }, async (tx) => {
        const effect = await tx.externalEffect.findUniqueOrThrow({
          where: { id: recorded.effect.id },
        });
        seen.push(["completed", effect.status]);
      });
    });

    expect(seen).toEqual([
      ["recorded", "intended"],
      ["claimed", "executing"],
      ["completed", "completed"],
    ]);
  });

  it("rolls the effect back when its record cannot be written", async () => {
    const deps = attempt("worker-2", 2);
    const unrecordable = () => Promise.reject(new Error("record store down"));
    send.mockClear();

    await expect(
      runAsSystem("agent run tool call", () =>
        recordEffect(
          deps,
          run,
          "send_fixture",
          `${id}-unrecorded`,
          { to: "unrecorded" },
          undefined,
          undefined,
          undefined,
          undefined,
          unrecordable,
        ),
      ),
    ).rejects.toThrow("record store down");
    expect(send).not.toHaveBeenCalled();
    expect(await effectCount(`${id}-unrecorded`)).toBe(0);

    const pending = await sendTool(deps, `${id}-unclaimed`);
    await expect(
      runAsSystem("agent run tool call", () =>
        claimEffect(deps, run.id, pending.effect.id, "intended", undefined, unrecordable),
      ),
    ).rejects.toThrow("record store down");
    expect(
      (
        await fixture(() =>
          prisma.externalEffect.findUniqueOrThrow({ where: { id: pending.effect.id } }),
        )
      ).status,
    ).toBe("intended");

    const started = await sendTool(deps, `${id}-unsettled`);
    expect(
      await runAsSystem("agent run tool call", () =>
        claimEffect(deps, run.id, started.effect.id, "intended"),
      ),
    ).toBe(true);
    await expect(
      runAsSystem("agent run tool call", () =>
        completeEffect(deps, started.effect.id, "executing", { ok: true }, unrecordable),
      ),
    ).rejects.toThrow("record store down");
    expect(
      (
        await fixture(() =>
          prisma.externalEffect.findUniqueOrThrow({ where: { id: started.effect.id } }),
        )
      ).status,
    ).toBe("executing");
  });
});

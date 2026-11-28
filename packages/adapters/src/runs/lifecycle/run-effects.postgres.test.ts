import { randomUUID } from "node:crypto";
import { createDb, createThreadEvents, RunHistoryWriteError, runAsSystem } from "@ella/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withRunLease } from "../assembly/run-messages.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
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

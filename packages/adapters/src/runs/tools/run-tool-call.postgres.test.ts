import { randomUUID } from "node:crypto";
import type * as Db from "@ella/db";
import { appendEventInTransaction, createDb, runAsSystem, runAsTenant } from "@ella/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import { createToolCall } from "./run-tool-call.js";
import { connectorTool } from "./run-tools-integrations.js";

vi.mock("@ella/db", async (importOriginal) => {
  const db = await importOriginal<typeof Db>();
  return { ...db, appendEventInTransaction: vi.fn(db.appendEventInTransaction) };
});

const postgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

postgres("tool completion durability (PostgreSQL)", () => {
  const { prisma, pool } = createDb(process.env.DATABASE_URL ?? "");
  const id = `tool-completion-${randomUUID()}`;
  const fixture = <T>(fn: () => Promise<T>) => runAsSystem("tool completion test", fn);
  let run: {
    id: string;
    userId: string;
    spaceId: string;
    threadId: string;
    botId: string;
    trigger: string;
  };

  beforeAll(async () => {
    run = await fixture(async () => {
      const userId = `${id}-user`;
      const organizationId = `${id}-org`;
      await prisma.user.create({
        data: { id: userId, name: "Tool tester", email: `${id}@ella.test` },
      });
      await prisma.organization.create({
        data: { id: organizationId, name: "Tool tests", slug: id, createdAt: new Date() },
      });
      await prisma.space.create({
        data: { id: `${id}-space`, organizationId, name: "Tool tests" },
      });
      const bot = await prisma.bot.create({
        data: {
          spaceId: `${id}-space`,
          userId,
          name: "Tool tester",
          color: "ink",
          thread: { create: { spaceId: `${id}-space`, userId } },
        },
        include: { thread: true },
      });
      const threadId = bot.thread!.id;
      const task = await prisma.task.create({
        data: {
          spaceId: `${id}-space`,
          userId,
          botId: bot.id,
          threadId,
          prompt: "Tool completion test",
          status: "running",
        },
      });
      const created = await prisma.run.create({
        data: {
          spaceId: `${id}-space`,
          userId,
          botId: bot.id,
          threadId,
          taskId: task.id,
          status: "running",
          trigger: "user",
          leaseOwner: "worker-1",
          leaseFence: 1,
        },
      });
      return {
        id: created.id,
        userId,
        spaceId: created.spaceId,
        threadId,
        botId: bot.id,
        trigger: created.trigger,
      };
    });
  });

  afterAll(async () => {
    try {
      await fixture(async () => {
        await prisma.organization.deleteMany({ where: { id: `${id}-org` } });
        await prisma.user.deleteMany({ where: { id: `${id}-user` } });
      });
      await prisma.$disconnect();
    } finally {
      await pool.end();
    }
  });

  beforeEach(() => {
    vi.mocked(appendEventInTransaction).mockClear();
  });

  function context(connector?: Pick<NonNullable<RunContext["deps"]["connector"]>, "execute">) {
    return {
      deps: { prisma, events: { append: vi.fn() }, secrets: [], connector },
      run,
      runId: run.id,
      bot: { id: run.botId, name: "Tool tester" },
      thread: { id: run.threadId },
    } as unknown as RunContext;
  }

  function tool(
    effect: { id: string } | undefined,
    executionId: string,
    name = "read_file",
    ctx = context(),
  ) {
    return createToolCall(ctx, {
      name,
      args: { path: "notes.md" },
      executionId,
      observer: undefined,
      connectorCall: { tool: name, args: { path: "notes.md" }, executionId },
      effectKey: `effect-${executionId}`,
      applied: effect ? ({ effect } as never) : undefined,
      approvalBinding: undefined,
      audit: { policyVersion: 1, manifestVersion: 1, requestHash: `request-${executionId}` },
      nextApprovedTool: undefined,
      bypassApproval: false,
      spend: undefined,
    });
  }

  it("rolls back the completed effect and unified audit when the Run Event append fails", async () => {
    const effect = await fixture(() =>
      prisma.externalEffect.create({
        data: {
          spaceId: run.spaceId,
          runId: run.id,
          kind: "read_file",
          idempotencyKey: `${id}-rollback`,
          status: "executing",
          request: { path: "notes.md" },
        },
      }),
    );
    const call = tool(effect, "rollback");
    call.claimedEffect = true;
    vi.mocked(appendEventInTransaction)
      .mockRejectedValueOnce(new Error("event store down"))
      .mockRejectedValueOnce(new Error("event store down"));

    await expect(fixture(() => call.persistEffectResult({ ok: true }))).rejects.toThrow(
      "event store down",
    );
    expect(vi.mocked(appendEventInTransaction).mock.calls).toEqual([
      [expect.anything(), expect.objectContaining({ type: "agent.tool.completed" })],
      [expect.anything(), expect.objectContaining({ type: "agent.tool.completed" })],
    ]);
    expect(
      await fixture(() => prisma.externalEffect.findUniqueOrThrow({ where: { id: effect.id } })),
    ).toMatchObject({ status: "executing", result: null, toolSucceeded: null });
    expect(await fixture(() => prisma.auditEvent.count({ where: { runId: run.id } }))).toBe(0);
    expect(
      await fixture(() =>
        prisma.event.count({ where: { runId: run.id, type: "agent.tool.completed" } }),
      ),
    ).toBe(0);
  });

  it.each([
    [{ ok: true }, "tool.completed", true],
    [{ error: "not found" }, "tool.failed", false],
  ] as const)(
    "records an observed execution outcome for an effect returning %j",
    async (result, action, succeeded) => {
      const effect = await fixture(() =>
        prisma.externalEffect.create({
          data: {
            spaceId: run.spaceId,
            runId: run.id,
            kind: "read_file",
            idempotencyKey: `${id}-${action}`,
            status: "executing",
            request: { path: "notes.md" },
          },
        }),
      );
      const call = tool(effect, action);
      call.claimedEffect = true;
      await expect(runAsTenant(run, () => call.persistEffectResult(result))).resolves.toBe(true);
      const settled = await fixture(() =>
        prisma.externalEffect.findUniqueOrThrow({ where: { id: effect.id } }),
      );
      expect(settled).toMatchObject({ status: "completed", toolSucceeded: succeeded });
      const audit = await fixture(() =>
        prisma.auditEvent.findFirstOrThrow({
          where: { runId: run.id, action, metadata: { path: ["effectId"], equals: effect.id } },
          select: { outcome: true },
        }),
      );
      expect(audit.outcome).toBe(succeeded ? "success" : "failure");
    },
  );

  it("persists a connector's unknown outcome and refuses to claim the write again", async () => {
    const effect = await fixture(() =>
      prisma.externalEffect.create({
        data: {
          spaceId: run.spaceId,
          runId: run.id,
          kind: "write_record",
          idempotencyKey: `${id}-connector-write`,
          status: "executing",
          request: {},
        },
      }),
    );
    const failure = {
      code: "UNKNOWN_OUTCOME",
      message: "The service may have applied the change.",
      retryable: false,
    } as const;
    const execute = vi.fn(async function* () {
      yield { type: "error", message: failure.message, failure } as const;
    });
    const ctx = context({ execute });
    const call = tool(effect, "connector-write", "write_record", ctx);
    call.claimedEffect = true;

    const result = { error: failure.message, uncertain: true, failure };
    await expect(runAsTenant(run, () => connectorTool(ctx, call))).resolves.toEqual(result);
    const settled = await fixture(() =>
      prisma.externalEffect.findUniqueOrThrow({ where: { id: effect.id } }),
    );
    expect(settled).toMatchObject({ status: "uncertain", result });
    const duplicate = tool(settled, "connector-write-again", "write_record", ctx);
    await expect(
      runAsTenant(run, () => duplicate.claimOrReturn("intended")),
    ).resolves.toMatchObject({
      uncertain: true,
    });
    expect(duplicate.claimedEffect).toBe(false);
    expect(execute).toHaveBeenCalledOnce();
  });

  it.each([
    [{ ok: true }, "tool.completed", "succeeded"],
    [{ error: "not found" }, "tool.failed", "error"],
  ] as const)(
    "records started and terminal stages for a no-effect tool returning %j",
    async (result, action, outcome) => {
      const executionId = `no-effect-${action}`;
      const call = tool(undefined, executionId);
      await expect(fixture(() => call.claimOrReturn("intended"))).resolves.toBeUndefined();
      await expect(fixture(() => call.persistEffectResult(result))).resolves.toBe(true);

      expect(
        await fixture(() =>
          prisma.auditEvent.findMany({
            where: {
              runId: run.id,
              metadata: { path: ["effectKey"], equals: `effect-${executionId}` },
            },
            orderBy: { createdAt: "asc" },
            select: { action: true },
          }),
        ),
      ).toEqual([{ action: "tool.started" }, { action }]);
      const events = await fixture(() =>
        prisma.event.findMany({
          where: { runId: run.id, type: "agent.tool.completed" },
          orderBy: { seq: "asc" },
          select: { payload: true },
        }),
      );
      expect(
        events.filter(
          (event) => (event.payload as { executionId?: unknown }).executionId === executionId,
        ),
      ).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ name: "read_file", executionId, outcome }),
        }),
      ]);
      expect(
        await fixture(() =>
          prisma.externalEffect.count({ where: { idempotencyKey: `effect-${executionId}` } }),
        ),
      ).toBe(0);
    },
  );
});

import { randomUUID } from "node:crypto";
import { BusinessMetricsSchema } from "@ella/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganizationWithDefaultSpace } from "../account/bootstrap-user.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { businessMetrics } from "./business-metrics.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("business metric aggregates (PostgreSQL)", () => {
  const userId = randomUUID();
  const spaceId = randomUUID();
  const otherSpace = randomUUID();
  const sourceText = "private fixture message";
  let handle: ReturnType<typeof createDb>;
  let system: ReturnType<typeof createDb>["prisma"];

  beforeAll(async () => {
    handle = createDb(databaseUrl!);
    system = asSystem(handle.prisma);
    await system.user.create({
      data: { id: userId, email: `${userId}@example.test`, name: "Operator" },
    });
    for (const id of [spaceId, otherSpace]) {
      await createOrganizationWithDefaultSpace(system, {
        userId,
        orgId: id,
        slug: id,
        name: "Metrics fixture",
        kind: "enterprise",
      });
    }
    const { id: botId } = await system.bot.create({
      data: { spaceId, userId, name: "Test", color: "black" },
    });
    const { id: threadId } = await system.thread.create({ data: { spaceId, botId, userId } });
    const origin = new Date("2026-01-01T00:00:00Z");
    const at = (ms: number) => new Date(origin.getTime() + ms);
    const message = await system.message.create({
      data: { threadId, seq: 1, role: "user", blocks: [], createdAt: origin },
    });
    const runData = { spaceId, userId, threadId, botId, trigger: "created" };
    const task = await system.task.create({
      data: { spaceId, userId, threadId, botId, status: "completed", prompt: sourceText },
    });
    const otherTask = await system.task.create({
      data: { spaceId, userId, threadId, botId, status: "queued", prompt: sourceText },
    });
    const r1 = await system.run.create({
      data: {
        ...runData,
        taskId: task.id,
        status: "failed",
        createdAt: at(100),
        completedAt: at(4100),
      },
    });
    const r2 = await system.run.create({
      data: {
        ...runData,
        taskId: task.id,
        status: "completed",
        sourceMessageId: message.id,
        createdAt: at(1000),
        firstResponseAt: at(2000),
        completedAt: at(8000),
      },
    });
    const r3 = await system.run.create({
      data: { ...runData, taskId: otherTask.id, status: "running" },
    });
    const board = await system.board.create({ data: { spaceId } });
    await system.ticket.createMany({
      data: ["done", "closed", "todo"].map((status, index) => ({
        spaceId,
        boardId: board.id,
        title: "Ticket",
        number: index + 1,
        status,
      })),
    });
    const conv = { spaceId, botId, userId, provider: "test", workspaceId: spaceId };
    const taken = await system.externalConversation.create({
      data: { ...conv, externalKey: "a", conversationId: "a" },
    });
    await system.externalConversation.update({
      where: { id: taken.id },
      data: { takeoverStatus: "human_active" },
    });
    await system.externalConversation.update({
      where: { id: taken.id },
      data: { takeoverStatus: "bot_active" },
    });
    const untouched = await system.externalConversation.create({
      data: { ...conv, externalKey: "b", conversationId: "b" },
    });
    await system.satisfactionRating.createMany({
      data: [taken.id, untouched.id].map((subjectId, index) => ({
        spaceId,
        subjectId,
        subjectKind: "conversation",
        rating: 3 + 2 * index,
        solved: true,
        feedback: sourceText,
        source: "widget",
        raterKind: "visitor",
      })),
    });
    const effect = {
      spaceId,
      runId: r1.id,
      kind: "test",
      status: "completed",
      request: {},
      createdAt: origin,
    };
    for (const [index, action] of ["tool.completed", "tool.failed"].entries()) {
      const row = await system.externalEffect.create({
        data: {
          ...effect,
          idempotencyKey: randomUUID(),
          approvedAt: at(1000 * (index + 1)),
          approvedByUserId: userId,
        },
      });
      await system.auditEvent.create({
        data: {
          spaceId,
          organizationId: spaceId,
          actorType: "bot",
          targetType: "tool",
          targetId: "test",
          runId: r1.id,
          action,
          outcome: index === 0 ? "success" : "failure",
          metadata: { effectId: row.id },
        },
      });
    }
    await system.externalEffect.create({
      data: { ...effect, status: "denied", idempotencyKey: randomUUID(), approvedAt: at(60_000) },
    });
    const usage = { spaceId, userId, provider: "test", model: "test" };
    await system.usageRecord.createMany({
      data: [
        { ...usage, runId: r1.id, costUsd: 2 },
        { ...usage, runId: r1.id, costUsd: 1 },
        { ...usage, parentRunId: r2.id, costUsd: 3 },
        { ...usage, runId: r3.id, costUsd: 100 },
        { ...usage, runId: r3.id, costUsd: null },
      ],
    });
  });
  afterAll(async () => {
    if (!system) return;
    await system.usageRecord.deleteMany({ where: { spaceId } });
    await system.auditEvent.deleteMany({ where: { spaceId } });
    await system.organization.deleteMany({ where: { id: { in: [spaceId, otherSpace] } } });
    await system.user.deleteMany({ where: { id: userId } });
    await handle.prisma.$disconnect();
    await handle.pool.end();
  });

  it("matches hand-calculated task, time, takeover, effect, and cost observations", async () => {
    const result = await runAsTenant({ spaceId, userId }, () =>
      businessMetrics(handle.prisma, { spaceId }),
    );
    expect(BusinessMetricsSchema.parse(result)).toEqual(result);
    expect(result).toMatchObject({
      callVolume: { value: 3 },
      taskCompletionRate: { value: 3 / 5 },
      failureRate: { value: 0.5 },
      averageHandlingMs: { value: 6000 },
      firstResponseMs: { value: 2000 },
      humanTakeoverRate: { value: 0.5 },
      toolSuccessRate: { value: 0.5 },
      approvalWaitMs: { value: 1500 },
      costPerTask: { value: 6 },
      satisfaction: { value: 4 },
    });
    expect(JSON.stringify(result)).not.toContain(sourceText);
  });

  it("enforces row security even when the caller supplies a different space to the query", async () => {
    const metrics = await runAsTenant({ spaceId: otherSpace, userId }, () =>
      businessMetrics(handle.prisma, { spaceId }),
    );
    expect(metrics.callVolume.value).toBe(0);
    for (const [key, value] of Object.entries(metrics)) {
      if (typeof value === "object" && key !== "callVolume")
        expect(value).toMatchObject({ availability: "unavailable", reason: "no_observations" });
    }
  });
});

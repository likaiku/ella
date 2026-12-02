import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { recordUsage } from "./usage.js";

function client(createMany: ReturnType<typeof vi.fn>) {
  const tx = { usageRecord: { createMany }, modelCreditEntry: { findUnique: async () => null } };
  return {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx),
  } as unknown as Pick<PrismaClient, "$transaction">;
}

describe("usage ledger", () => {
  it("retains charged usage arriving after its run was deleted", async () => {
    const createMany = vi.fn(async (_args: { data: Prisma.UsageRecordCreateManyInput[] }) => ({
      count: 1,
    }));
    const prisma = client(createMany);
    await recordUsage(
      prisma,
      {
        type: "usage",
        provider: "fixture",
        model: "test",
        callId: "late-call",
        inputTokens: 10,
        outputTokens: 2,
      },
      { spaceId: "space-fixture", userId: "user-fixture", runId: "deleted-run" },
    );
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0]?.[0]).toMatchObject({
      data: [
        expect.objectContaining({
          runId: "deleted-run",
          parentRunId: "deleted-run",
          inputTokens: 10,
        }),
      ],
    });
  });
  it("persists every reported bucket and durable operation attribution idempotently", async () => {
    const createMany = vi.fn(async (_args: { data: Prisma.UsageRecordCreateManyInput[] }) => ({
      count: 1,
    }));
    const prisma = client(createMany);
    const event = {
      type: "usage" as const,
      provider: "fixture",
      model: "test",
      callId: "call-fixture",
      inputTokens: 60,
      outputTokens: 30,
      cacheReadTokens: 40,
      cacheWriteTokens: 0,
      reasoningTokens: 10,
      totalTokens: 130,
      costUsd: 0.001,
      costSource: "fixture",
      pricingVersion: "v1",
      operationKind: "subagent" as const,
      agentId: "agent-fixture",
      billing: "subscription" as const,
    };
    await recordUsage(prisma, event, {
      spaceId: "space-fixture",
      userId: "user-fixture",
      botId: "bot-fixture",
      parentRunId: "run-fixture",
      operationId: "operation-fixture",
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          callId: event.callId,
          inputTokens: 60,
          outputTokens: 30,
          cacheReadTokens: 40,
          reasoningTokens: 10,
          operationKind: "subagent",
          agentId: "agent-fixture",
          parentRunId: "run-fixture",
          cacheWriteTokens: 0,
          billing: "subscription",
          pricingVersion: "v1",
          costUsd: 0.001,
        }),
      ],
      skipDuplicates: true,
    });
    const row = createMany.mock.calls[0]?.[0].data[0];
    expect(row?.callId).toBe("call-fixture");
    expect(row?.meteringRuleVersion).toBeUndefined();
    expect(Number.isInteger(row?.inputTokens)).toBe(true);
    expect(Number.isInteger(row?.outputTokens)).toBe(true);
  });
  it("stores a metering rule revision apart from provider pricing", async () => {
    const createMany = vi.fn(async (_args: { data: Prisma.UsageRecordCreateManyInput[] }) => ({
      count: 1,
    }));
    const prisma = client(createMany);
    await recordUsage(
      prisma,
      {
        type: "usage",
        provider: "fixture",
        model: "test",
        callId: "call-rule",
        inputTokens: 4,
        outputTokens: 1,
        costUsd: 0.25,
        pricingVersion: "provider-catalog-2026",
        meteringRuleVersion: "meter-2026-12",
      },
      { spaceId: "space-fixture", userId: "user-fixture" },
    );
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          callId: "call-rule",
          pricingVersion: "provider-catalog-2026",
          meteringRuleVersion: "meter-2026-12",
          inputTokens: 4,
          outputTokens: 1,
          costUsd: 0.25,
        }),
      ],
      skipDuplicates: true,
    });
    createMany.mockClear();
    await recordUsage(
      prisma,
      {
        type: "usage",
        provider: "fixture",
        model: "test",
        callId: "call-blank",
        inputTokens: 1,
        outputTokens: 1,
        pricingVersion: "provider-catalog-2026",
        meteringRuleVersion: "   ",
      },
      { spaceId: "space-fixture", userId: "user-fixture" },
    );
    expect(createMany.mock.calls[0]?.[0].data[0]?.meteringRuleVersion).toBeUndefined();
    expect(createMany.mock.calls[0]?.[0].data[0]?.pricingVersion).toBe("provider-catalog-2026");
  });
  it("keeps unknown usage null and never invents a foreground run for background work", async () => {
    const createMany = vi.fn(async (_args: { data: Prisma.UsageRecordCreateManyInput[] }) => ({
      count: 1,
    }));
    const prisma = client(createMany);
    await recordUsage(
      prisma,
      { type: "usage", provider: "fixture", model: "test", inputTokens: null, outputTokens: null },
      {
        spaceId: "space-fixture",
        userId: "user-fixture",
        operationKind: "compaction",
        operationId: "job-fixture",
      },
    );
    const data = createMany.mock.calls[0]?.[0].data[0];
    expect(data).toMatchObject({
      operationKind: "compaction",
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      costUsd: null,
    });
    expect(data?.runId).toBeUndefined();
  });
  it("fills in who paid when a later report reconciles a recorded call", async () => {
    const updateMany = vi.fn(
      async (_args: { data: { billing?: string; meteringRuleVersion?: string } }) => ({
        count: 1,
      }),
    );
    const tx = { usageRecord: { createMany: vi.fn(async () => ({ count: 0 })), updateMany } };
    const prisma = {
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx),
    } as unknown as Pick<PrismaClient, "$transaction">;
    const event = {
      type: "usage" as const,
      provider: "fixture",
      model: "test",
      callId: "call-fixture",
      inputTokens: 10,
      outputTokens: 2,
    };
    const attribution = {
      fundingSource: "operator" as const,
      spaceId: "space-fixture",
      userId: "user-fixture",
    };
    await recordUsage(prisma, event, attribution, true);
    await recordUsage(prisma, { ...event, billing: "deployment" }, attribution, true);
    expect(updateMany.mock.calls.map(([args]) => args.data.billing)).toEqual([
      undefined,
      "deployment",
    ]);
    expect(updateMany.mock.calls[0]?.[0].data.meteringRuleVersion).toBeUndefined();
  });
  it("attaches a metering rule revision to the same call when settlement updates it", async () => {
    const updateMany = vi.fn(
      async (_args: {
        where: { callId: string };
        data: { pricingVersion?: string | null; meteringRuleVersion?: string };
      }) => ({ count: 1 }),
    );
    const tx = { usageRecord: { createMany: vi.fn(async () => ({ count: 0 })), updateMany } };
    const prisma = {
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx),
    } as unknown as Pick<PrismaClient, "$transaction">;
    await recordUsage(
      prisma,
      {
        type: "usage",
        provider: "fixture",
        model: "test",
        callId: "call-fixture",
        inputTokens: 10,
        outputTokens: 2,
        pricingVersion: "provider-catalog-2026",
        meteringRuleVersion: "meter-2026-12",
      },
      { fundingSource: "operator", spaceId: "space-fixture", userId: "user-fixture" },
      true,
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        callId: "call-fixture",
        fundingSource: "operator",
        userId: "user-fixture",
        spaceId: "space-fixture",
      },
      data: expect.objectContaining({
        pricingVersion: "provider-catalog-2026",
        meteringRuleVersion: "meter-2026-12",
      }),
    });
  });
  it("records usage whose first transaction lost a deadlock", async () => {
    const createMany = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("deadlock"), { code: "P2034" }))
      .mockResolvedValueOnce({ count: 1 });
    await recordUsage(
      client(createMany),
      { type: "usage", provider: "fixture", model: "test", inputTokens: 1, outputTokens: 1 },
      { spaceId: "space-fixture", userId: "user-fixture", runId: "run-fixture" },
    );
    expect(createMany).toHaveBeenCalledTimes(2);
  });
});

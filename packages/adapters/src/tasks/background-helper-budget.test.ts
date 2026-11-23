import { describe, expect, it, vi } from "vitest";
import type { HelperBudgetStore } from "./background-helper-budget.js";
import {
  helperBudgetLimits,
  helperBudgetRefusal,
  helperDelegationDepth,
  helperUsageTotals,
} from "./background-helper-budget.js";

function store(overrides: Partial<HelperBudgetStore> = {}): HelperBudgetStore {
  return {
    run: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
    usageRecord: {
      aggregate: vi.fn(async () => ({ _sum: { inputTokens: 0, outputTokens: 0, costUsd: 0 } })),
    },
    ...overrides,
  };
}

describe("helper budget limits", () => {
  it("defaults every dimension to a non-zero fuse", () => {
    expect(helperBudgetLimits({})).toEqual({
      depth: 1,
      children: 8,
      tokens: 4_000_000,
      costUsd: 20,
      lifetimeMs: 60 * 60 * 1000,
    });
  });

  it("keeps an explicit 0 as off and rejects malformed values", () => {
    expect(
      helperBudgetLimits({
        MAX_HELPER_DEPTH: "0",
        MAX_HELPER_CHILDREN_PER_RUN: "0",
        MAX_HELPER_TOKENS_PER_PARENT: "0",
        MAX_HELPER_COST_USD_PER_PARENT: "0",
        MAX_HELPER_LIFETIME_MS: "0",
      }),
    ).toEqual({ depth: 0, children: 0, tokens: 0, costUsd: 0, lifetimeMs: 0 });
    expect(helperBudgetLimits({ MAX_HELPER_COST_USD_PER_PARENT: "1.5" }).costUsd).toBe(1.5);
    expect(() => helperBudgetLimits({ MAX_HELPER_DEPTH: "1.5" })).toThrow(/MAX_HELPER_DEPTH/);
    expect(() => helperBudgetLimits({ MAX_HELPER_COST_USD_PER_PARENT: "free" })).toThrow(
      /MAX_HELPER_COST_USD_PER_PARENT/,
    );
  });
});

describe("helper delegation depth", () => {
  it("counts delegation edges above the run", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({ id: "parent", delegatedFromRunId: "root" })
      .mockResolvedValueOnce({ id: "root", delegatedFromRunId: null });
    const depth = await helperDelegationDepth(
      store({ run: { findFirst, findMany: vi.fn(), count: vi.fn() } }),
      {
        delegatedFromRunId: "parent",
      },
    );
    expect(depth).toBe(2);
  });

  it("stops safely when a parent row is gone", async () => {
    const depth = await helperDelegationDepth(store(), { delegatedFromRunId: "missing" });
    expect(depth).toBe(0);
  });
});

describe("helper usage totals", () => {
  it("sums the parent and every delegated run", async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ id: "child" }])
      .mockResolvedValueOnce([{ id: "grandchild" }])
      .mockResolvedValueOnce([]);
    const aggregate = vi.fn(async () => ({
      _sum: { inputTokens: 30, outputTokens: 20, costUsd: 1.25 },
    }));
    const totals = await helperUsageTotals(
      store({
        run: { findFirst: vi.fn(), findMany, count: vi.fn() },
        usageRecord: { aggregate },
      }),
      "root",
    );
    expect(totals).toEqual({ inputTokens: 30, outputTokens: 20, costUsd: 1.25 });
    expect(aggregate).toHaveBeenCalledWith({
      where: { runId: { in: ["root", "child", "grandchild"] } },
      _sum: { inputTokens: true, outputTokens: true, costUsd: true },
    });
  });
});

describe("helper budget refusal", () => {
  const limits = { depth: 1, children: 2, tokens: 100, costUsd: 5, lifetimeMs: 1_000 };
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };

  it("refuses depth first, then children, lifetime, tokens, and cost", () => {
    expect(helperBudgetRefusal(limits, { depth: 1, children: 0, usage })).toBe("depth");
    expect(helperBudgetRefusal(limits, { depth: 0, children: 2, usage })).toBe("children");
    expect(
      helperBudgetRefusal(limits, {
        depth: 0,
        children: 0,
        usage,
        parentStartedAt: new Date(0),
        now: 1_000,
      }),
    ).toBe("lifetime");
    expect(
      helperBudgetRefusal(limits, { depth: 0, children: 0, usage: { ...usage, inputTokens: 100 } }),
    ).toBe("tokens");
    expect(
      helperBudgetRefusal(limits, { depth: 0, children: 0, usage: { ...usage, costUsd: 5 } }),
    ).toBe("cost");
  });

  it("allows a run within every limit and treats 0 as off", () => {
    expect(
      helperBudgetRefusal(limits, {
        depth: 0,
        children: 1,
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.1 },
      }),
    ).toBeUndefined();
    expect(
      helperBudgetRefusal(
        { depth: 0, children: 0, tokens: 0, costUsd: 0, lifetimeMs: 0 },
        {
          depth: 99,
          children: 99,
          usage: { inputTokens: 1e9, outputTokens: 1e9, costUsd: 1e9 },
        },
      ),
    ).toBeUndefined();
  });
});

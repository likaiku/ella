import type { Prisma } from "@ella/db";
import { appendEventInTransaction, recordAuditEventInTransaction } from "@ella/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import { claimEffect, settleEffect } from "../lifecycle/run-effects.js";
import { appendToolCompletionAudit } from "../turn/tool-completion-audit.js";
import { createToolCall } from "./run-tool-call.js";

vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ella/db")>()),
  recordAuditEventInTransaction: vi.fn(async () => {}),
  appendEventInTransaction: vi.fn(async () => ({})),
}));
vi.mock("../lifecycle/run-effects.js", () => ({
  claimEffect: vi.fn(),
  settleEffect: vi.fn(),
  uncertainEffectError: vi.fn(),
}));

const tx = {} as Prisma.TransactionClient;

beforeEach(() => {
  vi.mocked(recordAuditEventInTransaction).mockReset().mockResolvedValue();
  vi.mocked(appendEventInTransaction)
    .mockReset()
    .mockResolvedValue({} as never);
  vi.mocked(claimEffect)
    .mockReset()
    .mockImplementation(async (_deps, _runId, _id, _from, _binding, write) => {
      await write!(tx);
      return true;
    });
  vi.mocked(settleEffect)
    .mockReset()
    .mockImplementation(async (_deps, _id, _from, _result, _status, write) => {
      await write?.(tx);
      return true;
    });
});

function call(effect: { id: string } | null = { id: "effect-1" }, deps: object = {}) {
  const ctx = {
    deps,
    runId: "run-1",
    bot: { id: "bot-1", name: "Helper" },
    run: { spaceId: "space-1" },
    thread: { id: "thread-1" },
    sandboxPolicy: {
      policyVersion: 1,
      providerKind: "fixture-computer",
      providerCapabilityVersion: 2,
      credentials: { mode: "none" },
    },
  } as unknown as RunContext;
  return createToolCall(ctx, {
    name: "shell",
    args: { command: "true" },
    executionId: "call-1",
    observer: undefined,
    connectorCall: { tool: "shell", args: { command: "true" }, executionId: "call-1" },
    effectKey: "effect-key",
    applied: effect ? ({ effect } as never) : undefined,
    approvalBinding: undefined,
    audit: {
      policyVersion: 3,
      manifestVersion: 1,
      requestHash: "request-digest",
      environment: "dedicated",
    },
    nextApprovedTool: undefined,
    bypassApproval: false,
    spend: undefined,
  });
}

function rows() {
  return vi.mocked(recordAuditEventInTransaction).mock.calls.map(([, input]) => input);
}

describe("tool execution lifecycle audit", () => {
  it("records a started stage in the claim transaction", async () => {
    const tool = call();
    await expect(tool.claimOrReturn("intended")).resolves.toBeUndefined();
    expect(rows()).toContainEqual(
      expect.objectContaining({
        action: "tool.started",
        metadata: expect.objectContaining({
          contractVersion: 2,
          stage: "started",
          botId: "bot-1",
          effectKey: "effect-key",
          effectId: "effect-1",
          policyVersion: 3,
          providerCapabilityVersion: 2,
          environment: "dedicated",
          cleanupState: "none",
        }),
      }),
    );
  });

  it.each([
    [{ ok: true }, "tool.completed", "success"],
    [{ error: "failed" }, "tool.failed", "failure"],
  ] as const)("records the measured terminal stage for %j", async (result, action, outcome) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const tool = call();
      await tool.claimOrReturn("intended");
      vi.setSystemTime(1_025);
      await tool.persistEffectResult(result);
      expect(rows()).toContainEqual(
        expect.objectContaining({
          action,
          outcome,
          metadata: expect.objectContaining({ durationMs: 25, cleanupState: "none" }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("records provider-reported cost without copying the tool result into audit metadata", async () => {
    const tool = call();
    await tool.claimOrReturn("intended");
    await expect(
      tool.persistEffectResult({ cost_usd: 0.006, data: { private: "not-for-audit" } }),
    ).resolves.toBe(true);
    expect(rows().at(-1)).toMatchObject({
      action: "tool.completed",
      metadata: expect.objectContaining({ costUsd: 0.006 }),
    });
    expect(JSON.stringify(rows().at(-1))).not.toContain("not-for-audit");
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, "0.01"])(
    "does not record an invalid provider-reported cost %s",
    async (cost) => {
      const tool = call();
      await tool.claimOrReturn("intended");
      await tool.persistEffectResult({ cost_usd: cost });
      expect(rows().at(-1)?.metadata).not.toHaveProperty("costUsd");
    },
  );

  it("refuses execution when the started stage cannot be recorded", async () => {
    vi.mocked(recordAuditEventInTransaction).mockRejectedValueOnce(new Error("audit failed"));
    const result = await call().claimOrReturn("intended");
    expect(result).toMatchObject({ error: expect.stringContaining("audit record") });
  });

  it("records a thrown handler failure with the effect and completion event", async () => {
    const tool = call();
    await tool.claimOrReturn("intended");
    const failure = new Error("send failed with Bearer private-token");

    const written = await tool.fail(failure);

    expect(settleEffect).toHaveBeenCalledWith(
      expect.anything(),
      "effect-1",
      "executing",
      expect.objectContaining({ uncertain: true }),
      "uncertain",
      expect.any(Function),
    );
    expect(written).toBe(true);
    expect(rows().at(-1)).toMatchObject({ action: "tool.failed", outcome: "failure" });
    expect(appendEventInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        type: "agent.tool.completed",
        payload: expect.objectContaining({
          outcome: "error",
          error: "send failed with Bearer [redacted]",
        }),
      }),
    );
    expect(JSON.stringify(rows())).not.toContain("private-token");
  });

  it("turns a terminal persistence exception into an uncertain result after an executed effect", async () => {
    vi.mocked(settleEffect).mockRejectedValueOnce(new Error("audit store unavailable"));
    const tool = call();
    await tool.claimOrReturn("intended");

    await expect(tool.finish({ ok: true })).resolves.toEqual({
      error: expect.stringContaining("outcome is unknown"),
      uncertain: true,
    });
    expect(settleEffect).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      "effect-1",
      "executing",
      expect.objectContaining({ uncertain: true }),
      "uncertain",
      expect.any(Function),
    );
    expect(rows().at(-1)).toMatchObject({ action: "tool.failed", outcome: "failure" });
    expect(appendEventInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        type: "agent.tool.completed",
        payload: expect.objectContaining({ outcome: "error" }),
      }),
    );
  });

  it("settles a connector's unknown write outcome as uncertain instead of completed", async () => {
    const tool = call();
    await tool.claimOrReturn("intended");
    const result = {
      error: "The service may have applied the change.",
      uncertain: true,
      failure: { code: "UNKNOWN_OUTCOME", retryable: false },
    };

    await expect(tool.finish(result, "uncertain")).resolves.toEqual(result);
    expect(settleEffect).toHaveBeenCalledWith(
      expect.anything(),
      "effect-1",
      "executing",
      result,
      "uncertain",
      expect.any(Function),
    );
    expect(rows().at(-1)).toMatchObject({ action: "tool.failed", outcome: "failure" });
  });

  it("does not append a second Run Event for the final completion observer", async () => {
    const events = { append: vi.fn(), notify: vi.fn(async () => {}) };
    vi.mocked(appendEventInTransaction).mockResolvedValueOnce({ seq: 12 } as never);
    const tool = call(null, {
      prisma: {
        $transaction: async (write: (client: Prisma.TransactionClient) => unknown) => write(tx),
      },
      events,
      secrets: [],
    });
    const target = { spaceId: "space-1", threadId: "thread-1", botId: "bot-1", runId: "run-1" };
    const completion = {
      name: "shell",
      executionId: "call-1",
      durationMs: 1,
      result: { ok: true },
    };
    await tool.claimOrReturn("intended");
    await tool.persistEffectResult(completion.result);
    await appendToolCompletionAudit({ events }, target, completion);

    expect(appendEventInTransaction).toHaveBeenCalledOnce();
    expect(events.append).not.toHaveBeenCalled();
    expect(events.notify).toHaveBeenCalledWith("thread-1", 12);
  });

  it("does not append a partial completion event after the lifecycle transaction rolls back", async () => {
    const events = { append: vi.fn(), notify: vi.fn(async () => {}) };
    const tool = call(null, {
      prisma: {
        $transaction: async (write: (client: Prisma.TransactionClient) => unknown) => write(tx),
      },
      events,
      secrets: [],
    });
    vi.mocked(appendEventInTransaction).mockRejectedValueOnce(new Error("event store down"));
    await expect(tool.persistEffectResult({ ok: true })).rejects.toThrow("event store down");
    await appendToolCompletionAudit(
      { events },
      { spaceId: "space-1", threadId: "thread-1", botId: "bot-1", runId: "run-1" },
      { name: "shell", executionId: "call-1", durationMs: 1, error: new Error("event store down") },
    );
    expect(events.append).not.toHaveBeenCalled();
    expect(events.notify).not.toHaveBeenCalled();
  });
});

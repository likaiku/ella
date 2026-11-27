import { RUN_DEADLINE_FAILURE, RunDeadlineExceededError } from "@ella/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { holdRun } from "./run-attempt.js";

function fixture(lifetimeMs = 2_000, ageMs = 1_000) {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const deps = {
    now: () => new Date(),
    runLifetimeTimeoutMs: lifetimeMs,
    secrets: [],
    events: {},
  } as unknown as ExecutorDeps;
  const claim = {
    run: {
      id: "run-1",
      botId: "bot-1",
      threadId: "thread-1",
      createdAt: new Date(now.getTime() - ageMs),
      trigger: "user",
    },
    runId: "run-1",
    workerId: "worker-1",
    fence: 1,
    current: { startedAt: now },
    takeover: { resumeCheckpoint: null, heldForTakeover: false, takeoverResume: null },
    computerLease: null,
    attempt: { id: "attempt-1" },
    executionStartedAt: now,
    helperConversationThreadId: undefined,
  } as unknown as Parameters<typeof holdRun>[1];
  return holdRun(deps, claim);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("attempt run deadline", () => {
  it("aborts only the main run controller at the remaining lifetime and can be disposed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const hold = fixture();
    const main = new AbortController();
    const runtime = new AbortController();
    const pause = new AbortController();
    hold.abort.controller = main;
    vi.advanceTimersByTime(999);
    expect(main.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(main.signal.aborted).toBe(true);
    expect(main.signal.reason).toBeInstanceOf(RunDeadlineExceededError);
    expect((main.signal.reason as Error).message).toBe(RUN_DEADLINE_FAILURE.userSummary);
    expect(runtime.signal.aborted).toBe(false);
    expect(pause.signal.aborted).toBe(false);
    hold.stopHeartbeatAfterCompletion();
    hold.disposeDeadline();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a thirty-day lifetime intact across timer chunks", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const day = 24 * 60 * 60 * 1_000;
    const hold = fixture(30 * day, 0);
    const main = new AbortController();
    hold.abort.controller = main;

    vi.advanceTimersByTime(29 * day);
    expect(main.signal.aborted).toBe(false);
    vi.advanceTimersByTime(day);
    expect(main.signal.aborted).toBe(true);
    expect(main.signal.reason).toBeInstanceOf(RunDeadlineExceededError);
    hold.stopHeartbeatAfterCompletion();
    hold.disposeDeadline();
  });

  it("does not abort after its per-attempt timer is disposed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const hold = fixture();
    const main = new AbortController();
    hold.abort.controller = main;
    hold.disposeDeadline();
    hold.stopHeartbeatAfterCompletion();
    vi.advanceTimersByTime(2_000);
    expect(main.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

import type { RunEvent, RunState } from "@ella/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectRunView } from "./run-view.js";

const now = "2026-11-01T10:00:00.000Z";
const future = "2026-11-01T11:00:00.000Z";
const past = "2026-11-01T09:00:00.000Z";

function event(
  sequence: number,
  type: RunEvent["type"],
  payload: Record<string, unknown>,
): RunEvent {
  return {
    id: `event-${sequence}`,
    runId: "run-1",
    sequence,
    type,
    version: 1,
    timestamp: now,
    payload,
  };
}

function project(
  status: Parameters<typeof projectRunView>[0]["status"],
  events: RunEvent[] = [],
  children: Parameters<typeof projectRunView>[2] = [],
  wakeAt: Date | string | null = null,
) {
  return projectRunView({ id: "run-1", status, wakeAt }, events, children);
}

describe("projectRunView", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[Parameters<typeof projectRunView>[0]["status"], RunState]>([
    ["queued", "queued"],
    ["leased", "leased"],
    ["running", "running"],
    ["waiting_input", "waiting_input"],
    ["waiting_takeover", "waiting_takeover"],
    ["completed", "succeeded"],
    ["cancelled", "cancelled"],
  ])("projects persisted %s without guessing from prose", (status, state) => {
    expect(project(status)).toMatchObject({ persistedStatus: status, state, phase: null });
  });

  it("keeps a persisted takeover wait visible despite an older pause marker", () => {
    expect(
      project("waiting_takeover", [
        event(1, "run.paused", { generation: 1, reasonCode: "user_paused" }),
      ]),
    ).toMatchObject({ state: "waiting_takeover" });
  });

  it("projects leased planning and groups execution phases as running", () => {
    expect(project("leased", [event(1, "run.phase.changed", { phase: "planning" })])).toMatchObject(
      {
        state: "planning",
        phase: "planning",
      },
    );
    for (const phase of ["model", "tool", "finalize"]) {
      expect(project("running", [event(1, "run.phase.changed", { phase })])).toMatchObject({
        state: "running",
        phase,
      });
    }
  });

  it("distinguishes approval from an ordinary input wait", () => {
    expect(
      project("waiting_input", [event(1, "run.phase.changed", { phase: "approval" })]),
    ).toMatchObject({ state: "waiting_approval", phase: "approval" });
    expect(
      project("waiting_input", [event(1, "run.phase.changed", { phase: "model" })]),
    ).toMatchObject({ state: "waiting_input", phase: "model" });
  });

  it("projects an explicit child wait while persisted status is waiting for input", () => {
    expect(
      project(
        "waiting_input",
        [event(1, "run.phase.changed", { phase: "waiting_children" })],
        [
          {
            id: "child-1",
            threadId: "thread-child",
            status: "running",
            createdAt: now,
            completedAt: null,
          },
        ],
      ),
    ).toMatchObject({ state: "waiting_child_runs", phase: "waiting_children" });
  });

  it("does not let a stale pause override a persisted active run", () => {
    const paused = event(1, "run.paused", { generation: 1, reasonCode: "user_paused" });
    expect(project("running", [paused])).toMatchObject({ state: "running" });
    expect(project("leased", [paused])).toMatchObject({ state: "leased" });
    expect(project("queued", [paused])).toMatchObject({ state: "queued" });
  });

  it("uses the latest pause/resume marker rather than an old pause", () => {
    const paused = event(1, "run.paused", { generation: 1, reasonCode: "user_paused" });
    const resumed = event(2, "run.resumed", { generation: 2, reasonCode: "user_resumed" });
    expect(project("waiting_input", [paused])).toMatchObject({ state: "paused" });
    expect(project("waiting_input", [paused, resumed])).toMatchObject({ state: "waiting_input" });
    expect(
      project("waiting_input", [
        event(3, "run.paused", { generation: 3, reasonCode: "user_paused" }),
        resumed,
      ]),
    ).toMatchObject({ state: "paused" });
  });

  it("uses event order between a pause and a later approval or child-wait phase", () => {
    const paused = event(1, "run.paused", { generation: 1, reasonCode: "user_paused" });
    const approval = event(2, "run.phase.changed", { phase: "approval" });
    expect(project("waiting_input", [paused, approval])).toMatchObject({
      state: "waiting_approval",
    });
    expect(
      project("waiting_input", [
        approval,
        event(3, "run.paused", { generation: 2, reasonCode: "user_paused" }),
      ]),
    ).toMatchObject({ state: "paused" });
    expect(
      project(
        "waiting_input",
        [paused, event(2, "run.phase.changed", { phase: "waiting_children" })],
        [
          {
            id: "child-1",
            threadId: "thread-child",
            status: "running",
            createdAt: now,
            completedAt: null,
          },
        ],
      ),
    ).toMatchObject({ state: "waiting_child_runs" });
  });

  it("waits for children only while the explicit marker has an active child", () => {
    const waiting = event(1, "run.phase.changed", { phase: "waiting_children" });
    const active = {
      id: "child-1",
      threadId: "thread-child",
      status: "running" as const,
      createdAt: now,
      completedAt: null,
    };
    const finished = { ...active, status: "completed" as const, completedAt: now };
    expect(project("running", [waiting], [active])).toMatchObject({
      state: "waiting_child_runs",
      phase: "waiting_children",
    });
    expect(project("running", [waiting], [finished])).toMatchObject({ state: "running" });
    expect(project("running", [waiting], [])).toMatchObject({ state: "running" });
    expect(project("running", [], [active])).toMatchObject({ state: "running" });
  });

  it("clears a child-wait marker when a later explicit phase arrives", () => {
    expect(
      project("running", [
        event(1, "run.phase.changed", { phase: "waiting_children" }),
        event(2, "run.phase.changed", { phase: "finalize" }),
      ]),
    ).toMatchObject({ state: "running", phase: "finalize" });
  });

  it("returns structured failure and classifies only an explicit timeout kind", () => {
    const failure = {
      code: "deadline_exceeded",
      kind: "timeout" as const,
      retryable: true,
      userSummary: "Timed out.",
    };
    expect(project("failed", [event(1, "run.failed", failure)])).toMatchObject({
      state: "timed_out",
      failure,
    });
    expect(
      project("failed", [
        event(1, "run.failed", {
          ...failure,
          kind: "model",
          userSummary: "Timeout mentioned in prose",
        }),
      ]),
    ).toMatchObject({ state: "failed" });
    expect(project("failed")).toMatchObject({ state: "failed", failure: null });
  });

  it.each<["completed" | "cancelled", RunState]>([
    ["completed", "succeeded"],
    ["cancelled", "cancelled"],
  ])("keeps persisted %s terminal over stale events", (status, state) => {
    expect(
      project(status, [
        event(1, "run.phase.changed", { phase: "planning" }),
        event(2, "run.failed", { code: "old", kind: "model", retryable: true, userSummary: "Old" }),
        event(3, "run.retry.scheduled", {
          attempt: 2,
          retryAt: future,
          reasonCode: "provider_busy",
        }),
      ]),
    ).toMatchObject({ persistedStatus: status, state, phase: null, retryAt: null, failure: null });
  });

  it("ignores stale retries even when failed has a future wakeAt", () => {
    expect(
      project(
        "failed",
        [
          event(1, "run.retry.scheduled", {
            attempt: 2,
            retryAt: past,
            reasonCode: "provider_busy",
          }),
        ],
        [],
        future,
      ),
    ).toMatchObject({ state: "failed", retryAt: null });
  });

  it("projects an explicit future retry after the failure and preserves its schedule", () => {
    expect(
      project(
        "failed",
        [
          event(1, "run.failed", {
            code: "busy",
            kind: "rate",
            retryable: true,
            userSummary: "Busy.",
          }),
          event(2, "run.retry.scheduled", {
            attempt: 2,
            retryAt: future,
            reasonCode: "provider_busy",
          }),
        ],
        [],
        new Date(future),
      ),
    ).toMatchObject({ state: "retrying", retryAt: future });
  });

  it("does not infer a retry from wakeAt without a retry event", () => {
    expect(project("failed", [], [], future)).toMatchObject({ state: "failed", retryAt: null });
  });

  it("requires the retry event to match the persisted wakeAt", () => {
    expect(
      project(
        "failed",
        [
          event(1, "run.failed", {
            code: "busy",
            kind: "rate",
            retryable: true,
            userSummary: "Busy.",
          }),
          event(2, "run.retry.scheduled", {
            attempt: 2,
            retryAt: future,
            reasonCode: "provider_busy",
          }),
        ],
        [],
        past,
      ),
    ).toMatchObject({ state: "failed", retryAt: null });
  });

  it("does not let a retry event older than the terminal failure win", () => {
    expect(
      project(
        "failed",
        [
          event(1, "run.retry.scheduled", {
            attempt: 2,
            retryAt: future,
            reasonCode: "provider_busy",
          }),
          event(2, "run.failed", {
            code: "fatal",
            kind: "model",
            retryable: false,
            userSummary: "Failed.",
          }),
        ],
        [],
        future,
      ),
    ).toMatchObject({ state: "failed", retryAt: null });
  });

  it("uses event sequence rather than input order", () => {
    expect(
      project("waiting_input", [
        event(2, "run.resumed", { generation: 2, reasonCode: "user_resumed" }),
        event(1, "run.paused", { generation: 1, reasonCode: "user_paused" }),
      ]),
    ).toMatchObject({ state: "waiting_input" });
  });
});

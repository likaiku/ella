import type { RunFailurePayload } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  RUN_DEADLINE_FAILURE,
  RunDeadlineExceededError,
  runDeadlineInstantMs,
  runDeadlineRemainingMs,
} from "./run-deadline.js";

describe("run deadline", () => {
  it("measures only from creation and exposes a fixed, safe timeout failure", () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    const now = new Date("2026-01-01T01:00:00.000Z");
    expect(runDeadlineRemainingMs(createdAt, 90_000, now)).toBe(
      createdAt.getTime() + 90_000 - now.getTime(),
    );
    expect(runDeadlineRemainingMs(now, 90_000, now)).toBe(90_000);
    expect(runDeadlineRemainingMs(undefined, 90_000, now)).toBeUndefined();
    const error = new RunDeadlineExceededError(createdAt);
    expect(error.name).toBe("RunDeadlineExceededError");
    expect(error.message).toBe("This run took too long. Try again.");
    expect(error.deadlineAt).toBe(createdAt);
    const failure: RunFailurePayload = RUN_DEADLINE_FAILURE;
    expect(failure).toEqual({
      code: "run_deadline_exceeded",
      kind: "timeout",
      retryable: true,
      userSummary: "This run took too long. Try again.",
    });
  });

  it("lets an explicit deadline shorten the product lifetime and never extend it", () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    const now = new Date("2026-01-01T00:00:01.000Z");
    const earlier = new Date(createdAt.getTime() + 30_000);
    const later = new Date(createdAt.getTime() + 120_000);
    expect(runDeadlineInstantMs(createdAt, 90_000, null)).toBe(createdAt.getTime() + 90_000);
    expect(runDeadlineInstantMs(createdAt, 90_000, earlier)).toBe(earlier.getTime());
    expect(runDeadlineInstantMs(createdAt, 90_000, later)).toBe(createdAt.getTime() + 90_000);
    expect(runDeadlineRemainingMs(createdAt, 90_000, now, earlier)).toBe(
      earlier.getTime() - now.getTime(),
    );
    expect(runDeadlineRemainingMs(createdAt, 90_000, now)).toBe(
      createdAt.getTime() + 90_000 - now.getTime(),
    );
    expect(
      runDeadlineRemainingMs(createdAt, 90_000, new Date(createdAt.getTime()), createdAt),
    ).toBe(0);
  });
});

import type { RunFailurePayload } from "@ella/contracts";

/** The one safe failure clients receive when the immutable product lifetime ends. */
export const RUN_DEADLINE_FAILURE: RunFailurePayload = {
  code: "run_deadline_exceeded",
  kind: "timeout",
  retryable: true,
  userSummary: "This run took too long. Try again.",
};

/** Distinguishes a product deadline from provider, setup, database and lease failures. */
export class RunDeadlineExceededError extends Error {
  constructor(readonly deadlineAt: Date) {
    super(RUN_DEADLINE_FAILURE.userSummary);
    this.name = "RunDeadlineExceededError";
  }
}

/** Negative means expired. Missing dates are confined to incomplete test stand-ins. */
export function runDeadlineRemainingMs(
  createdAt: Date | undefined,
  lifetimeMs: number,
  now: Date,
): number | undefined {
  const created = createdAt?.getTime();
  return created !== undefined && Number.isFinite(created)
    ? created + lifetimeMs - now.getTime()
    : undefined;
}

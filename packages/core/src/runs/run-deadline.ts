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

/**
 * Product lifetime from creation. An explicit earlier deadline can only shorten it.
 * A missing deadline leaves the product lifetime unchanged.
 */
export function runDeadlineInstantMs(
  createdAt: Date | undefined,
  lifetimeMs: number,
  earlierDeadlineAt?: Date | null,
): number | undefined {
  const created = createdAt?.getTime();
  if (created === undefined || !Number.isFinite(created)) return undefined;
  const product = created + lifetimeMs;
  const earlier = earlierDeadlineAt?.getTime();
  if (earlier === undefined || !Number.isFinite(earlier)) return product;
  return Math.min(product, earlier);
}

/** Negative means expired. Missing dates are confined to incomplete test stand-ins. */
export function runDeadlineRemainingMs(
  createdAt: Date | undefined,
  lifetimeMs: number,
  now: Date,
  earlierDeadlineAt?: Date | null,
): number | undefined {
  const deadline = runDeadlineInstantMs(createdAt, lifetimeMs, earlierDeadlineAt);
  return deadline === undefined ? undefined : deadline - now.getTime();
}

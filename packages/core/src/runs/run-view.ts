import type {
  RunChildSummary,
  RunEvent,
  RunFailure,
  RunPhase,
  RunState,
  RunStatus,
  RunView,
} from "@ella/contracts";
import { isActive } from "./run-state.js";

export interface PersistedRunView {
  id: string;
  status: RunStatus;
  wakeAt: Date | string | null;
}

function iso(value: Date | string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function latest<T extends RunEvent>(
  events: readonly T[],
  predicate: (event: T) => boolean,
): T | undefined {
  let found: T | undefined;
  for (const event of events) {
    if (predicate(event) && (!found || event.sequence > found.sequence)) found = event;
  }
  return found;
}

function failureOf(event: RunEvent | undefined): RunFailure | null {
  if (event?.type !== "run.failed") return null;
  const summary = event.payload.userSummary;
  if (typeof summary !== "string" || summary.length === 0) return null;
  return {
    ...(typeof event.payload.code === "string" ? { code: event.payload.code } : {}),
    ...(typeof event.payload.kind === "string"
      ? { kind: event.payload.kind as RunFailure["kind"] }
      : {}),
    ...(typeof event.payload.retryable === "boolean" ? { retryable: event.payload.retryable } : {}),
    userSummary: summary,
  };
}

/** Pure UI projection; persisted status remains the recovery and authorization fact. */
export function projectRunView(
  persistedRun: PersistedRunView,
  durableRunEvents: readonly RunEvent[],
  childSummaries: readonly RunChildSummary[],
): RunView {
  const children = [...childSummaries];
  const terminal = persistedRun.status === "completed" || persistedRun.status === "cancelled";
  if (terminal) {
    return {
      runId: persistedRun.id,
      persistedStatus: persistedRun.status,
      state: persistedRun.status === "completed" ? "succeeded" : "cancelled",
      phase: null,
      retryAt: null,
      failure: null,
      children,
    };
  }

  const failedEvent = latest(durableRunEvents, (event) => event.type === "run.failed");
  const failure = failureOf(failedEvent);
  if (persistedRun.status === "failed") {
    const retry = latest(durableRunEvents, (event) => event.type === "run.retry.scheduled");
    const retryAt = retry ? iso(retry.payload.retryAt as string) : null;
    const wakeAt = iso(persistedRun.wakeAt ?? "");
    const afterFailure =
      retry !== undefined && (!failedEvent || retry.sequence > failedEvent.sequence);
    if (
      retry &&
      retryAt !== null &&
      wakeAt === retryAt &&
      new Date(retryAt).getTime() > Date.now() &&
      afterFailure
    ) {
      return {
        runId: persistedRun.id,
        persistedStatus: persistedRun.status,
        state: "retrying",
        phase: null,
        retryAt,
        failure,
        children,
      };
    }
    return {
      runId: persistedRun.id,
      persistedStatus: persistedRun.status,
      state: failure?.kind === "timeout" ? "timed_out" : "failed",
      phase: null,
      retryAt: null,
      failure,
      children,
    };
  }

  const phaseEvent = latest(durableRunEvents, (event) => event.type === "run.phase.changed");
  const phase = (phaseEvent?.payload.phase as RunPhase | undefined) ?? null;
  const paused = latest(
    durableRunEvents,
    (event) => event.type === "run.paused" || event.type === "run.resumed",
  );
  let state: RunState;
  if (persistedRun.status === "waiting_takeover") {
    state = "waiting_takeover";
  } else if (
    persistedRun.status === "waiting_input" &&
    paused?.type === "run.paused" &&
    (!phaseEvent || paused.sequence > phaseEvent.sequence)
  ) {
    state = "paused";
  } else if (
    phase === "waiting_children" &&
    childSummaries.some((child) => isActive(child.status))
  ) {
    state = "waiting_child_runs";
  } else if (persistedRun.status === "waiting_input") {
    state = phase === "approval" ? "waiting_approval" : "waiting_input";
  } else if (phase === "waiting_children") {
    state = persistedRun.status === "leased" ? "leased" : "running";
  } else if (persistedRun.status === "leased") {
    state = phase === "planning" ? "planning" : "leased";
  } else if (persistedRun.status === "running") {
    state = phase === "planning" ? "planning" : "running";
  } else {
    state = "queued";
  }
  return {
    runId: persistedRun.id,
    persistedStatus: persistedRun.status,
    state,
    phase,
    retryAt: null,
    failure: null,
    children,
  };
}

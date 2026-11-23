import type { AgentRuntimeEvent } from "@ella/adapter-kit";

/** One run this process is executing, aborted by id. */
export interface ActiveRun {
  controller: AbortController;
  work: Promise<void>;
}

const running = new Map<string, ActiveRun>();

export function activeRun(runId: string): ActiveRun | undefined {
  return running.get(runId);
}

export function registerActiveRun(runId: string, active: ActiveRun): void {
  running.set(runId, active);
}

export function unregisterActiveRun(runId: string, active: ActiveRun): void {
  // A newer run with the same id has already replaced this one; leave it alone.
  if (running.get(runId) === active) running.delete(runId);
}

/**
 * Hands back an iterator that aborts the run as soon as the consumer stops reading: an async
 * generator queues `return()` behind a pending `next()`, so a quiet model request would otherwise
 * keep the run alive.
 */
export function abortableRunEvents(
  controller: AbortController,
  events: AsyncGenerator<AgentRuntimeEvent, void>,
): AsyncIterableIterator<AgentRuntimeEvent> {
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    next: () => events.next(),
    return: () => {
      controller.abort();
      return events.return(undefined);
    },
    throw: (error) => {
      controller.abort();
      return events.throw(error);
    },
  };
}

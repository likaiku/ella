import type { Logger } from "@ella/logging";
import { bestEffort } from "@ella/logging";
import { settleWithTimeout } from "../messaging/team-chat-startup.js";

// A stop that hands runs back is allowed 30 seconds before the process is killed.
const REQUEST_DRAIN_MS = 20_000;

/**
 * Everything a stop releases, handed over once at startup so the shutdown order lives in one
 * place instead of inside the composition root.
 */
export interface LifecycleDependencies {
  /** Set by `createApp` before the app is returned; `end()` is called on a stop that hands runs back. */
  runDrain: { end: () => void };
  /** Aborting it ends run claims and in-flight boot waits at once. */
  shutdown: AbortController;
  runs?: { stop: () => Promise<unknown> | undefined };
  messagingRuntime?: {
    stopReceiving: () => Promise<unknown>;
    stop: () => Promise<unknown>;
  };
  inFlight: { settled: () => Promise<unknown> };
  auth: { disposeOidcDiscovery: () => void };
  userDeviceHub?: { close: () => Promise<unknown> };
  oauthLogins: { abortAll: () => Promise<unknown> };
  stopReferralEmails?: () => Promise<unknown>;
  stopHomeRetention?: () => Promise<unknown>;
  stopOrganizationDeletions: () => Promise<unknown>;
  reconciler?: { stop: () => Promise<unknown> };
  oauthTokenUpgrade: Promise<unknown>;
  mcpArgsMove: Promise<unknown>;
  botEmail?: { drain?: () => Promise<unknown> };
  email?: { drain?: () => Promise<unknown> };
  jobs: { close: () => Promise<unknown> };
  egressProxy?: { close: () => Promise<unknown> };
  secrets: { close: () => Promise<unknown> };
  realtime: { close: () => Promise<unknown> };
  mcp: { close: () => Promise<unknown> };
  installed: { close: () => Promise<unknown> };
  prisma: { $disconnect: () => Promise<unknown> };
  pool?: { end: () => Promise<unknown> };
  jobPool?: { end: () => Promise<unknown> };
  analytics?: { flush: () => Promise<unknown> };
  logger: Pick<Logger, "flush">;
}

export interface StopOptions {
  letRunsFinish?: boolean;
  connectionsClosed?: Promise<void>;
}

/** One thing startup created, released newest first when a later step fails. */
export interface StartedResource {
  name: string;
  close: () => Promise<unknown> | unknown;
}

/**
 * Releases what startup already created when a later step fails: newest first, so a connection
 * is never closed before the work that uses it, and one failure does not hide the others.
 */
export async function releaseStarted(
  started: StartedResource[],
  logger: Pick<Logger, "warn">,
): Promise<void> {
  for (const resource of [...started].reverse()) {
    try {
      await resource.close();
    } catch (error) {
      logger.warn(`release ${resource.name} after a failed startup`, { error });
    }
  }
}

/**
 * Builds the `stop` returned by `createApp`. Repeated calls share one teardown; the first call
 * without `letRunsFinish` ends the drain at once, so a later stop never waits for runs.
 */
export function createLifecycle(
  deps: LifecycleDependencies,
): (options?: StopOptions) => Promise<void> {
  let stopped: Promise<void> | undefined;
  return (options = {}) => {
    if (!options.letRunsFinish) deps.runDrain.end();
    stopped ??= (async () => {
      // Abort in-flight continueRun boot waits before draining jobs so stop() cannot sit
      // on waitForComputerReady for the full boot-wait window during shared Postgres journeys.
      // It also ends run claims at once, while ordinary requests still finish.
      deps.shutdown.abort();
      // Aborted runs hand themselves back while realtime is still open to announce them.
      const runsStopped = deps.runs?.stop();
      // The next release polls for chat messages now; replies from turns still running send.
      await deps.messagingRuntime?.stopReceiving();
      await options.connectionsClosed;
      // Handlers still running would otherwise query the pool after it ends.
      const requestsSettled = settleWithTimeout(deps.inFlight.settled(), REQUEST_DRAIN_MS);
      deps.auth.disposeOidcDiscovery();
      await deps.userDeviceHub?.close();
      await deps.oauthLogins.abortAll();
      await deps.stopReferralEmails?.();
      await deps.stopHomeRetention?.();
      await deps.stopOrganizationDeletions();
      await deps.reconciler?.stop();
      await deps.oauthTokenUpgrade;
      await deps.mcpArgsMove;
      await runsStopped;
      await deps.messagingRuntime?.stop();
      await requestsSettled;
      await deps.botEmail?.drain?.();
      await deps.email?.drain?.();
      await deps.jobs.close();
      await deps.egressProxy?.close();
      await deps.secrets.close();
      await deps.realtime.close();
      await deps.mcp.close();
      await deps.installed.close();
      await bestEffort("disconnect database client", deps.prisma.$disconnect());
      await bestEffort("close database pool", deps.pool?.end());
      await bestEffort("close job database pool", deps.jobPool?.end());
      await deps.analytics?.flush();
      await deps.logger.flush({ timeoutMs: 2_000 });
    })();
    return stopped;
  };
}

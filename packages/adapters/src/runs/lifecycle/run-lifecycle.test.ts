import {
  runContinueJob,
  SandboxDamagedError,
  SandboxDiskTooLargeError,
  SandboxUnavailableError,
  SandboxUnresponsiveError,
} from "@ella/adapter-kit";
import {
  COMPUTER_DAMAGED_ERROR,
  COMPUTER_RECOVERY_REQUIRED_ERROR,
  COMPUTER_START_FAILED_ERROR,
} from "@ella/contracts";
import { MODEL_CONTEXT_TOO_SMALL_ERROR, normalizeRunError, RUN_DEADLINE_FAILURE } from "@ella/core";
import { databaseOutage } from "@ella/db";
import type { TestSink } from "@ella/logging";
import { createLogger, createTestSink, installLogger } from "@ella/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComputerBusyError,
  ComputerRecoveryRequiredError,
  releaseRunComputerExecutionLease,
} from "../../computers/computer-lifecycle.js";
import { VaultKeyUnavailableError } from "../../secrets/bot-secrets.js";
import { returnHelperOutcome } from "../../tasks/background-helpers.js";
import { RunComputerFailedError } from "../assembly/run-computer.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import {
  claimRun,
  failRunBeforeTurn,
  finishRunAttempt,
  PausedTurnToolsUnavailableError,
  RUN_SETUP_FAILURE_REASON_MAX,
  requeueComputerRun,
  retryRunSetup,
  startNextWaitingRun,
  writeComputerRunRequeue,
} from "./run-lifecycle.js";
import { notifyRun } from "./run-notifications.js";

vi.mock("./run-notifications.js", () => ({ notifyRun: vi.fn(async () => undefined) }));
vi.mock("../../tasks/background-helpers.js", () => ({
  returnHelperOutcome: vi.fn(async () => undefined),
}));
vi.mock("../../computers/computer-lifecycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../computers/computer-lifecycle.js")>();
  return { ...actual, releaseRunComputerExecutionLease: vi.fn(async () => true) };
});

function deps(next: { id: string } | null) {
  const findFirst = vi.fn(async () => next);
  const enqueue = vi.fn(async () => undefined);
  return {
    deps: { prisma: { run: { findFirst } }, jobs: { enqueue } } as unknown as ExecutorDeps,
    findFirst,
    enqueue,
  };
}

describe("claiming a run", () => {
  it("locks the thread before the bot", async () => {
    const queries: string[] = [];
    const deps = {
      prisma: {
        $transaction: vi.fn(async (callback: (client: unknown) => unknown) =>
          callback({
            $queryRaw: vi.fn(async (query: TemplateStringsArray | { sql: string }) => {
              if (!Array.isArray(query)) return [{ id: "space-1" }];
              const sql = query.join("");
              queries.push(sql);
              return [{ id: "locked-1" }];
            }),
            space: { findUnique: vi.fn(async () => ({ deletingAt: null })) },
            run: { updateMany: vi.fn(async () => ({ count: 0 })) },
          }),
        ),
      },
    } as unknown as ExecutorDeps;

    await expect(
      claimRun(
        deps,
        {
          id: "run-1",
          threadId: "thread-1",
          spaceId: "space-1",
          botId: "bot-1",
          trigger: "user",
          status: "queued",
          checkpoint: null,
          leaseFence: 0,
          startedAt: null,
          createdAt: new Date(),
        },
        "worker-1",
      ),
    ).resolves.toBeUndefined();
    expect(queries).toEqual([
      expect.stringContaining("FROM threads"),
      expect.stringContaining("FROM bots"),
    ]);
  });

  it("does not claim a stale snapshot after a pause request commits", async () => {
    const updateMany = vi.fn(async ({ where }: { where: { pausedAt?: unknown } }) => ({
      count: where.pausedAt === null ? 0 : 1,
    }));
    const deps = {
      prisma: {
        $transaction: vi.fn(async (callback: (client: unknown) => unknown) =>
          callback({
            $queryRaw: vi.fn(async () => [{ id: "bot-1" }]),
            space: { findUnique: vi.fn(async () => ({ deletingAt: null })) },
            run: { updateMany },
          }),
        ),
        run: {
          updateMany,
          findUniqueOrThrow: vi.fn(async () => ({ status: "leased" })),
        },
      },
    } as unknown as ExecutorDeps;
    const snapshot = {
      id: "run-1",
      threadId: "thread-1",
      spaceId: "space-1",
      botId: "bot-1",
      trigger: "user",
      status: "running",
      checkpoint: null,
      leaseFence: 1,
      startedAt: new Date(),
      createdAt: new Date(),
    };

    expect(await claimRun(deps, snapshot, "worker-2")).toBeUndefined();
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ pausedAt: null }) }),
    );
  });

  it("does not claim a stale snapshot after its bot is archived", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const deps = {
      prisma: {
        $transaction: vi.fn(async (callback: (client: unknown) => unknown) =>
          callback({
            $queryRaw: vi.fn(async () => []),
            space: { findUnique: vi.fn(async () => ({ deletingAt: null })) },
            run: { updateMany },
          }),
        ),
        run: {
          updateMany,
          findUniqueOrThrow: vi.fn(async () => ({ status: "leased" })),
        },
      },
    } as unknown as ExecutorDeps;
    const snapshot = {
      id: "run-1",
      threadId: "thread-1",
      spaceId: "space-1",
      botId: "bot-1",
      trigger: "user",
      status: "queued",
      checkpoint: null,
      leaseFence: 1,
      startedAt: null,
      createdAt: new Date(),
    };

    expect(await claimRun(deps, snapshot, "worker-2")).toBeUndefined();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("finishing an attempt", () => {
  it("does not wake later runs while cancellation cleanup still owns the computer", async () => {
    vi.mocked(releaseRunComputerExecutionLease).mockResolvedValueOnce(false);
    const waiting = deps({ id: "computer-waiting" });
    const enqueue = vi.fn(async () => undefined);
    const executor = {
      ...waiting.deps,
      prisma: {
        run: {
          findUnique: vi.fn(async () => ({ status: "cancelled", leaseOwner: "worker-1" })),
          findFirst: waiting.findFirst,
          findMany: vi.fn(async () => [{ id: "chat-waiting" }]),
        },
        attempt: { updateMany: vi.fn(async () => ({ count: 1 })) },
      },
      sandbox: {},
      jobs: { enqueue },
    } as unknown as ExecutorDeps;

    await finishRunAttempt(
      executor,
      { id: "run-1", botId: "bot-1", threadId: "thread-1" },
      { id: "attempt-1", workerId: "worker-1", fence: 1 },
      {
        lease: {
          valid: true,
          completed: false,
          lastCheckAt: 0,
          retainComputer: false,
          renewedAt: Date.now(),
          handedBack: false,
        },
        computerUse: { reason: "none", tool: undefined, screenRelease: undefined },
        computerLease: { computerId: "computer-1", botId: "bot-1", runId: "run-1", fence: 1 },
      },
      { endRunConnectorState: vi.fn(), settleHelpers: vi.fn(async () => undefined) },
    );

    expect(enqueue).not.toHaveBeenCalled();
  });

  it("does not wake chat waiters while retained computer cleanup is pending", async () => {
    const waiting = deps({ id: "computer-waiting" });
    const enqueue = vi.fn(async () => undefined);
    const executor = {
      ...waiting.deps,
      prisma: {
        run: {
          findUnique: vi.fn(async () => ({ status: "failed", leaseOwner: "worker-1" })),
          findFirst: waiting.findFirst,
          findMany: vi.fn(async () => [{ id: "chat-waiting" }]),
        },
        attempt: { updateMany: vi.fn(async () => ({ count: 1 })) },
      },
      sandbox: {},
      jobs: { enqueue },
    } as unknown as ExecutorDeps;

    await finishRunAttempt(
      executor,
      { id: "run-1", botId: "bot-1", threadId: "thread-1" },
      { id: "attempt-1", workerId: "worker-1", fence: 1 },
      {
        lease: {
          valid: true,
          completed: false,
          lastCheckAt: 0,
          retainComputer: true,
          renewedAt: Date.now(),
          handedBack: false,
        },
        computerUse: { reason: "none", tool: undefined, screenRelease: undefined },
        computerLease: { computerId: "computer-1", botId: "bot-1", runId: "run-1", fence: 1 },
      },
      { endRunConnectorState: vi.fn(), settleHelpers: vi.fn(async () => undefined) },
    );

    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("starting the next run waiting for a bot's computer", () => {
  it("starts the oldest other due run of the bot, leaving failure backoff alone", async () => {
    vi.useFakeTimers({ now: new Date("2026-10-28T12:00:00Z") });
    try {
      const f = deps({ id: "waiting" });
      await startNextWaitingRun(f.deps, "bot", "finished");
      expect(f.findFirst).toHaveBeenCalledWith({
        where: {
          botId: "bot",
          status: "queued",
          id: { not: "finished" },
          OR: [{ wakeAt: null }, { wakeAt: { lte: new Date("2026-10-28T12:00:00Z") } }],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      expect(f.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob("waiting"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing when no run is waiting", async () => {
    const f = deps(null);
    await startNextWaitingRun(f.deps, "bot", "finished");
    expect(f.enqueue).not.toHaveBeenCalled();
  });
});

describe("parking a run until its bot's computer is released", () => {
  function parking() {
    // The first write is for a run whose takeover was already answered; none here.
    const updateMany = vi.fn(async () => ({ count: 1 })).mockResolvedValueOnce({ count: 0 });
    const enqueue = vi.fn(async () => undefined);
    return {
      deps: { prisma: { run: { updateMany } }, jobs: { enqueue } } as unknown as ExecutorDeps,
      updateMany,
      enqueue,
    };
  }

  it("clears a pending pause when setup failure parks the run for another attempt", async () => {
    const queued = parking();
    await writeComputerRunRequeue(queued.deps, "run", "worker", 3, null);
    expect(queued.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "queued", pausedAt: null }),
      }),
    );
  });

  it("leaves the run due for the release, and a takeover wait for its person", async () => {
    const now = new Date("2026-11-01T12:00:00Z");
    vi.useFakeTimers({ now });
    try {
      const queued = parking();
      await requeueComputerRun(queued.deps, "run", "worker", 3, null, false, true);
      expect(queued.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "queued", wakeAt: now }),
        }),
      );
      expect(queued.enqueue).not.toHaveBeenCalled();

      const held = parking();
      await requeueComputerRun(held.deps, "run", "worker", 3, null, true, true);
      expect(held.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "waiting_takeover", wakeAt: null }),
        }),
      );
      expect(held.enqueue).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("failing a run before its turn", () => {
  it("records a strict retry decision only for classified failures", async () => {
    const finalizeRun = vi.fn(async () => ({ continuationRunId: null }));
    const deps = { events: { finalizeRun } } as unknown as ExecutorDeps;
    const run = {
      id: "run",
      spaceId: "space",
      userId: "user",
      botId: "bot",
      threadId: "thread",
      taskId: "task",
      trigger: "user",
    };
    const lease = { attemptId: "attempt", workerId: "worker", fence: 1 };

    await failRunBeforeTurn(deps, run, "Chief", lease, MODEL_CONTEXT_TOO_SMALL_ERROR);
    expect(finalizeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        failure: {
          code: "provider_context",
          kind: "context",
          retryable: false,
          userSummary: MODEL_CONTEXT_TOO_SMALL_ERROR,
        },
      }),
    );

    await failRunBeforeTurn(deps, run, "Chief", lease, "unclassified upstream diagnostic");
    expect(finalizeRun).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ failure: expect.anything() }),
    );
  });

  it("settles durable timeout cleanup before waking its continuation", async () => {
    const finalizeRun = vi.fn(async () => ({
      continuationRunId: null,
      cleanupControlRequestId: "timeout-cleanup",
    }));
    const settleTimeoutCleanup = vi.fn(async () => "continuation-1");
    const enqueue = vi.fn(async () => undefined);
    const deps = {
      events: { finalizeRun },
      jobs: { enqueue },
    } as unknown as ExecutorDeps;
    const run = {
      id: "run-1",
      spaceId: "space-1",
      userId: "user-1",
      botId: "bot-1",
      threadId: "thread-1",
      taskId: "task-1",
      trigger: "user",
    };
    const lease = { attemptId: "attempt-1", workerId: "worker-1", fence: 1 };

    await failRunBeforeTurn(
      deps,
      run,
      "Chief",
      lease,
      RUN_DEADLINE_FAILURE.userSummary,
      RUN_DEADLINE_FAILURE,
      settleTimeoutCleanup,
    );

    expect(settleTimeoutCleanup).toHaveBeenCalledExactlyOnceWith("timeout-cleanup");
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "run.continue",
        payload: { runId: "continuation-1" },
      }),
    );
    expect(settleTimeoutCleanup.mock.invocationCallOrder[0]).toBeLessThan(
      enqueue.mock.invocationCallOrder[0]!,
    );
    expect(notifyRun).not.toHaveBeenCalled();
  });

  it("refuses to skip durable timeout cleanup", async () => {
    const finalizeRun = vi.fn(async () => ({
      continuationRunId: null,
      cleanupControlRequestId: "timeout-cleanup",
    }));
    const enqueue = vi.fn(async () => undefined);
    const deps = {
      events: { finalizeRun },
      jobs: { enqueue },
    } as unknown as ExecutorDeps;

    await expect(
      failRunBeforeTurn(
        deps,
        {
          id: "run-1",
          spaceId: "space-1",
          userId: "user-1",
          botId: "bot-1",
          threadId: "thread-1",
          taskId: "task-1",
          trigger: "user",
        },
        "Chief",
        { attemptId: "attempt-1", workerId: "worker-1", fence: 1 },
        RUN_DEADLINE_FAILURE.userSummary,
        RUN_DEADLINE_FAILURE,
      ),
    ).rejects.toThrow("Timeout cleanup requires a settlement callback");
    expect(enqueue).not.toHaveBeenCalled();
    expect(notifyRun).not.toHaveBeenCalled();
  });

  it("brings a background helper's failure back to its chat instead of pushing a notice", async () => {
    const finalizeRun = vi.fn(async () => ({ continuationRunId: null }));
    const deps = { events: { finalizeRun } } as unknown as ExecutorDeps;
    const run = (trigger: string) => ({
      id: `${trigger}-run`,
      spaceId: "space",
      userId: "user",
      botId: "bot",
      threadId: "thread",
      taskId: "task",
      trigger,
    });
    const lease = { attemptId: "attempt", workerId: "worker", fence: 1 };

    await failRunBeforeTurn(deps, run("helper"), "Chief", lease, "model not connected");
    expect(returnHelperOutcome).toHaveBeenCalledExactlyOnceWith(deps, run("helper"), {
      status: "failed",
      text: "model not connected",
    });
    expect(notifyRun).not.toHaveBeenCalled();

    await failRunBeforeTurn(deps, run("user"), "Chief", lease, "model not connected");
    expect(notifyRun).toHaveBeenCalledOnce();
    expect(returnHelperOutcome).toHaveBeenCalledOnce();
  });
});

describe("retrying a run whose setup failed", () => {
  const SECRET = "hunter2-setup-secret";
  const RETRYING = "Run setup failed; retrying";
  const run = {
    id: "run-1",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    threadId: "thread-1",
    taskId: "task-1",
    trigger: "user",
  };
  const databaseDown = () => new Error("Connection terminated unexpectedly");
  let sink: TestSink;

  beforeEach(() => {
    sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
  });
  afterEach(() => {
    // The outage is shared by the process; a later test must not start inside this one's.
    databaseOutage.succeeded();
    installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
  });

  async function retry(
    setupError: unknown,
    options: { leaseValid?: boolean; findBot?: () => Promise<{ name: string }> } = {},
  ) {
    const requeueRun = vi.fn(async (_: { data: { error: string | null } }) => ({ count: 1 }));
    const recordAttempt = vi.fn(async (_: { data: { status: string; error: string | null } }) => ({
      id: "attempt-1",
    }));
    const priorAttempts = vi.fn(async () => []);
    const finalizeRun = vi.fn(async (_: { outcome: string; error: string }) => ({
      continuationRunId: null,
    }));
    const deps = {
      prisma: {
        run: { updateMany: requeueRun },
        attempt: { update: recordAttempt, findMany: priorAttempts },
        bot: { findUnique: vi.fn(options.findBot ?? (async () => ({ name: "Chief" }))) },
      },
      jobs: { enqueue: vi.fn(async () => undefined) },
      events: { finalizeRun },
    } as unknown as ExecutorDeps;
    await retryRunSetup(
      deps,
      run,
      { id: "attempt-1", workerId: "worker", fence: 2 },
      {
        resumeCheckpoint: null,
        heldForTakeover: false,
        dispatchHandedOff: true,
        leaseValid: options.leaseValid ?? true,
        secrets: [SECRET],
      },
      setupError,
    );
    return {
      attempt: recordAttempt.mock.calls[0]?.[0].data,
      runError: requeueRun.mock.calls[0]?.[0].data.error,
      failedWith: finalizeRun.mock.calls[0]?.[0].error,
      requeueRun,
      priorAttempts,
      ended: finalizeRun.mock.calls[0]?.[0],
      logged: sink.events.filter((event) => event.message === "run.setup_failed"),
    };
  }

  it("records the redacted reason on the attempt and leaves the run's own text alone", async () => {
    const failed = await retry(new Error(`The model provider rejected the key ${SECRET}`));

    expect(failed.attempt).toMatchObject({
      status: "setup_failed",
      error: "The model provider rejected the key [redacted]",
    });
    expect(failed.runError).toBe(RETRYING);
    expect(failed.priorAttempts).toHaveBeenCalledOnce();
  });

  it.each([
    ["a damaged computer", () => new SandboxDamagedError(), COMPUTER_DAMAGED_ERROR],
    [
      "a computer waiting for Recover",
      () => new ComputerRecoveryRequiredError(),
      COMPUTER_RECOVERY_REQUIRED_ERROR,
    ],
    [
      "a damaged computer whose rollback also failed",
      () => new AggregateError([new SandboxDamagedError(), new Error("stop refused")], "both"),
      COMPUTER_DAMAGED_ERROR,
    ],
  ])("ends the run at once for %s, saying to Recover it", async (_name, error, message) => {
    const failed = await retry(error());

    expect(failed.failedWith).toBe(message);
    expect(failed.requeueRun).not.toHaveBeenCalled();
    expect(failed.priorAttempts).not.toHaveBeenCalled();
    expect(failed.logged).toEqual([expect.objectContaining({ level: "warn" })]);
  });

  it("names the computer, not the model, when the run's computer did not start", async () => {
    const failed = await retry(
      new RunComputerFailedError(
        new Error("could not prepare computer desktop tools", {
          cause: new Error("exit 100: E: Could not get lock /var/lib/dpkg/lock-frontend"),
        }),
      ),
    );

    expect(failed.attempt?.error).toBe(COMPUTER_START_FAILED_ERROR);
    expect(normalizeRunError(COMPUTER_START_FAILED_ERROR).summary).toBe(
      COMPUTER_START_FAILED_ERROR,
    );
    expect(failed.runError).toBe(RETRYING);
    expect(failed.logged).toEqual([
      expect.objectContaining({
        level: "error",
        error: expect.objectContaining({ message: "could not prepare computer desktop tools" }),
      }),
    ]);
  });

  it("classifies a run's failed computer start by its cause", async () => {
    const failed = await retry(new RunComputerFailedError(new SandboxUnavailableError()));

    expect(failed.logged).toEqual([expect.objectContaining({ level: "warn" })]);
    expect(failed.attempt?.error).toBe(COMPUTER_START_FAILED_ERROR);
  });

  it("stores no more of a long reason than the limit", async () => {
    const failed = await retry(new Error("x".repeat(RUN_SETUP_FAILURE_REASON_MAX * 3)));

    expect(failed.attempt?.error).toBe("x".repeat(RUN_SETUP_FAILURE_REASON_MAX));
  });

  it.each([
    ["whose system is damaged", () => new SandboxDamagedError()],
    ["too large to start", () => new SandboxDiskTooLargeError()],
  ])("ends the run at once, with a warning, for a computer %s", async (_name, error) => {
    const failure = error();
    const ended = await retry(failure);

    expect(ended.ended).toMatchObject({ outcome: "failed", error: failure.message });
    expect(ended.runError).toBeUndefined();
    expect(ended.logged).toEqual([expect.objectContaining({ level: "warn" })]);
  });

  it("waits out a database outage while ending the run", async () => {
    const findBot = vi
      .fn<() => Promise<{ name: string }>>()
      .mockRejectedValueOnce(databaseDown())
      .mockResolvedValue({ name: "Chief" });
    const failure = new SandboxDamagedError();
    const ended = await retry(failure, { findBot });

    expect(findBot).toHaveBeenCalledTimes(2);
    expect(ended.ended).toMatchObject({ outcome: "failed", error: failure.message });
  });

  it.each([
    ["a computer busy with another run", () => new ComputerBusyError()],
    ["a database outage", databaseDown],
  ])("records no reason, counts nothing and stays quiet for %s", async (_name, error) => {
    const waiting = await retry(error());

    expect(waiting.attempt).toMatchObject({ status: "setup_failed", error: null });
    expect(waiting.runError).toBeNull();
    expect(waiting.priorAttempts).not.toHaveBeenCalled();
    expect(waiting.logged).toEqual([]);
  });

  it.each([
    ["an unexpected failure", () => new Error(`boom ${SECRET}`), true, "error"],
    ["a computer that did not start", () => new SandboxUnavailableError(), true, "warn"],
    [
      "an unreachable computer provider",
      () => new SandboxUnresponsiveError(`unreachable ${SECRET}`),
      true,
      "warn",
    ],
    [
      "an unavailable key manager",
      () => new VaultKeyUnavailableError(new Error(`outage ${SECRET}`)),
      true,
      "warn",
    ],
    [
      "a paused turn's tool going offline",
      () => new PausedTurnToolsUnavailableError(),
      true,
      "warn",
    ],
    ["setup a lost lease aborted", () => new Error(`aborted ${SECRET}`), false, "warn"],
  ] as const)("logs %s with the run's fields", async (_name, error, leaseValid, level) => {
    const failure = error();
    const failed = await retry(failure, { leaseValid });

    expect(failed.logged).toEqual([
      expect.objectContaining({
        level,
        "run.id": "run-1",
        "space.id": "space-1",
        "thread.id": "thread-1",
        "bot.id": "bot-1",
        error: expect.objectContaining({ name: failure.name }),
      }),
    ]);
    expect(JSON.stringify(sink.events)).not.toContain(SECRET);
  });
});

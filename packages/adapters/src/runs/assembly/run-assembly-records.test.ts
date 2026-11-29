import { describe, expect, it, vi } from "vitest";
import { connectRun } from "./run-assembly-records.js";

type ConnectRunInput = Parameters<typeof connectRun>;

describe("connecting a run", () => {
  it("starts the durable v1 planning phase with the run as its trace", async () => {
    const append = vi.fn(async () => undefined);
    const hold = {
      deps: {
        events: { append },
        prisma: { organizationIntegrationResource: { findMany: async () => [] } },
      },
      run: {
        spaceId: "space-1",
        userId: "user-1",
        botId: "bot-1",
        threadId: "thread-1",
        trigger: "user",
        routineId: null,
      },
      runId: "run-1",
      fence: 1,
      computerLease: null,
      lease: { valid: true },
      abort: { controller: null },
    } as unknown as ConnectRunInput[1];
    const records = {
      bot: { id: "bot-1" },
      thread: { id: "thread-1" },
      configuredMemory: null,
      storedConnections: [],
    } as unknown as ConnectRunInput[2]["records"];

    await connectRun({ executorDeps: {} } as unknown as ConnectRunInput[0], hold, { records });

    expect(append).toHaveBeenCalledWith({
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      runId: "run-1",
      type: "run.phase.changed",
      payloadVersion: 1,
      payload: { phase: "planning" },
      actorType: "system",
      actorId: "run-1",
      traceId: "run-1",
    });
  });

  it("does not leave a failed tool discovery unhandled when a setup step throws before it is awaited", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const hold = {
        deps: {
          events: { append: async () => undefined },
          prisma: { organizationIntegrationResource: { findMany: async () => [] } },
          // A vi.fn rejection is observed by the spy itself and could never go unhandled.
          connector: { discoverTools: () => Promise.reject(new Error("discovery failed")) },
        },
        run: { spaceId: "space-1", userId: "user-1", trigger: "user", routineId: null },
        runId: "run-1",
        fence: 1,
        computerLease: null,
        lease: { valid: true },
        abort: { controller: null },
      } as unknown as ConnectRunInput[1];
      const records = {
        bot: { id: "bot-1" },
        thread: { id: "thread-1" },
        configuredMemory: null,
        storedConnections: [],
      } as unknown as ConnectRunInput[2]["records"];

      const connected = await connectRun(
        { executorDeps: {} } as unknown as ConnectRunInput[0],
        hold,
        { records },
      );
      // The steps that read history run here; one of them throwing leaves discovery unawaited.
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
      // The step that does await discovery still fails setup with its error.
      await expect(connected.discoveredPromise).rejects.toThrow("discovery failed");
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

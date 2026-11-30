import type { CompiledAgentConfig } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RunExecutorServices, RunHold } from "../lifecycle/run-attempt.js";

vi.mock("../lifecycle/run-lifecycle.js", async (original) => ({
  ...(await original<typeof import("../lifecycle/run-lifecycle.js")>()),
  failRunBeforeTurn: vi.fn(async () => undefined),
}));

import { failRunBeforeTurn } from "../lifecycle/run-lifecycle.js";
import { preparePublishedAgent } from "./run-assembly.js";

const compiledConfig = {
  schemaVersion: 1,
  botId: "bot",
  revisionId: "revision",
  configDigest: "a".repeat(64),
  compiledDigest: "b".repeat(64),
  instructions: { system: "Published instructions" },
  model: { provider: "provider", modelId: "model", capabilities: [] },
  tools: { builtinTools: [], disabledBuiltinTools: [] },
  skills: [],
  mcpServers: [],
  memory: { scope: "existing-policy" },
  interaction: { replyMode: "chat", autoSpeak: false },
} as CompiledAgentConfig;

function fixture(status: "READY" | "BLOCKED") {
  const prepareExecution = vi.fn(async () => ({
    status,
    ...(status === "READY" ? { compiledConfig } : {}),
    dependencySummary: { total: 0, resolved: 0, failed: 0 },
    report: {
      status,
      total: 1,
      errorCount: status === "BLOCKED" ? 1 : 0,
      warningCount: 0,
      checkedAt: new Date().toISOString(),
      issues: [
        {
          code: "MISSING",
          severity: status === "BLOCKED" ? ("ERROR" as const) : ("INFO" as const),
          category: "MODEL" as const,
          message: "Model unavailable",
          autoFixable: false,
        },
      ],
    },
  }));
  const services = { prepareExecution } as unknown as RunExecutorServices;
  const hold = {
    deps: {},
    run: { botId: "bot", spaceId: "space", userId: "user" },
    runId: "run",
    attempt: { id: "attempt" },
    workerId: "worker",
    fence: 1,
  } as unknown as RunHold;
  return { services, hold, prepareExecution };
}

describe("preparePublishedAgent", () => {
  it("allows ready revisions and rechecks on every call", async () => {
    const { services, hold, prepareExecution } = fixture("READY");
    expect(await preparePublishedAgent(services, hold, "revision")).toMatchObject({
      status: "READY",
      compiledConfig,
    });
    expect(await preparePublishedAgent(services, hold, "revision")).toMatchObject({
      status: "READY",
      compiledConfig,
    });
    expect(prepareExecution).toHaveBeenCalledTimes(2);
    expect(failRunBeforeTurn).not.toHaveBeenCalled();
  });
  it("ends a blocked run before connecting the runtime", async () => {
    const { services, hold } = fixture("BLOCKED");
    expect(await preparePublishedAgent(services, hold, "revision")).toBeUndefined();
    expect(failRunBeforeTurn).toHaveBeenCalledWith(
      expect.anything(),
      hold.run,
      "Bot",
      expect.anything(),
      "Model unavailable",
    );
  });
  it("fails closed when a published revision cannot be prepared", async () => {
    for (const missing of ["service", "user"] as const) {
      vi.mocked(failRunBeforeTurn).mockClear();
      const { services, hold } = fixture("READY");
      if (missing === "service") services.prepareExecution = undefined;
      else hold.run.userId = null as never;
      expect(await preparePublishedAgent(services, hold, "revision")).toBeUndefined();
      expect(failRunBeforeTurn).toHaveBeenCalledWith(
        expect.anything(),
        hold.run,
        "Bot",
        expect.anything(),
        expect.stringContaining("configuration cannot be prepared"),
      );
    }
  });
  it("keeps legacy bots without a published revision on the existing path", async () => {
    const { services, hold, prepareExecution } = fixture("BLOCKED");
    expect(await preparePublishedAgent(services, hold, null)).toBeUndefined();
    expect(prepareExecution).not.toHaveBeenCalled();
  });
});

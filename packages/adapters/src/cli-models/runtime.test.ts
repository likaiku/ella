import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentRuntime, AgentRuntimeEvent } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it } from "vitest";
import { resolveRuntimeModel } from "../runtime/pi/pi-runtime-models.js";
import { scopedRuntimeModels } from "../runtime/pi/pi-runtime-scope.js";
import { cliModelRuntime } from "./runtime.js";

const providers = [
  { provider: "claude-code", model: "claude-test" },
  { provider: "codex-cli", model: "auto" },
  { provider: "cursor-agent", model: "auto" },
];

function observingRuntime(): AgentRuntime {
  return {
    describe: () => ({
      id: "test",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { streaming: true, compaction: false, tools: true, scripted: false },
    }),
    abort: async () => {},
    async *run() {
      const selected = resolveRuntimeModel({ provider: "codex-cli", id: "auto" });
      await Promise.resolve();
      expect(selected.model).toBeDefined();
      yield { type: "text", text: selected.model?.provider ?? "missing" };
      expect(resolveRuntimeModel({ provider: "codex-cli", id: "auto" }).models).toBe(
        selected.models,
      );
    },
  };
}

async function collect(runtime: AgentRuntime): Promise<AgentRuntimeEvent[]> {
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run({} as Parameters<AgentRuntime["run"]>[0]))
    events.push(event);
  return events;
}

describe("CLI model runtime registration", () => {
  it.each(providers)(
    "registers the selected $provider deployment model",
    async ({ provider, model }) => {
      const observed: Model<Api>[] = [];
      const base: AgentRuntime = {
        ...observingRuntime(),
        async *run() {
          observed.push(resolveRuntimeModel({ provider, id: model }).model as Model<Api>);
          yield { type: "text", text: "ok" };
        },
      };
      const runtime = cliModelRuntime(
        { defaultProvider: provider, defaultModel: model, deploymentModelConfigured: true },
        base,
        { prisma: {} as PrismaClient },
      );

      expect(await collect(runtime)).toEqual([{ type: "text", text: "ok" }]);
      expect(observed[0]).toMatchObject({ provider, id: model });
      expect(scopedRuntimeModels()).toBeUndefined();
    },
  );

  it("keeps unrelated deployments unchanged", () => {
    const base = observingRuntime();
    expect(
      cliModelRuntime(
        { defaultProvider: "openrouter", defaultModel: "test", deploymentModelConfigured: true },
        base,
        { prisma: {} as PrismaClient },
      ),
    ).toBe(base);
  });
});

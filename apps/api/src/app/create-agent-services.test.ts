import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxProvider, SecretStore } from "@ella/adapter-kit";
import { PiAgentRuntime, ScriptedAgentRuntime, SpaceMemoryProviderResolver } from "@ella/adapters";
import type { PrismaClient } from "@ella/db";
import { MarkdownMemoryStore } from "@ella/memory";
import { afterEach, describe, expect, it } from "vitest";
import type { AppEnv } from "../env.js";
import { createAgentFoundation, createAgentRuntime } from "./create-agent-services.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

describe("createAgentFoundation", () => {
  it("builds the sandbox, memory and file stores a run acts through", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "ella-agent-foundation-"));
    roots.push(dataDir);
    const sandbox = {} as SandboxProvider;
    const foundation = await createAgentFoundation({
      env: { dataDir } as AppEnv,
      prisma: {} as PrismaClient,
      secrets: {} as SecretStore,
      jobs: { enqueue: async () => undefined, cancel: async () => undefined },
      analytics: undefined,
      realtime: { subscribe: async () => async () => undefined },
      sandbox,
    });
    expect(foundation.sandbox).toBe(sandbox);
    expect(foundation.memoryProviders).toBeInstanceOf(SpaceMemoryProviderResolver);
    expect(foundation.memory).toBeInstanceOf(MarkdownMemoryStore);
    expect(foundation.home).toBeDefined();
    expect(foundation.artifacts).toBeDefined();
    expect(foundation.oauthLogins).toBeDefined();
  });

  it("shares one authenticated egress listener and leaves standard runs without one", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "ella-agent-foundation-"));
    roots.push(dataDir);
    const sandbox = {} as SandboxProvider;
    const foundation = await createAgentFoundation({
      env: {
        dataDir,
        sandboxProvider: "docker",
        sandboxSupervisorToken: "test-only-supervisor-secret",
        sandboxOptions: { sandboxEgressProxyUrl: "http://supervisor.test:0" },
      } as AppEnv,
      prisma: {} as PrismaClient,
      secrets: {} as SecretStore,
      jobs: { enqueue: async () => undefined, cancel: async () => undefined },
      analytics: undefined,
      realtime: { subscribe: async () => async () => undefined },
      sandbox,
    });
    expect(foundation.sandbox).toBe(sandbox);
    expect(foundation.egressProxy).toBeDefined();
    expect(new URL(foundation.egressProxy!.url).hostname).toBe("supervisor.test");
    await foundation.egressProxy!.close();

    const standard = await createAgentFoundation({
      env: { dataDir, sandboxProvider: "docker", sandboxOptions: {} } as AppEnv,
      prisma: {} as PrismaClient,
      secrets: {} as SecretStore,
      jobs: { enqueue: async () => undefined, cancel: async () => undefined },
      analytics: undefined,
      realtime: { subscribe: async () => async () => undefined },
      sandbox,
    });
    expect(standard.egressProxy).toBeUndefined();
  });
});

describe("createAgentRuntime", () => {
  it("keeps an injected runtime", () => {
    const injected = new ScriptedAgentRuntime();
    expect(createAgentRuntime({ env: {} as AppEnv, runtime: injected })).toBe(injected);
  });

  it("uses the scripted runtime when the deployment selects it", () => {
    expect(createAgentRuntime({ env: { agentRuntime: "scripted" } as AppEnv })).toBeInstanceOf(
      ScriptedAgentRuntime,
    );
  });

  it("uses the pi runtime otherwise", () => {
    expect(createAgentRuntime({ env: { agentRuntime: "pi" } as AppEnv })).toBeInstanceOf(
      PiAgentRuntime,
    );
  });
});

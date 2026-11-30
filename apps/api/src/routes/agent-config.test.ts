import type { Actor } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import { createAgentConfigRouter } from "./agent-config.js";

const service = vi.hoisted(() => ({
  readDraft: vi.fn(),
  saveDraft: vi.fn(),
  preflight: vi.fn(),
  publish: vi.fn(),
  revisions: vi.fn(),
  revision: vi.fn(),
  dependencies: vi.fn(),
  configDiff: vi.fn(),
  health: vi.fn(),
  rollback: vi.fn(),
}));

vi.mock("../bots/agent-config-services.js", () => ({
  agentConfigService: vi.fn(() => service),
}));

function setup() {
  const route = (_name: string) => ({ handler: (fn: unknown) => fn });
  const os = Object.fromEntries(
    [
      "draft",
      "saveDraft",
      "preflight",
      "publish",
      "revisions",
      "revision",
      "dependencies",
      "configDiff",
      "health",
      "rollback",
    ].map((name) => [name, route(name)]),
  );
  const actor = { userId: "actor", spaceId: "space" } as Actor;
  const router = createAgentConfigRouter({ os: { agentConfig: os } } as never) as unknown as {
    agentConfig: {
      saveDraft: (args: never) => Promise<unknown>;
      publish: (args: never) => Promise<unknown>;
      dependencies: (args: never) => Promise<unknown>;
    };
  };
  return { router, service, actor };
}

describe("agent config routes", () => {
  it("takes the actor identity from the authenticated context, not request fields", async () => {
    const { router, service, actor } = setup();
    const input = { botId: "bot", spaceId: "other-space", actorUserId: "other-user" };
    await router.agentConfig.saveDraft({ context: { actor }, input } as never);
    expect(service.saveDraft).toHaveBeenCalledWith({
      ...input,
      spaceId: "space",
      actorUserId: "actor",
    });
  });

  it("passes publish request keys through without treating them as authorization", async () => {
    const { router, service, actor } = setup();
    await router.agentConfig.publish({
      context: { actor },
      input: { botId: "bot", requestKey: "request" },
    } as never);
    expect(service.publish).toHaveBeenCalledWith({
      botId: "bot",
      requestKey: "request",
      spaceId: "space",
      actorUserId: "actor",
    });
  });

  it("does not expose a client-supplied identity through dependencies", async () => {
    const { router, service, actor } = setup();
    await router.agentConfig.dependencies({
      context: { actor },
      input: { botId: "bot", revisionId: "revision", spaceId: "other", actorUserId: "other" },
    } as never);
    expect(service.dependencies).toHaveBeenCalledWith({
      botId: "bot",
      revisionId: "revision",
      spaceId: "space",
      actorUserId: "actor",
    });
  });
});

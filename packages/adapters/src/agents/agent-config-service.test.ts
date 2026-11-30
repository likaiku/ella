import type { AgentBehaviorConfigV1, CompileInput } from "@ella/contracts";
import { agentConfigDigest } from "@ella/core/node/agent-config-digest";
import { describe, expect, it, vi } from "vitest";
import type { AgentDependencyReader } from "./agent-config-resolver.js";
import { createAgentConfigService } from "./agent-config-service.js";

const config: AgentBehaviorConfigV1 = {
  schemaVersion: 1,
  instructions: { system: "Help." },
  model: { mode: "pinned", provider: "provider", modelId: "model" },
  capabilities: { builtinTools: [], skills: [], mcpServers: [] },
  memory: { mode: "disabled" },
  interaction: {},
  safety: { requestedPermissions: [] },
  metadata: { displayName: "Bot", description: "", tags: [] },
};
const input: CompileInput = {
  botId: "bot-1",
  revisionId: "revision-1",
  spaceId: "space-1",
  actorUserId: "user-1",
  config,
};
const reader: AgentDependencyReader = {
  read: async (_context, dependency) => ({
    dependency: {
      dependencyId: dependency.id,
      type: dependency.type,
      resourceId: dependency.resourceId,
      status: "RESOLVED",
      metadata:
        dependency.type === "MODEL"
          ? {
              provider: "provider",
              modelId: "model",
              capabilities: ["tool-calling"],
              thinkingLevels: [],
            }
          : {},
    },
    issues: [],
  }),
};

function services(overrides: Record<string, unknown> = {}) {
  const draft = {
    id: "draft-1",
    botId: input.botId,
    spaceId: input.spaceId,
    revisionCounter: 2,
    config,
    baseRevisionId: null,
  };
  const revision = {
    id: input.revisionId,
    botId: input.botId,
    spaceId: input.spaceId,
    config,
    configDigest: agentConfigDigest(config),
    dependencySnapshot: [],
    validationReport: null,
  };
  const repository = {
    readAgentDraft: vi.fn(async () => draft),
    readAgentRevision: vi.fn(async () => revision),
    readAgentRevisionOperation: vi.fn(async () => null),
    publishAgentRevision: vi.fn(async () => ({ ...revision, revisionNumber: 1 })),
    ...overrides,
  };
  const authorizeBot = vi.fn(async () => undefined);
  const service = createAgentConfigService({
    prisma: { run: { findFirst: vi.fn(async () => null) } } as never,
    repository: repository as never,
    reader,
    authorizeBot,
  });
  return { service, repository, authorizeBot, revision };
}

describe("agent config service", () => {
  it("runs current dependency authorization for every preflight", async () => {
    const { service, authorizeBot } = services();
    const first = await service.preflight(input);
    const second = await service.preflight(input);
    expect(first.canPublish).toBe(true);
    expect(second.canPublish).toBe(true);
    expect(authorizeBot).toHaveBeenCalledTimes(2);
  });

  it("refuses publish when preflight is blocked", async () => {
    const publishAgentRevision = vi.fn();
    const { service } = services({
      publishAgentRevision,
      readAgentDraft: vi.fn(async () => ({
        revisionCounter: 2,
        config: { ...config, instructions: { system: "" } },
      })),
    });
    await expect(service.publish({ ...input, requestKey: "request-1" })).rejects.toThrow(
      "cannot be published",
    );
    expect(publishAgentRevision).not.toHaveBeenCalled();
  });

  it("publishes the exact draft that passed preflight with its dependency snapshot", async () => {
    const { service, repository } = services();
    await service.publish({ ...input, requestKey: "request-1" });
    expect(repository.publishAgentRevision).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        expectedRevisionCounter: 2,
        config,
        dependencySnapshot: [
          expect.objectContaining({ dependencyId: "model", status: "RESOLVED" }),
        ],
        validationReport: expect.objectContaining({ status: "READY" }),
      }),
    );
  });

  it("returns the original publish result before reading a changed draft on retry", async () => {
    const readAgentDraft = vi.fn(async () => {
      throw new Error("The draft should not be read");
    });
    const publishAgentRevision = vi.fn();
    const { service, revision } = services({
      readAgentRevisionOperation: vi.fn(async () => revision),
      readAgentDraft,
      publishAgentRevision,
    });
    const published = await service.publish({ ...input, requestKey: "request-1" });
    expect(published).toBe(revision);
    expect(readAgentDraft).not.toHaveBeenCalled();
    expect(publishAgentRevision).not.toHaveBeenCalled();
  });

  it("prepares execution from the published revision and rechecks live resources", async () => {
    const { service } = services();
    const result = await service.prepareExecution(input);
    expect(result.status).toBe("READY");
    expect(result.compiledConfig?.revisionId).toBe(input.revisionId);
  });

  it("compiles the target revision before rolling back to it", async () => {
    const rollbackAgentRevision = vi.fn();
    const { service } = services({
      readAgentRevision: vi.fn(async () => ({
        config: { ...config, instructions: { system: "" } },
        configDigest: agentConfigDigest({ ...config, instructions: { system: "" } }),
        dependencySnapshot: [],
      })),
      rollbackAgentRevision,
    });
    await expect(
      service.rollback({ ...input, revisionId: "revision-1", requestKey: "rollback-1" }),
    ).rejects.toThrow("cannot be rolled back");
    expect(rollbackAgentRevision).not.toHaveBeenCalled();
  });

  it("returns an earlier rollback result without compiling again", async () => {
    const rollbackAgentRevision = vi.fn();
    const { service, revision } = services({
      readAgentRevisionOperation: vi.fn(async () => revision),
      rollbackAgentRevision,
    });
    await expect(
      service.rollback({ ...input, revisionId: "revision-1", requestKey: "rollback-1" }),
    ).resolves.toBe(revision);
    expect(rollbackAgentRevision).not.toHaveBeenCalled();
  });

  it("blocks execution when the stored revision digest changed", async () => {
    const { service } = services({
      readAgentRevision: vi.fn(async () => ({
        config,
        configDigest: "b".repeat(64),
        dependencySnapshot: [],
      })),
    });
    const result = await service.prepareExecution(input);
    expect(result.status).toBe("BLOCKED");
    expect(result.report.issues.some(({ code }) => code === "CONFIG_DIGEST_MISMATCH")).toBe(true);
  });
});

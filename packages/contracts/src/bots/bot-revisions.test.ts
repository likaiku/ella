import { describe, expect, it } from "vitest";
import { appContract } from "../rpc/app-contract.js";
import {
  AgentConfigValidationError,
  createDefaultAgentBehaviorConfig,
  reviewAgentBehaviorConfig,
} from "./agent-behavior-config.js";
import {
  BotDraftGetInputSchema,
  BotDraftResetInputSchema,
  BotDraftSchema,
  BotDraftUpdateInputSchema,
  BotPublishInputSchema,
  BotPublishResultSchema,
  BotRevisionGetInputSchema,
  BotRevisionSchema,
  BotRevisionsListInputSchema,
  BotRollbackInputSchema,
  BotRollbackResultSchema,
} from "./bot-revisions.js";

const digest = `sha256:${"a".repeat(64)}`;
const timestamps = {
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

describe("bot draft and revision contracts", () => {
  it("exposes a complete draft without actor, Space, secret, or compiled-config fields", () => {
    const draft = {
      id: "draft-1",
      botId: "bot-1",
      baseRevisionId: null,
      publishedRevisionId: null,
      revisionCounter: 1,
      status: "ACTIVE",
      configSchemaVersion: "1",
      config: createDefaultAgentBehaviorConfig({ displayName: "Research" }),
      configDigest: digest,
      compatibilityReport: { status: "ok", issues: [] },
      ...timestamps,
    };

    expect(BotDraftSchema.parse(draft)).toEqual(draft);
    expect(BotDraftSchema.safeParse({ ...draft, actorUserId: "user-1" }).success).toBe(false);
    expect(BotDraftSchema.safeParse({ ...draft, spaceId: "space-1" }).success).toBe(false);
  });

  it("exposes immutable revision config, digests, compatibility, status, and timestamps", () => {
    const revision = {
      id: "revision-1",
      botId: "bot-1",
      revisionNumber: 1,
      configSchemaVersion: "1",
      config: createDefaultAgentBehaviorConfig(),
      configDigest: digest,
      dependencyDigest: null,
      compatibilityReport: {
        status: "requires_review",
        issues: [
          {
            code: "floating_skill_version",
            path: ["capabilities", "skills", 0, "version"],
            message: "An enabled skill has no content version",
            severity: "review",
          },
        ],
      },
      status: "PUBLISHED",
      createdAt: timestamps.createdAt,
      publishedAt: timestamps.createdAt,
    };

    expect(BotRevisionSchema.parse(revision)).toEqual(revision);
    expect(BotRevisionSchema.safeParse({ ...revision, revisionNumber: 0 }).success).toBe(false);
  });

  it("requires a positive optimistic counter and rejects server-owned update fields", () => {
    const config = createDefaultAgentBehaviorConfig();
    const input = { botId: "bot-1", expectedRevisionCounter: 1, config };

    expect(BotDraftUpdateInputSchema.parse(input)).toEqual(input);
    expect(
      BotDraftUpdateInputSchema.safeParse({ ...input, expectedRevisionCounter: 0 }).success,
    ).toBe(false);
    for (const serverOwned of [
      { configDigest: digest },
      { compiledConfig: {} },
      { permissions: ["bot:publish"] },
      { spaceId: "space-1" },
      { actorUserId: "user-1" },
      { baseRevisionId: "revision-1" },
    ]) {
      expect(BotDraftUpdateInputSchema.safeParse({ ...input, ...serverOwned }).success).toBe(false);
    }
    expect(
      BotDraftResetInputSchema.safeParse({ botId: "bot-1", expectedRevisionCounter: -1 }).success,
    ).toBe(false);
    expect(
      BotDraftResetInputSchema.safeParse({
        botId: "bot-1",
        expectedRevisionCounter: 1,
        revisionId: "revision-1",
      }).success,
    ).toBe(false);
  });

  it("rejects nested secret values at the update input boundary", () => {
    const config = createDefaultAgentBehaviorConfig();
    const result = BotDraftUpdateInputSchema.safeParse({
      botId: "bot-1",
      expectedRevisionCounter: 1,
      config: { ...config, accessToken: "not-a-real-secret" },
    });

    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("not-a-real-secret");
  });

  it("validates focused read and reset targets", () => {
    expect(BotDraftGetInputSchema.parse({ botId: "bot-1" })).toEqual({ botId: "bot-1" });
    expect(BotRevisionsListInputSchema.parse({ botId: "bot-1" })).toEqual({ botId: "bot-1" });
    expect(BotRevisionGetInputSchema.parse({ botId: "bot-1", revisionId: "revision-1" })).toEqual({
      botId: "bot-1",
      revisionId: "revision-1",
    });
    expect(
      BotRevisionGetInputSchema.safeParse({
        botId: "bot-1",
        revisionId: "revision-1",
        spaceId: "space-1",
      }).success,
    ).toBe(false);
  });

  it("validates bounded publish and rollback requests with default acknowledgements", () => {
    const publish = {
      botId: "bot-1",
      expectedRevisionCounter: 3,
      expectedPublishedRevisionId: null,
      idempotencyKey: "publish-once",
      changeSummary: "Ready for use",
    };
    expect(BotPublishInputSchema.parse(publish)).toEqual({
      ...publish,
      acknowledgedIssueCodes: [],
    });
    expect(BotPublishInputSchema.safeParse({ ...publish, idempotencyKey: "" }).success).toBe(false);
    expect(
      BotPublishInputSchema.safeParse({ ...publish, idempotencyKey: "x".repeat(201) }).success,
    ).toBe(false);
    expect(
      BotPublishInputSchema.safeParse({ ...publish, expectedRevisionCounter: 0 }).success,
    ).toBe(false);
    expect(BotPublishInputSchema.safeParse({ ...publish, configDigest: digest }).success).toBe(
      false,
    );

    const rollback = {
      botId: "bot-1",
      targetRevisionId: "revision-1",
      expectedPublishedRevisionId: "revision-2",
      idempotencyKey: "rollback-once",
      acknowledgedIssueCodes: ["floating_skill_version"],
    };
    expect(BotRollbackInputSchema.parse(rollback)).toEqual(rollback);
    expect(
      BotRollbackInputSchema.parse({ ...rollback, acknowledgedIssueCodes: undefined })
        .acknowledgedIssueCodes,
    ).toEqual([]);
    expect(
      BotRollbackInputSchema.safeParse({ ...rollback, expectedPublishedRevisionId: null }).success,
    ).toBe(false);
    expect(BotRollbackInputSchema.safeParse({ ...rollback, botId: "bot-2" }).success).toBe(true);
  });

  it("returns the created or restored revision with its draft projection", () => {
    const revision = {
      id: "revision-1",
      botId: "bot-1",
      revisionNumber: 1,
      configSchemaVersion: "1",
      config: createDefaultAgentBehaviorConfig(),
      configDigest: digest,
      dependencyDigest: null,
      compatibilityReport: { status: "ok", issues: [] },
      status: "PUBLISHED",
      createdAt: timestamps.createdAt,
      publishedAt: timestamps.createdAt,
    } as const;
    const draft = {
      id: "draft-1",
      botId: "bot-1",
      baseRevisionId: "revision-1",
      publishedRevisionId: "revision-1",
      revisionCounter: 2,
      status: "ACTIVE",
      configSchemaVersion: "1",
      config: revision.config,
      configDigest: digest,
      compatibilityReport: { status: "ok", issues: [] },
      ...timestamps,
    } as const;
    const result = { revision, draft };

    expect(BotPublishResultSchema.parse(result)).toEqual(result);
    expect(BotRollbackResultSchema.parse(result)).toEqual(result);
    expect(BotPublishResultSchema.safeParse({ ...result, actorUserId: "user-1" }).success).toBe(
      false,
    );
  });

  it("wires draft, revision, publish, and rollback procedures into the existing bot router", () => {
    expect(Object.keys(appContract.bots.draft)).toEqual(["initialize", "get", "update", "reset"]);
    expect(Object.keys(appContract.bots.revisions)).toEqual(["list", "get"]);
    expect(appContract.bots.draft.update["~orpc"].inputSchema).toBeDefined();
    expect(appContract.bots.revisions.get["~orpc"].outputSchema).toBeDefined();
    expect(appContract.bots.publish["~orpc"].inputSchema).toBe(BotPublishInputSchema);
    expect(appContract.bots.publish["~orpc"].outputSchema).toBe(BotPublishResultSchema);
    expect(appContract.bots.rollback["~orpc"].inputSchema).toBe(BotRollbackInputSchema);
    expect(appContract.bots.rollback["~orpc"].outputSchema).toBe(BotRollbackResultSchema);
  });
});

describe("reviewAgentBehaviorConfig", () => {
  it("recomputes floating enabled skill reviews without retaining stale legacy issues", () => {
    const config = createDefaultAgentBehaviorConfig();
    const input = {
      ...config,
      capabilities: {
        ...config.capabilities,
        skills: [
          { skillId: "floating", version: null, source: "user" as const, enabled: true },
          { skillId: "disabled", version: null, source: "user" as const, enabled: false },
          { skillId: "pinned", version: "rev-1", source: "user" as const, enabled: true },
        ],
      },
    };

    expect(reviewAgentBehaviorConfig(input)).toEqual({
      status: "requires_review",
      issues: [
        {
          code: "floating_skill_version",
          path: ["capabilities", "skills", 0, "version"],
          message: "An enabled skill has no content version and remains a floating dependency",
          severity: "review",
        },
      ],
    });
    expect(reviewAgentBehaviorConfig(config)).toEqual({ status: "ok", issues: [] });
    expect(() => reviewAgentBehaviorConfig({} as never)).toThrow(AgentConfigValidationError);
  });
});

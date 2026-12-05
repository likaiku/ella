import type { AgentBehaviorConfigV1, AgentConfigCompatibilityReport } from "@ella/contracts";
import { businessConnectorGrants, createDefaultAgentBehaviorConfig } from "@ella/contracts";
import { resolveOrganizationIntegrationGrant } from "@ella/core";
import { botRevisionDependencyDigest } from "@ella/core/node/bot-revision-dependency";
import { businessProfileDigest } from "@ella/core/node/business-profile";
import { describe, expect, it } from "vitest";
import { availableInSpace } from "../spaces/availability.js";
import { assertBotRevisionBusinessProfileBindingWrite } from "./bot-revision-business-profile-binding.js";
import type { BotRevisionPreflightContext } from "./bot-revision-preflight.js";
import { preflightBotRevision } from "./bot-revision-preflight.js";
import { planBotRevisionPublish } from "./bot-revision-publish.js";

const profileV1 = {
  schemaVersion: 1 as const,
  businessDomain: "customer_support",
  role: "Agent",
  objectives: ["Help"],
  responsibilities: ["Answer"],
  constraints: [],
  escalationRules: [],
  responsePolicy: {},
};

const publishedDigest = businessProfileDigest(profileV1);

function businessAgentContext(
  overrides: Partial<BotRevisionPreflightContext> = {},
): BotRevisionPreflightContext {
  return {
    spaceId: "space-1",
    botId: "bot-1",
    baseDependencyDigest: "sha256:base",
    publishInput: {},
    businessProfile: { id: "prof-1", botId: "bot-1", currentVersionId: "ver-1" },
    businessProfileVersion: {
      id: "ver-1",
      spaceId: "space-1",
      profileId: "prof-1",
      status: "PUBLISHED",
      digest: publishedDigest,
      profile: profileV1,
      businessProfileBotId: "bot-1",
    },
    businessAgentWorkflows: [],
    ...overrides,
  };
}

describe("preflightBotRevision", () => {
  it("leaves a bot without a business profile unchanged", () => {
    const report = preflightBotRevision({
      spaceId: "space-1",
      botId: "bot-1",
      baseDependencyDigest: null,
      publishInput: {},
      businessProfile: null,
      businessProfileVersion: null,
      businessAgentWorkflows: [],
    });
    expect(report.issues).toEqual([]);
    expect(report.blocked).toBe(false);
  });

  it("blocks when the business profile version is missing", () => {
    const report = preflightBotRevision(businessAgentContext({ businessProfileVersion: null }));
    expect(report.blocked).toBe(true);
    expect(report.issues.map((issue) => issue.code)).toContain("business_profile_missing");
  });

  it("resolves an approval profile to a policy in the same space", async () => {
    const config = {
      ...createDefaultAgentBehaviorConfig(),
      safety: { requestedPermissions: [], approvalProfileRef: "policy-1", networkProfileRef: null },
    };
    const db = {
      businessApprovalPolicy: {
        findFirst: async (args: { where: { id: string; spaceId: string } }) =>
          args.where.id === "policy-1" && args.where.spaceId === "space-1"
            ? { id: "policy-1" }
            : null,
      },
    };
    const valid = await preflightStored(db, config);
    expect(valid.issues).toEqual([]);

    const missing = await preflightStored(db, {
      ...config,
      safety: { ...config.safety, approvalProfileRef: "policy-missing" },
    });
    expect(missing.issues.map((issue) => issue.code)).toContain("resource_missing");
  });

  it("blocks draft and cross-space profile versions", () => {
    const draft = preflightBotRevision(
      businessAgentContext({
        businessProfileVersion: {
          id: "ver-1",
          spaceId: "space-1",
          profileId: "prof-1",
          status: "DRAFT",
          digest: publishedDigest,
          profile: profileV1,
          businessProfileBotId: "bot-1",
        },
      }),
    );
    expect(draft.issues.map((issue) => issue.code)).toContain("business_profile_draft");

    const crossSpace = preflightBotRevision(
      businessAgentContext({
        businessProfileVersion: {
          id: "ver-1",
          spaceId: "space-other",
          profileId: "prof-1",
          status: "PUBLISHED",
          digest: publishedDigest,
          profile: profileV1,
          businessProfileBotId: "bot-1",
        },
      }),
    );
    expect(crossSpace.issues.map((issue) => issue.code)).toContain("business_profile_cross_space");
  });

  it("blocks invalid profile JSON", () => {
    const report = preflightBotRevision(
      businessAgentContext({
        businessProfileVersion: {
          id: "ver-1",
          spaceId: "space-1",
          profileId: "prof-1",
          status: "PUBLISHED",
          digest: publishedDigest,
          profile: { schemaVersion: 99 },
          businessProfileBotId: "bot-1",
        },
      }),
    );
    expect(report.issues.map((issue) => issue.code)).toContain("business_profile_invalid");
  });

  it("blocks workflow references that are missing, cross-space, or unpublished", () => {
    const missing = preflightBotRevision(
      businessAgentContext({
        businessAgentWorkflows: [
          { workflowDefinitionId: "def-1", workflowVersionId: "wver-1", enabled: true },
        ],
        workflowVersions: [],
      }),
    );
    expect(missing.issues.map((issue) => issue.code)).toContain("business_workflow_missing");

    const crossSpace = preflightBotRevision(
      businessAgentContext({
        businessAgentWorkflows: [
          { workflowDefinitionId: "def-1", workflowVersionId: "wver-1", enabled: true },
        ],
        workflowVersions: [
          {
            id: "wver-1",
            spaceId: "space-other",
            workflowDefinitionId: "def-1",
            status: "published",
          },
        ],
      }),
    );
    expect(crossSpace.issues.map((issue) => issue.code)).toContain("business_workflow_cross_space");

    const unpublished = preflightBotRevision(
      businessAgentContext({
        businessAgentWorkflows: [
          { workflowDefinitionId: "def-1", workflowVersionId: "wver-1", enabled: true },
        ],
        workflowVersions: [
          {
            id: "wver-1",
            spaceId: "space-1",
            workflowDefinitionId: "def-1",
            status: "draft",
          },
        ],
      }),
    );
    expect(unpublished.issues.map((issue) => issue.code)).toContain(
      "business_workflow_unpublished",
    );
  });
});

describe("botRevisionDependencyDigest", () => {
  it("keeps the published dependency digest after a later profile edit", () => {
    const boundDigest = publishedDigest;
    const publishedDependency = botRevisionDependencyDigest({
      baseDigest: "sha256:skills",
      businessProfileDigest: boundDigest,
    });
    const editedProfile = { ...profileV1, objectives: ["Help", "Follow up"] };
    const latestDigest = businessProfileDigest(editedProfile);
    expect(latestDigest).not.toBe(boundDigest);
    const reread = botRevisionDependencyDigest({
      baseDigest: "sha256:skills",
      businessProfileDigest: boundDigest,
    });
    expect(reread).toBe(publishedDependency);
  });
});

describe("assertBotRevisionBusinessProfileBindingWrite", () => {
  it("rejects secret-shaped keys on the binding payload", () => {
    expect(() =>
      assertBotRevisionBusinessProfileBindingWrite({
        spaceId: "space-1",
        revisionId: "rev-1",
        businessProfileVersionId: "ver-1",
        digest: publishedDigest,
        apiKey: "nope",
      }),
    ).toThrow(/apiKey/i);
  });
});

describe("business knowledge preflight", () => {
  it("does not apply knowledge checks to a bot without a business profile", () => {
    const report = preflightBotRevision({
      ...businessAgentContext(),
      businessProfile: null,
      businessProfileVersion: null,
      knowledge: { spaceId: "space-other", ragConfigId: null, contextStrategy: "always" },
      connectors: [{ id: "mcp-1", granted: false }],
    });
    expect(report.issues).toEqual([]);
    expect(report.blocked).toBe(false);
  });

  it("blocks cross-space knowledge, a missing always source, and credential text", () => {
    const crossSpace = preflightBotRevision(
      businessAgentContext({
        knowledge: { spaceId: "space-other", ragConfigId: null, contextStrategy: "never" },
      }),
    );
    expect(crossSpace.blocked).toBe(true);
    expect(crossSpace.issues.map((issue) => issue.code)).toContain(
      "business_knowledge_cross_space",
    );

    const missing = businessAgentContext({
      knowledge: { spaceId: null, ragConfigId: null, contextStrategy: "always" },
    });
    expect(preflightBotRevision(missing).issues.map((issue) => issue.code)).toContain(
      "business_knowledge_missing",
    );
    expect(() => planBotRevisionPublish({ context: missing, revisionId: "rev-1" })).toThrow(
      /preflight/i,
    );

    const credential = preflightBotRevision(
      businessAgentContext({
        knowledge: { spaceId: "space-1", ragConfigId: null, contextStrategy: "auto" },
        businessProfileVersion: {
          id: "ver-1",
          spaceId: "space-1",
          profileId: "prof-1",
          status: "PUBLISHED",
          digest: publishedDigest,
          profile: {
            ...profileV1,
            objectives: ["Use postgres://ella:secret@db.internal/ella"],
          },
          businessProfileBotId: "bot-1",
        },
      }),
    );
    expect(credential.issues.map((issue) => issue.code)).toContain("business_knowledge_credential");
  });

  it("requires review for an ungranted connector and still publishes when nothing is blocked", () => {
    const context = businessAgentContext({
      knowledge: { spaceId: "space-1", ragConfigId: null, contextStrategy: "auto" },
      connectors: [{ id: "mcp-1", granted: false }],
    });
    const report = preflightBotRevision(context);
    expect(report.blocked).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toEqual(["business_connector_unauthorized"]);
    expect(
      planBotRevisionPublish({ context, revisionId: "rev-1" }).businessProfileBinding,
    ).not.toBe(null);
  });

  it("keeps the stored report unchanged until the bot has a business profile", async () => {
    const always = behavior({ knowledge: { contextStrategy: "always" } });
    const untouched = await preflightStored(
      knowledgeDb({
        onCall: () => {
          throw new Error("knowledge read without a bot id");
        },
      }),
      always,
    );
    expect(untouched.status).toBe("ok");

    const absent = await preflightStored(knowledgeDb({ profile: null }), always, "bot-1");
    expect(absent.status).toBe("ok");

    const missing = await preflightStored(
      knowledgeDb({ profile: { id: "prof-1" } }),
      always,
      "bot-1",
    );
    expect(missing.status).toBe("blocked");
    expect(missing.issues.map((issue) => issue.code)).toContain("business_knowledge_missing");
  });

  it("reads same-space profile, availability, and the grant resolver", async () => {
    const calls: Array<{ model: string; op: string; args: unknown }> = [];
    const report = await preflightStored(
      knowledgeDb({
        profile: { id: "prof-1" },
        version: { id: "ver-1", profile: profileV1 },
        mcp: { id: "mcp-1", integrationId: "int-1" },
        mcpList: [{ id: "mcp-1", integrationId: "int-1" }],
        organizationId: "org-1",
        onCall: (call) => calls.push(call),
      }),
      behavior({
        mcpServers: [{ serverId: "mcp-1", allowedTools: [] }],
      }),
      "bot-1",
    );
    expect(report.status).toBe("requires_review");
    expect(report.issues.map((issue) => issue.code)).toEqual(["business_connector_unauthorized"]);
    expect(calls).toContainEqual({
      model: "businessProfile",
      op: "findFirst",
      args: { where: { botId: "bot-1", spaceId: "space-1" }, select: { id: true } },
    });
    expect(calls).toContainEqual({
      model: "mcpServer",
      op: "findMany",
      args: {
        where: {
          id: { in: ["mcp-1"] },
          enabled: true,
          ...availableInSpace({ spaceId: "space-1", userId: "user-1" }),
        },
        select: { id: true, integrationId: true },
      },
    });
    expect(calls).toContainEqual({
      model: "member",
      op: "findUnique",
      args: {
        where: { organizationId_userId: { organizationId: "org-1", userId: "user-1" } },
        select: { id: true, role: true },
      },
    });
  });

  it("treats an available server with no organization integration as granted", async () => {
    const calls: string[] = [];
    const report = await preflightStored(
      knowledgeDb({
        profile: { id: "prof-1" },
        mcp: { id: "mcp-1", integrationId: null },
        mcpList: [{ id: "mcp-1", integrationId: null }],
        onCall: (call) => calls.push(`${call.model}.${call.op}`),
      }),
      behavior({ mcpServers: [{ serverId: "mcp-1", allowedTools: [] }] }),
      "bot-1",
    );
    expect(report.status).toBe("ok");
    expect(calls).not.toContain("member.findUnique");
  });

  it("blocks a database credential in the profile and ignores an invalid shape", async () => {
    const credential = await preflightStored(
      knowledgeDb({
        profile: { id: "prof-1" },
        version: {
          id: "ver-1",
          profile: { ...profileV1, objectives: ["Use postgres://ella:secret@db.internal/ella"] },
        },
      }),
      behavior({}),
      "bot-1",
    );
    expect(credential.status).toBe("blocked");
    expect(credential.issues.map((issue) => issue.code)).toContain("business_knowledge_credential");

    const invalid = await preflightStored(
      knowledgeDb({
        profile: { id: "prof-1" },
        version: { id: "ver-1", profile: { schemaVersion: 99 } },
      }),
      behavior({}),
      "bot-1",
    );
    expect(invalid.status).toBe("ok");
  });
});

describe("businessConnectorGrants with the integration grant resolver", () => {
  const subject = {
    userId: "user-1",
    organizationId: "org-1",
    spaceId: "space-1",
    roleIds: [],
    departmentIds: [],
  };

  it("allows a same-space grant and refuses deny, another organization, and expiry", () => {
    const allowed = resolveOrganizationIntegrationGrant({
      subject,
      integrationId: "int-1",
      agentId: "bot-1",
      grants: [integrationGrant({})],
    });
    expect(
      businessConnectorGrants({
        referencedIds: ["mcp-1"],
        available: [{ id: "mcp-1", integrationId: "int-1" }],
        integrationAllowed: new Map([["int-1", allowed.allowed]]),
      }),
    ).toEqual([{ id: "mcp-1", granted: true }]);

    for (const grants of [
      [integrationGrant({ permissionMode: "deny" })],
      [integrationGrant({ organizationId: "org-other" })],
      [integrationGrant({ expiresAt: new Date("2020-01-01T00:00:00.000Z") })],
    ]) {
      const decision = resolveOrganizationIntegrationGrant({
        subject,
        integrationId: "int-1",
        agentId: "bot-1",
        grants,
        now: new Date("2026-12-02T00:00:00.000Z"),
      });
      expect(decision.allowed).toBe(false);
      expect(
        businessConnectorGrants({
          referencedIds: ["mcp-1"],
          available: [{ id: "mcp-1", integrationId: "int-1" }],
          integrationAllowed: new Map([["int-1", decision.allowed]]),
        }),
      ).toEqual([{ id: "mcp-1", granted: false }]);
    }
  });
});

function behavior(input: {
  knowledge?: Partial<AgentBehaviorConfigV1["knowledge"]>;
  mcpServers?: AgentBehaviorConfigV1["capabilities"]["mcpServers"];
  system?: string;
}): AgentBehaviorConfigV1 {
  const base = createDefaultAgentBehaviorConfig({ displayName: "Agent" });
  return {
    ...base,
    instructions: { ...base.instructions, system: input.system ?? "" },
    capabilities: { ...base.capabilities, mcpServers: input.mcpServers ?? [] },
    knowledge: { ...base.knowledge, ...input.knowledge },
  };
}

function preflightStored(
  db: unknown,
  config: AgentBehaviorConfigV1,
  botId?: string,
): Promise<AgentConfigCompatibilityReport> {
  return preflightBotRevision(
    db as never,
    { spaceId: "space-1", botOwnerUserId: "user-1", ...(botId ? { botId } : {}) },
    config,
  ) as Promise<AgentConfigCompatibilityReport>;
}

function knowledgeDb(options: {
  profile?: { id: string } | null;
  version?: { id: string; profile: unknown } | null;
  mcp?: { id: string; integrationId?: string | null } | null;
  mcpList?: Array<{ id: string; integrationId: string | null }>;
  organizationId?: string;
  onCall?: (call: { model: string; op: string; args: unknown }) => void;
}) {
  const note = (model: string, op: string, args: unknown) => options.onCall?.({ model, op, args });
  return {
    businessProfile: {
      findFirst: async (args: { where: { botId?: string; spaceId?: string } }) => {
        note("businessProfile", "findFirst", args);
        return args.where.botId === "bot-1" && args.where.spaceId === "space-1"
          ? (options.profile ?? null)
          : null;
      },
    },
    businessProfileVersion: {
      findFirst: async (args: {
        where: { profileId?: string; spaceId?: string };
        orderBy?: { versionNumber: "desc" };
      }) => {
        note("businessProfileVersion", "findFirst", args);
        if (args.orderBy?.versionNumber !== "desc") return null;
        return args.where.profileId === "prof-1" && args.where.spaceId === "space-1"
          ? (options.version ?? null)
          : null;
      },
    },
    mcpServer: {
      findFirst: async (args: unknown) => {
        note("mcpServer", "findFirst", args);
        return options.mcp ?? null;
      },
      findMany: async (args: unknown) => {
        note("mcpServer", "findMany", args);
        return options.mcpList ?? [];
      },
    },
    space: {
      findFirst: async (args: unknown) => {
        note("space", "findFirst", args);
        return { id: "space-1" };
      },
      findUnique: async (args: unknown) => {
        note("space", "findUnique", args);
        return options.organizationId ? { organizationId: options.organizationId } : null;
      },
    },
    member: {
      findUnique: async (args: unknown) => {
        note("member", "findUnique", args);
        return null;
      },
    },
    spaceMember: {
      findUnique: async () => null,
    },
  };
}

function integrationGrant(input: {
  organizationId?: string;
  permissionMode?: "allow" | "deny";
  expiresAt?: Date | null;
}) {
  return {
    id: "grant-1",
    organizationId: input.organizationId ?? "org-1",
    integrationId: "int-1",
    principalType: "space" as const,
    principalId: "space-1",
    permissionMode: input.permissionMode ?? "allow",
    allowedTools: [],
    deniedTools: [],
    expiresAt: input.expiresAt ?? null,
  };
}

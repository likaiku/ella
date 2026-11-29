import { describe, expect, test } from "vitest";
import type { OrganizationIntegrationGrantCandidate } from "./organization-integration-grant-resolver.js";
import {
  organizationIntegrationGrantSubject,
  resolveOrganizationIntegrationGrant,
} from "./organization-integration-grant-resolver.js";

const integrationId = "integration-1";
const organizationId = "org-1";

function grant(
  overrides: Partial<OrganizationIntegrationGrantCandidate> &
    Pick<OrganizationIntegrationGrantCandidate, "id" | "principalType" | "principalId">,
): OrganizationIntegrationGrantCandidate {
  return {
    organizationId,
    integrationId,
    permissionMode: "allow",
    allowedTools: [],
    deniedTools: [],
    expiresAt: null,
    ...overrides,
  };
}

const member = {
  userId: "user-1",
  organizationId,
  spaceId: "space-1",
  roleIds: ["system:member"],
  departmentIds: ["department-1"],
};

function decide(
  grants: OrganizationIntegrationGrantCandidate[],
  extra: { toolName?: string; agentId?: string | null; now?: Date } = {},
) {
  return resolveOrganizationIntegrationGrant({
    subject: member,
    integrationId,
    grants,
    ...extra,
  });
}

describe("organization integration grants", () => {
  test("allows every tool for a matching member grant without a tool list", () => {
    const decision = decide([grant({ id: "g1", principalType: "member", principalId: "user-1" })], {
      toolName: "issues.create",
    });
    expect(decision).toEqual({
      allowed: true,
      reason: "allowed",
      grantIds: ["g1"],
      deniedBy: null,
    });
  });

  test("combines allow grants and keeps tools outside every list unavailable", () => {
    const grants = [
      grant({
        id: "g1",
        principalType: "role",
        principalId: "system:member",
        allowedTools: ["issues.read"],
      }),
      grant({
        id: "g2",
        principalType: "department",
        principalId: "department-1",
        allowedTools: ["issues.write"],
      }),
    ];
    expect(decide(grants, { toolName: "issues.write" }).allowed).toBe(true);
    expect(decide(grants, { toolName: "issues.read" }).allowed).toBe(true);
    expect(decide(grants, { toolName: "issues.delete" })).toMatchObject({
      allowed: false,
      reason: "tool_not_allowed",
    });
  });

  test("lets an explicit deny win over a broader allow", () => {
    const grants = [
      grant({ id: "allow", principalType: "member", principalId: "user-1" }),
      grant({
        id: "deny",
        principalType: "role",
        principalId: "system:member",
        permissionMode: "deny",
        deniedTools: ["issues.delete"],
      }),
    ];
    expect(decide(grants, { toolName: "issues.delete" })).toMatchObject({
      allowed: false,
      reason: "tool_denied",
      deniedBy: "deny",
    });
    expect(decide(grants, { toolName: "issues.read" }).allowed).toBe(true);
  });

  test("a deny grant with no tool list refuses the whole integration", () => {
    const grants = [
      grant({ id: "allow", principalType: "space", principalId: "space-1" }),
      grant({ id: "deny", principalType: "space", principalId: "space-1", permissionMode: "deny" }),
    ];
    expect(decide(grants)).toMatchObject({ allowed: false, reason: "deny_grant" });
    expect(decide(grants, { toolName: "issues.read" })).toMatchObject({
      allowed: false,
      reason: "deny_grant",
    });
  });

  test("ignores expired grants and grants from another organization", () => {
    const grants = [
      grant({
        id: "expired",
        principalType: "member",
        principalId: "user-1",
        expiresAt: "2026-01-01T00:00:00.000Z",
      }),
      grant({
        id: "other-org",
        organizationId: "org-2",
        principalType: "member",
        principalId: "user-1",
      }),
    ];
    expect(decide(grants, { toolName: "issues.read" })).toEqual({
      allowed: false,
      reason: "no_grant",
      grantIds: [],
      deniedBy: null,
    });
  });

  test("matches agent and space principals only for their own identity", () => {
    const grants = [
      grant({ id: "agent", principalType: "agent", principalId: "bot-1" }),
      grant({ id: "space", principalType: "space", principalId: "space-1" }),
    ];
    expect(decide(grants, { toolName: "issues.read", agentId: "bot-1" }).allowed).toBe(true);
    expect(decide(grants, { toolName: "issues.read", agentId: "bot-2" }).allowed).toBe(true);
    expect(
      resolveOrganizationIntegrationGrant({
        subject: { ...member, spaceId: "space-2" },
        integrationId,
        grants,
        toolName: "issues.read",
      }).allowed,
    ).toBe(false);
  });

  test("simulates the principal a grant names", () => {
    expect(
      organizationIntegrationGrantSubject({
        organizationId,
        principalType: "role",
        principalId: "system:admin",
      }),
    ).toEqual({
      userId: "",
      organizationId,
      spaceId: "",
      roleIds: ["system:admin"],
      departmentIds: [],
      agentId: null,
    });
    expect(
      organizationIntegrationGrantSubject({
        organizationId,
        principalType: "member",
        principalId: "user-1",
      }).userId,
    ).toBe("user-1");
  });
});

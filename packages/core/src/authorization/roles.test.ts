import type { AuthorizationSubject } from "@ella/contracts";
import { describe, expect, test } from "vitest";
import { evaluateAuthorization } from "./policy.js";
import { systemRoleFor, systemRolePermissions } from "./roles.js";

function subject(
  organizationRole: AuthorizationSubject["organizationRole"],
  spaceRole: AuthorizationSubject["spaceRole"],
): AuthorizationSubject {
  const role = systemRoleFor(organizationRole, spaceRole);
  return {
    userId: "user-1",
    organizationId: "org-1",
    spaceId: "space-1",
    organizationRole,
    spaceRole,
    roleIds: [`system-${role}`],
    departmentIds: [],
    permissions: [...systemRolePermissions(role)],
    policyVersion: 1,
  };
}

const bot = {
  type: "bot",
  id: "bot-1",
  organizationId: "org-1",
  spaceId: "space-1",
  ownerUserId: "user-1",
} as const;

describe("system roles", () => {
  test("treats a Space guest as guest even when organization membership is member", () => {
    expect(systemRoleFor("member", "guest")).toBe("guest");
    expect(systemRoleFor("member", "member")).toBe("member");
    expect(systemRoleFor("admin", "guest")).toBe("admin");
  });

  test("lets a member manage their own bot but not another member's bot", () => {
    const viewer = subject("member", "member");
    expect(evaluateAuthorization(viewer, { action: "bot:manage", resource: bot }).allowed).toBe(
      true,
    );
    expect(
      evaluateAuthorization(viewer, {
        action: "bot:manage",
        resource: { ...bot, ownerUserId: "user-2" },
      }).allowed,
    ).toBe(false);
  });

  test("lets a member manage their own workflow but not another member's", () => {
    const viewer = subject("member", "member");
    const workflow = { ...bot, type: "workflow" };
    expect(
      evaluateAuthorization(viewer, { action: "workflow:manage", resource: workflow }).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(viewer, {
        action: "workflow:manage",
        resource: { ...workflow, ownerUserId: "user-2" },
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(subject("member", "guest"), {
        action: "workflow:run",
        resource: workflow,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(subject("admin", "admin"), {
        action: "workflow:manage",
        resource: { ...workflow, ownerUserId: "user-2" },
      }).allowed,
    ).toBe(true);
  });

  test("lets an admin manage another member's bot in the Space", () => {
    expect(
      evaluateAuthorization(subject("admin", "admin"), {
        action: "bot:manage",
        resource: bot,
      }).allowed,
    ).toBe(true);
  });

  test("lets a guest execute tools but not create bots", () => {
    const viewer = subject("member", "guest");
    expect(
      evaluateAuthorization(viewer, {
        action: "tool:execute",
        resource: { ...bot, type: "tool" },
      }).allowed,
    ).toBe(true);
    expect(evaluateAuthorization(viewer, { action: "bot:create", resource: bot }).allowed).toBe(
      false,
    );
  });

  test("grants draft and revision permissions with the ADR role scopes", () => {
    const actions = [
      "bot:draft:read",
      "bot:draft:write",
      "bot:revision:read",
      "bot:publish",
      "bot:rollback",
    ] as const;
    for (const action of actions) {
      for (const role of ["owner", "admin"] as const) {
        expect(
          evaluateAuthorization(subject(role, role), {
            action,
            resource: { ...bot, ownerUserId: "another-user" },
          }).allowed,
          `${role} ${action}`,
        ).toBe(true);
      }
      expect(
        evaluateAuthorization(subject("member", "member"), { action, resource: bot }).allowed,
      ).toBe(true);
      expect(
        evaluateAuthorization(subject("member", "member"), {
          action,
          resource: { ...bot, ownerUserId: "another-user" },
        }).allowed,
      ).toBe(false);
      expect(
        evaluateAuthorization(subject("member", "guest"), { action, resource: bot }).allowed,
      ).toBe(false);
    }
  });

  test("allows only the owner system role to delete the organization", () => {
    expect(
      evaluateAuthorization(subject("admin", "admin"), {
        action: "organization:delete",
        resource: { ...bot, type: "organization", ownerUserId: undefined, spaceId: undefined },
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(subject("owner", "owner"), {
        action: "organization:delete",
        resource: { ...bot, type: "organization", ownerUserId: undefined, spaceId: undefined },
      }).allowed,
    ).toBe(true);
  });
});

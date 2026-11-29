import type { AuthorizationSubject } from "@ella/contracts";
import { describe, expect, test } from "vitest";
import { evaluateAuthorization } from "./policy.js";

function makeSubject(overrides: Partial<AuthorizationSubject> = {}): AuthorizationSubject {
  return {
    userId: "user-1",
    organizationId: "org-1",
    spaceId: "space-1",
    organizationRole: "member",
    spaceRole: "member",
    roleIds: ["role-member"],
    departmentIds: [],
    permissions: [{ key: "bot:run", scope: "own" }],
    policyVersion: 3,
    ...overrides,
  };
}

const resource = {
  type: "bot",
  id: "bot-1",
  organizationId: "org-1",
  spaceId: "space-1",
  ownerUserId: "user-1",
  departmentId: "department-1",
} as const;

describe("evaluateAuthorization", () => {
  test("allows a permission whose scope matches the resource", () => {
    expect(evaluateAuthorization(makeSubject(), { action: "bot:run", resource })).toMatchObject({
      allowed: true,
      reasonCode: "allowed",
      policyVersion: 3,
    });
  });

  test("rejects a resource in another organization before checking permissions", () => {
    expect(
      evaluateAuthorization(makeSubject(), {
        action: "bot:run",
        resource: { ...resource, organizationId: "org-2" },
      }),
    ).toMatchObject({ allowed: false, reasonCode: "resource_mismatch" });
  });

  test("rejects a resource in another space", () => {
    expect(
      evaluateAuthorization(makeSubject(), {
        action: "bot:run",
        resource: { ...resource, spaceId: "space-2" },
      }),
    ).toMatchObject({ allowed: false, reasonCode: "resource_mismatch" });
  });

  test("rejects an action with no matching permission", () => {
    expect(evaluateAuthorization(makeSubject(), { action: "bot:delete", resource })).toMatchObject({
      allowed: false,
      reasonCode: "permission_missing",
    });
  });

  test("rejects an own-scoped permission for another owner's resource", () => {
    expect(
      evaluateAuthorization(makeSubject(), {
        action: "bot:run",
        resource: { ...resource, ownerUserId: "user-2" },
      }),
    ).toMatchObject({ allowed: false, reasonCode: "scope_mismatch" });
  });

  test("allows organization scope inside the subject organization", () => {
    expect(
      evaluateAuthorization(
        makeSubject({ permissions: [{ key: "audit:read", scope: "organization" }] }),
        { action: "audit:read", resource: { ...resource, ownerUserId: undefined } },
      ),
    ).toMatchObject({ allowed: true, reasonCode: "allowed" });
  });

  test("allows space scope inside the subject space", () => {
    expect(
      evaluateAuthorization(
        makeSubject({ permissions: [{ key: "tool:execute", scope: "space" }] }),
        { action: "tool:execute", resource: { ...resource, ownerUserId: undefined } },
      ),
    ).toMatchObject({ allowed: true, reasonCode: "allowed" });
  });

  test("allows department scope only for a resource in the subject's departments", () => {
    const subject = makeSubject({
      departmentIds: ["department-1"],
      permissions: [{ key: "bot:manage", scope: "department" }],
    });
    expect(evaluateAuthorization(subject, { action: "bot:manage", resource })).toMatchObject({
      allowed: true,
      reasonCode: "allowed",
    });
    expect(
      evaluateAuthorization(subject, {
        action: "bot:manage",
        resource: { ...resource, departmentId: "department-2" },
      }),
    ).toMatchObject({ allowed: false, reasonCode: "scope_mismatch" });
  });

  test("does not grant organization subjects platform-wide any scope", () => {
    expect(
      evaluateAuthorization(
        makeSubject({ permissions: [{ key: "organization:manage", scope: "any" }] }),
        { action: "organization:manage", resource },
      ),
    ).toMatchObject({ allowed: false, reasonCode: "scope_mismatch" });
  });

  test("requires owner for organization deletion even when a custom role grants it", () => {
    const subject = makeSubject({
      organizationRole: "member",
      permissions: [{ key: "organization:delete", scope: "organization" }],
    });
    expect(
      evaluateAuthorization(subject, { action: "organization:delete", resource }),
    ).toMatchObject({ allowed: false, reasonCode: "owner_required" });
  });

  test("allows an owner with organization deletion permission", () => {
    const subject = makeSubject({
      organizationRole: "owner",
      permissions: [{ key: "organization:delete", scope: "organization" }],
    });
    expect(
      evaluateAuthorization(subject, { action: "organization:delete", resource }),
    ).toMatchObject({ allowed: true, reasonCode: "allowed" });
  });

  test("unions permissions from multiple roles without widening their scopes", () => {
    const subject = makeSubject({
      roleIds: ["role-reader", "role-editor"],
      permissions: [
        { key: "audit:read", scope: "organization" },
        { key: "bot:manage", scope: "own" },
      ],
    });
    expect(evaluateAuthorization(subject, { action: "bot:manage", resource })).toMatchObject({
      allowed: true,
      reasonCode: "allowed",
    });
    expect(evaluateAuthorization(subject, { action: "audit:read", resource })).toMatchObject({
      allowed: true,
      reasonCode: "allowed",
    });
    expect(
      evaluateAuthorization(subject, {
        action: "bot:manage",
        resource: { ...resource, ownerUserId: "user-2" },
      }),
    ).toMatchObject({ allowed: false, reasonCode: "scope_mismatch" });
  });
});

import { describe, expect, test } from "vitest";
import { buildAuthorizationSubject } from "./subject.js";

const identity = {
  userId: "user-1",
  organizationId: "org-1",
  spaceId: "space-1",
  organizationRole: "member",
  spaceRole: "member",
  memberId: "member-1",
} as const;

describe("buildAuthorizationSubject", () => {
  test("uses the Space guest ceiling for a guest in an organization membership", () => {
    const subject = buildAuthorizationSubject({
      identity: { ...identity, spaceRole: "guest" },
      systemRole: { id: "role-guest", organizationId: "org-1", key: "guest" },
      customRoles: [],
      departments: [],
      policyVersion: 4,
    });

    expect(subject).toMatchObject({
      organizationRole: "member",
      spaceRole: "guest",
      roleIds: ["role-guest"],
      policyVersion: 4,
    });
    expect(subject?.permissions).toContainEqual({ key: "tool:execute", scope: "space" });
    expect(subject?.permissions).not.toContainEqual({ key: "bot:create", scope: "space" });
  });

  test("adds valid custom role grants and keeps the system role", () => {
    const subject = buildAuthorizationSubject({
      identity,
      systemRole: { id: "role-member", organizationId: "org-1", key: "member" },
      customRoles: [
        {
          id: "role-support",
          organizationId: "org-1",
          permissions: [{ permissionKey: "bot:manage", scope: "space" }],
        },
      ],
      departments: [{ departmentId: "department-1", organizationId: "org-1" }],
      policyVersion: 7,
    });

    expect(subject?.roleIds).toEqual(["role-member", "role-support"]);
    expect(subject?.departmentIds).toEqual(["department-1"]);
    expect(subject?.permissions).toContainEqual({ key: "bot:manage", scope: "space" });
  });

  test("ignores roles and departments from another organization", () => {
    const subject = buildAuthorizationSubject({
      identity,
      systemRole: { id: "role-member", organizationId: "org-1", key: "member" },
      customRoles: [
        {
          id: "role-other",
          organizationId: "org-2",
          permissions: [{ permissionKey: "organization:delete", scope: "organization" }],
        },
      ],
      departments: [{ departmentId: "department-other", organizationId: "org-2" }],
      policyVersion: 1,
    });

    expect(subject?.roleIds).toEqual(["role-member"]);
    expect(subject?.departmentIds).toEqual([]);
    expect(subject?.permissions).not.toContainEqual({
      key: "organization:delete",
      scope: "organization",
    });
  });

  test("drops malformed custom grants instead of failing the whole subject", () => {
    const subject = buildAuthorizationSubject({
      identity,
      systemRole: { id: "role-member", organizationId: "org-1", key: "member" },
      customRoles: [
        {
          id: "role-broken",
          organizationId: "org-1",
          permissions: [{ permissionKey: "tool:unknown", scope: "space" }],
        },
      ],
      departments: [],
      policyVersion: 1,
    });

    expect(subject?.roleIds).toContain("role-broken");
    expect(subject?.permissions.some((permission) => permission.key === "bot:run")).toBe(true);
    expect(subject?.permissions).not.toContainEqual({ key: "tool:unknown", scope: "space" });
  });

  test("uses a stable synthetic system role id before an organization is seeded", () => {
    const subject = buildAuthorizationSubject({
      identity,
      systemRole: null,
      customRoles: [],
      departments: [],
      policyVersion: 1,
    });

    expect(subject?.roleIds).toEqual(["system:member"]);
  });
});

import { describe, expect, test } from "vitest";
import { appContract } from "../rpc/app-contract.js";
import {
  AuthorizationPermissionSchema,
  AuthorizationRequestSchema,
  AuthorizationSubjectSchema,
  CreateAuthorizationDepartmentInputSchema,
  CreateAuthorizationRoleInputSchema,
  RunAuthorizationSnapshotSchema,
  UpdateAuthorizationDepartmentInputSchema,
  UpdateAuthorizationRoleInputSchema,
} from "./authorization.js";

describe("authorization contracts", () => {
  test("accepts the Agent draft and revision permission keys", () => {
    for (const key of [
      "bot:draft:read",
      "bot:draft:write",
      "bot:revision:read",
      "bot:publish",
      "bot:rollback",
    ]) {
      expect(AuthorizationPermissionSchema.safeParse({ key, scope: "own" }).success).toBe(true);
    }
  });

  test("rejects an unknown permission key at the API boundary", () => {
    expect(
      AuthorizationPermissionSchema.safeParse({ key: "tool:unknown", scope: "space" }).success,
    ).toBe(false);
  });

  test("rejects an unknown authorization scope", () => {
    expect(
      AuthorizationPermissionSchema.safeParse({ key: "tool:execute", scope: "everywhere" }).success,
    ).toBe(false);
  });

  test("requires a positive authorization policy version", () => {
    expect(
      AuthorizationSubjectSchema.safeParse({
        userId: "user-1",
        organizationId: "org-1",
        spaceId: "space-1",
        organizationRole: "member",
        spaceRole: "member",
        roleIds: [],
        departmentIds: [],
        permissions: [],
        policyVersion: 0,
      }).success,
    ).toBe(false);
  });

  test("accepts a complete authorization request", () => {
    expect(
      AuthorizationRequestSchema.safeParse({
        action: "tool:execute",
        resource: {
          type: "tool",
          id: "tool-1",
          organizationId: "org-1",
          spaceId: "space-1",
        },
        runId: "run-1",
        toolName: "send_message",
      }).success,
    ).toBe(true);
  });

  test("validates custom role input without allowing owner-only or platform grants", () => {
    const valid = {
      key: "support",
      name: "Support",
      permissions: [{ key: "tool:use", scope: "space" }],
    };
    expect(CreateAuthorizationRoleInputSchema.safeParse(valid).success).toBe(true);
    expect(
      CreateAuthorizationRoleInputSchema.safeParse({
        ...valid,
        permissions: [{ key: "organization:delete", scope: "organization" }],
      }).success,
    ).toBe(false);
    expect(
      CreateAuthorizationRoleInputSchema.safeParse({
        ...valid,
        permissions: [{ key: "tool:use", scope: "any" }],
      }).success,
    ).toBe(false);
    expect(CreateAuthorizationRoleInputSchema.safeParse({ ...valid, key: "Owner" }).success).toBe(
      false,
    );
    expect(
      UpdateAuthorizationRoleInputSchema.safeParse({
        id: "role-1",
        permissions: valid.permissions,
      }).success,
    ).toBe(true);
  });

  test("validates department names and rejects self-parenting", () => {
    expect(
      CreateAuthorizationDepartmentInputSchema.safeParse({ name: "Support", parentId: "org" })
        .success,
    ).toBe(true);
    expect(
      UpdateAuthorizationDepartmentInputSchema.safeParse({ id: "dept-1", parentId: "dept-1" })
        .success,
    ).toBe(false);
    expect(
      UpdateAuthorizationDepartmentInputSchema.safeParse({ id: "dept-1", name: " " }).success,
    ).toBe(false);
  });

  test("captures the fixed authorization ceiling for a run", () => {
    const snapshot = {
      version: 2,
      organizationId: "org-1",
      spaceId: "space-1",
      actorUserId: "user-1",
      botId: "bot-1",
      roleIds: ["system:org-1:member"],
      departmentIds: [],
      effectivePermissions: [{ key: "tool:use", scope: "space" }],
      policyVersion: 4,
      capturedAt: "2026-11-28T00:00:00.000Z",
    };
    expect(RunAuthorizationSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(RunAuthorizationSnapshotSchema.safeParse({ ...snapshot, version: 1 }).success).toBe(
      false,
    );
    expect(
      RunAuthorizationSnapshotSchema.safeParse({
        ...snapshot,
        effectivePermissions: [{ key: "tool:unknown", scope: "space" }],
      }).success,
    ).toBe(false);
  });

  test("exposes organization authorization management through validated shared RPC contracts", () => {
    const authorization = appContract.organizations.authorization;
    const createRole = authorization.roles.create["~orpc"].inputSchema!;
    expect(
      createRole.safeParse({
        organizationId: "org-1",
        key: "support",
        name: "Support",
        permissions: [{ key: "bot:manage", scope: "space" }],
      }).success,
    ).toBe(true);
    expect(
      createRole.safeParse({
        organizationId: "org-1",
        key: "support",
        name: "Support",
        permissions: [{ key: "organization:delete", scope: "organization" }],
      }).success,
    ).toBe(false);
    expect(
      authorization.departments.update["~orpc"].inputSchema!.safeParse({
        organizationId: "org-1",
        id: "department-1",
        parentId: "department-1",
      }).success,
    ).toBe(false);
    expect(
      authorization.members.assignRole["~orpc"].inputSchema!.safeParse({
        organizationId: "org-1",
        memberId: "member-1",
        roleId: "role-1",
      }).success,
    ).toBe(true);
    expect(authorization.roles.list["~orpc"].outputSchema).toBeDefined();
    expect(authorization.departments.list["~orpc"].outputSchema).toBeDefined();
    expect(authorization.members.list["~orpc"].outputSchema).toBeDefined();
  });
});

import { systemRolePermissions } from "@ella/core";
import { describe, expect, it, vi } from "vitest";
import { ensureOrganizationAuthorization } from "./seeding.js";

describe("ensureOrganizationAuthorization", () => {
  it("seeds the four system roles, their grants, and policy version idempotently", async () => {
    const authorizationRole = { createMany: vi.fn().mockResolvedValue({ count: 4 }) };
    const authorizationRolePermission = {
      createMany: vi.fn().mockResolvedValue({ count: 20 }),
    };
    const authorizationPolicyState = {
      upsert: vi.fn().mockResolvedValue({ version: 1 }),
    };
    const db = { authorizationRole, authorizationRolePermission, authorizationPolicyState };

    const seedingDb = db as unknown as Parameters<typeof ensureOrganizationAuthorization>[0];
    await ensureOrganizationAuthorization(seedingDb, "organization-1");
    await ensureOrganizationAuthorization(seedingDb, "organization-1");

    const roles = authorizationRole.createMany.mock.calls[0]![0].data;
    expect(roles.map((role: { key: string }) => role.key)).toEqual([
      "owner",
      "admin",
      "member",
      "guest",
    ]);
    expect(roles).toContainEqual(
      expect.objectContaining({
        id: "system:organization-1:owner",
        organizationId: "organization-1",
        kind: "system",
      }),
    );
    expect(authorizationRole.createMany).toHaveBeenCalledWith({
      data: roles,
      skipDuplicates: true,
    });
    const grants = authorizationRolePermission.createMany.mock.calls[0]![0].data;
    for (const role of ["owner", "admin", "member", "guest"] as const) {
      expect(grants).toEqual(
        expect.arrayContaining(
          systemRolePermissions(role).map((permission) =>
            expect.objectContaining({
              roleId: `system:organization-1:${role}`,
              permissionKey: permission.key,
              scope: permission.scope,
            }),
          ),
        ),
      );
    }
    expect(authorizationRolePermission.createMany).toHaveBeenCalledWith({
      data: grants,
      skipDuplicates: true,
    });
    expect(authorizationPolicyState.upsert).toHaveBeenCalledWith({
      where: { organizationId: "organization-1" },
      create: { organizationId: "organization-1", version: 1 },
      update: {},
      select: { version: true },
    });
  });
});

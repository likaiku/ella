import { ADMIN_PERMISSION_VALUES, ADMIN_PERMISSIONS } from "@ella/contracts";
import { ClientError } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it } from "vitest";
import { isAdmin, requireAdmin, requireAdminPermission, resolveAdminAccess } from "./admins.js";

const environment = "operator@example.test";
const granted = "granted@example.test";

function setup() {
  const users = [
    { id: "verified", email: environment, emailVerified: true, deactivatedAt: null as Date | null },
    { id: "unverified", email: environment, emailVerified: false, deactivatedAt: null },
    { id: "granted", email: granted, emailVerified: true, deactivatedAt: null },
  ];
  const grants: Array<Record<string, unknown>> = [];
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        users.find((user) => user.id === where.id) ?? null,
    },
    adminGrant: {
      findUnique: async ({ where }: { where: { userId: string } }) =>
        grants.find((grant) => grant.userId === where.userId) ?? null,
      upsert: async ({ create, update }: { create: object; update: object }) => {
        let row = grants.find((grant) => grant.userId === (create as { userId: string }).userId);
        if (!row) {
          row = { createdAt: new Date(), updatedAt: new Date(), ...create };
          grants.push(row);
        } else Object.assign(row, update, { updatedAt: new Date() });
        return row;
      },
      deleteMany: async ({ where }: { where: { userId: string } }) => {
        const index = grants.findIndex((grant) => grant.userId === where.userId);
        if (index < 0) return { count: 0 };
        grants.splice(index, 1);
        return { count: 1 };
      },
    },
  } as unknown as PrismaClient;
  const deps = { prisma, env: { adminEmails: [environment.toUpperCase()] } as never };
  return { deps, grants };
}

describe("platform admin access", () => {
  it("requires a listed, verified email for implicit access", async () => {
    const { deps } = setup();
    expect(await isAdmin(deps, "verified")).toBe(true);
    expect(await isAdmin(deps, "unverified")).toBe(false);
    expect(await isAdmin({ prisma: deps.prisma, env: {} as never }, "verified")).toBe(false);
  });

  it("resolves environment access with every permission", async () => {
    const { deps } = setup();
    await expect(resolveAdminAccess(deps, "verified")).resolves.toEqual({
      role: "super_admin",
      permissions: [...ADMIN_PERMISSION_VALUES],
      source: "environment",
    });
  });

  it("keeps environment access ahead of a narrower grant and ignores deactivated accounts", async () => {
    const { deps, grants } = setup();
    grants.push({
      userId: "verified",
      role: "admin",
      permissions: [ADMIN_PERMISSIONS.USERS_READ],
      expiresAt: null,
    });
    await expect(resolveAdminAccess(deps, "verified")).resolves.toMatchObject({
      role: "super_admin",
      source: "environment",
      permissions: expect.arrayContaining([ADMIN_PERMISSIONS.SETTINGS_MANAGE]),
    });
    const user = await deps.prisma.user.findUnique({ where: { id: "verified" } });
    if (!user) throw new Error("Missing fixture user");
    user.deactivatedAt = new Date();
    await expect(resolveAdminAccess(deps, "verified")).resolves.toBeNull();
  });

  it("accepts an unexpired explicit grant and checks each action", async () => {
    const { deps, grants } = setup();
    grants.push({
      userId: "granted",
      role: "admin",
      permissions: [ADMIN_PERMISSIONS.USERS_READ],
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(
      requireAdminPermission(deps, "granted", ADMIN_PERMISSIONS.USERS_READ),
    ).resolves.toEqual({
      role: "admin",
      permissions: [ADMIN_PERMISSIONS.USERS_READ],
      source: "grant",
    });
    await expect(
      requireAdminPermission(deps, "granted", ADMIN_PERMISSIONS.DEVICES_REVOKE),
    ).rejects.toBeInstanceOf(ClientError);
    await expect(requireAdmin(deps, "granted")).resolves.toBeDefined();
  });

  it("refuses a super administrator grant that does not carry every permission", async () => {
    const { deps, grants } = setup();
    grants.push({
      userId: "granted",
      role: "super_admin",
      permissions: [ADMIN_PERMISSIONS.USERS_READ],
      expiresAt: null,
    });
    await expect(resolveAdminAccess(deps, "granted")).resolves.toBeNull();
  });

  it("refuses malformed stored grants instead of broadening access", async () => {
    const { deps, grants } = setup();
    for (const grant of [
      { role: "owner", permissions: [ADMIN_PERMISSIONS.USERS_READ] },
      { role: "admin", permissions: ["admin.unknown"] },
    ]) {
      grants.push({ userId: "granted", ...grant, expiresAt: null });
      await expect(resolveAdminAccess(deps, "granted")).resolves.toBeNull();
    }
  });

  it("refuses missing and expired grants with a domain error", async () => {
    const { deps, grants } = setup();
    await expect(requireAdmin(deps, "missing")).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "FORBIDDEN",
    });
    grants.push({ userId: "granted", role: "admin", permissions: [], expiresAt: new Date(0) });
    await expect(requireAdmin(deps, "granted")).rejects.toBeInstanceOf(ClientError);
  });
});

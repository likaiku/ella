import { ADMIN_PERMISSION_VALUES } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  cancelAdminRun,
  grantAdmin,
  listAdminGrants,
  revokeAdmin,
  revokeAdminDevice,
} from "./writes.js";

function setup() {
  const device = { id: "device-1", userId: "u1", revokedAt: null as Date | null };
  const run = {
    id: "run-1",
    taskId: "task-1",
    userId: "u1",
    spaceId: "space-1",
    status: "running",
  };
  const target = {
    id: "u2",
    name: "Target",
    email: "target@example.test",
    emailVerified: true,
    deactivatedAt: null as Date | null,
  };
  const tx = {
    $queryRaw: vi.fn(async () => [{ lock: "platform-admin-revocation" }]),
    userDevice: {
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; revokedAt: null };
          data: { revokedAt: Date; revokedBy: string };
        }) => {
          if (where.id !== device.id || device.revokedAt) return { count: 0 };
          device.revokedAt = data.revokedAt;
          return { count: 1 };
        },
      ),
    },
    run: {
      findFirst: vi.fn(async (): Promise<typeof run | null> => run),
      findMany: vi.fn(async () => [run]),
      updateManyAndReturn: vi.fn(async () => [{ id: run.id }]),
    },
    attempt: { updateMany: vi.fn(async () => ({ count: 1 })) },
    task: { updateMany: vi.fn(async () => ({ count: 1 })) },
    externalEffect: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    message: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
    botRunTurnCheckpoint: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    computerExecutionLease: { findMany: vi.fn(async () => []) },
  };
  const grants: Array<Record<string, unknown>> = [];
  const users = [
    target,
    {
      id: "u1",
      name: "Operator",
      email: "operator@example.test",
      emailVerified: true,
      deactivatedAt: null,
    },
  ];
  const db = {
    user: {
      findUnique: vi.fn(
        async ({ where }: { where: { id?: string; email?: string } }) =>
          users.find(
            (user) =>
              user.id === where.id || user.email.toLowerCase() === where.email?.toLowerCase(),
          ) ?? null,
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where?: {
            emailVerified?: boolean;
            deactivatedAt?: null;
            OR?: Array<{ id?: { in: string[] }; email?: { in: string[] } }>;
          };
        } = {}) => {
          if (!where) return users;
          return users.filter((user) => {
            if (where.emailVerified === true && !user.emailVerified) return false;
            if (where.deactivatedAt === null && user.deactivatedAt) return false;
            if (!where.OR) return true;
            return where.OR.some((condition) => {
              if (condition.id?.in && !condition.id.in.includes(user.id)) return false;
              if (condition.email?.in && !condition.email.in.includes(user.email.toLowerCase()))
                return false;
              return true;
            });
          });
        },
      ),
    },
    adminGrant: {
      findUnique: vi.fn(
        async ({ where }: { where: { userId: string } }) =>
          grants.find((row) => row.userId === where.userId) ?? null,
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where?: {
            role?: string;
            userId?: { not: string };
            OR?: Array<{ expiresAt: null } | { expiresAt: { gt: Date } }>;
          };
        } = {}) => {
          if (!where) return grants;
          return grants.filter((row) => {
            if (where.role && row.role !== where.role) return false;
            if (where.userId?.not === row.userId) return false;
            if (
              where.OR &&
              !where.OR.some((condition) =>
                condition.expiresAt === null
                  ? row.expiresAt === null
                  : row.expiresAt instanceof Date && row.expiresAt > condition.expiresAt.gt,
              )
            )
              return false;
            return true;
          });
        },
      ),
      upsert: vi.fn(
        async ({
          create,
          update,
        }: {
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          let row = grants.find((item) => item.userId === create.userId);
          if (row) Object.assign(row, update);
          else {
            row = { createdAt: new Date(), updatedAt: new Date(), ...create };
            grants.push(row);
          }
          return { ...row, user: users.find((user) => user.id === row.userId) };
        },
      ), // select projection includes the account labels
      deleteMany: vi.fn(async ({ where }: { where: { userId: string } }) => {
        const index = grants.findIndex((row) => row.userId === where.userId);
        if (index < 0) return { count: 0 };
        grants.splice(index, 1);
        return { count: 1 };
      }),
    },
    userDevice: tx.userDevice,
    $transaction: vi.fn(
      async (work: (client: typeof tx & Record<string, unknown>) => Promise<unknown>) =>
        work({ ...tx, user: db.user, adminGrant: db.adminGrant }),
    ),
  };
  return { db, tx, device, run, grants, users, target };
}

describe("platform admin writes", () => {
  it("revokes a device once with admin attribution", async () => {
    const { db } = setup();
    await expect(
      revokeAdminDevice(db as never, {
        id: "device-1",
        actorId: "admin",
        reason: "confirmed lost",
      }),
    ).resolves.toEqual({ ok: true });
    expect(db.userDevice.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "device-1", revokedAt: null },
      data: { revokedBy: "admin" },
    });
    await expect(
      revokeAdminDevice(db as never, {
        id: "device-1",
        actorId: "admin",
        reason: "confirmed lost",
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
  });

  it("cancels through shared run cleanup without writing messages", async () => {
    const { db, tx } = setup();
    await expect(cancelAdminRun(db as never, { id: "run-1" })).resolves.toMatchObject({
      ok: true,
      runIds: ["run-1"],
    });
    expect(tx.run.updateManyAndReturn).toHaveBeenCalledOnce();
    expect(tx.attempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "cancelled" }) }),
    );
    expect(tx.message.updateMany).not.toHaveBeenCalled();
  });

  it("keeps a run that finishes between the admin read and cancellation", async () => {
    const { db, tx } = setup();
    tx.run.updateManyAndReturn.mockResolvedValue([]);
    await expect(cancelAdminRun(db as never, { id: "run-1" })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    expect(tx.attempt.updateMany).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("reports missing runs instead of claiming cancellation", async () => {
    const { db, tx } = setup();
    tx.run.findFirst.mockResolvedValue(null);
    await expect(cancelAdminRun(db as never, { id: "missing" })).rejects.toMatchObject({
      kind: "NOT_FOUND",
    });
  });

  it("grants only verified existing users and refuses escalation", async () => {
    const { db, target, users } = setup();
    await expect(
      grantAdmin(db as never, {
        actorId: "u1",
        actorRole: "super_admin",
        actorPermissions: ["admin.users.read"],
        email: target.email,
        role: "admin",
        permissions: ["admin.users.read"],
        expiresAt: null,
      }),
    ).resolves.toMatchObject({ userId: "u2", source: "grant" });
    await expect(
      grantAdmin(db as never, {
        actorId: "u1",
        actorRole: "super_admin",
        actorPermissions: ["admin.users.read"],
        email: target.email,
        role: "admin",
        permissions: ["admin.settings.manage"],
        expiresAt: null,
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    target.emailVerified = false;
    await expect(
      grantAdmin(db as never, {
        actorId: "u1",
        actorRole: "super_admin",
        actorPermissions: ["admin.users.read"],
        email: target.email,
        role: "admin",
        permissions: [],
        expiresAt: null,
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    users.push({
      id: "deactivated",
      name: "Off",
      email: "off@example.test",
      emailVerified: true,
      deactivatedAt: new Date(),
    });
    await expect(
      grantAdmin(db as never, {
        actorId: "u1",
        actorRole: "super_admin",
        actorPermissions: ["admin.users.read"],
        email: "off@example.test",
        role: "admin",
        permissions: [],
        expiresAt: null,
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  });

  it("requires future expiries and a super administrator actor", async () => {
    const { db, target } = setup();
    const base = {
      actorId: "u1",
      actorRole: "super_admin" as const,
      actorPermissions: ["admin.settings.manage", "admin.users.read"],
      email: target.email,
      role: "admin" as const,
      permissions: ["admin.users.read"],
      expiresAt: null,
    };
    await expect(
      grantAdmin(db as never, { ...base, expiresAt: new Date(0) }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(grantAdmin(db as never, { ...base, actorRole: "admin" })).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
    await expect(
      grantAdmin(db as never, { ...base, role: "super_admin", permissions: [] }),
    ).resolves.toMatchObject({
      role: "super_admin",
      permissions: [...ADMIN_PERMISSION_VALUES],
    });
    expect(db.adminGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ permissions: [...ADMIN_PERMISSION_VALUES] }),
      }),
    );
  });

  it("lists environment admins before active grants and cannot revoke them", async () => {
    const { db, grants } = setup();
    grants.push({
      userId: "u2",
      role: "admin",
      permissions: ["admin.users.read"],
      expiresAt: null,
      createdAt: new Date(),
    });
    const result = await listAdminGrants(db as never, {
      environmentEmails: ["operator@example.test"],
    });
    expect(result).toEqual([
      expect.objectContaining({ userId: "u1", source: "environment", role: "super_admin" }),
      expect.objectContaining({ userId: "u2", source: "grant", role: "admin" }),
    ]);
    await expect(
      revokeAdmin(db as never, {
        userId: "u1",
        actorId: "operator",
        environmentEmails: ["operator@example.test"],
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      revokeAdmin(db as never, { userId: "u2", actorId: "operator", environmentEmails: [] }),
    ).resolves.toEqual({ ok: true });
    grants.push({
      userId: "u2",
      role: "admin",
      permissions: [],
      expiresAt: new Date(0),
      createdAt: new Date(),
    });
    expect(
      await listAdminGrants(db as never, { environmentEmails: ["operator@example.test"] }),
    ).toEqual([
      expect.objectContaining({ userId: "u1", source: "environment", role: "super_admin" }),
    ]);
  });

  it("omits malformed administrator grants from the access list", async () => {
    const { db, grants, users } = setup();
    users.push({
      id: "u3",
      name: "Malformed",
      email: "malformed@example.test",
      emailVerified: true,
      deactivatedAt: null,
    });
    grants.push(
      {
        userId: "u2",
        role: "admin",
        permissions: ["admin.users.read"],
        expiresAt: null,
        createdAt: new Date(),
      },
      {
        userId: "u3",
        role: "super_admin",
        permissions: ["admin.users.read"],
        expiresAt: null,
        createdAt: new Date(),
      },
    );
    const result = await listAdminGrants(db as never, { environmentEmails: [] });
    expect(result).toEqual([expect.objectContaining({ userId: "u2", role: "admin" })]);
  });

  it("refuses self-revocation before deleting the actor's grant", async () => {
    const { db, grants } = setup();
    grants.push({
      userId: "u2",
      role: "super_admin",
      permissions: [...ADMIN_PERMISSION_VALUES],
      expiresAt: null,
      createdAt: new Date(),
    });
    await expect(
      revokeAdmin(db as never, { userId: "u2", actorId: "u2", environmentEmails: [] }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(grants).toHaveLength(1);
    expect(db.adminGrant.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses to remove the last active explicit super administrator without recovery", async () => {
    const { db, grants, users } = setup();
    grants.push({
      userId: "u2",
      role: "super_admin",
      permissions: [...ADMIN_PERMISSION_VALUES],
      expiresAt: null,
      createdAt: new Date(),
    });
    await expect(
      revokeAdmin(db as never, { userId: "u2", actorId: "operator", environmentEmails: [] }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(grants).toHaveLength(1);
    expect(db.adminGrant.deleteMany).not.toHaveBeenCalled();

    users[1]!.emailVerified = false;
    await expect(
      revokeAdmin(db as never, {
        userId: "u2",
        actorId: "operator",
        environmentEmails: ["operator@example.test"],
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(grants).toHaveLength(1);
  });

  it("does not count a malformed narrow super administrator grant as recovery access", async () => {
    const { db, grants } = setup();
    grants.push(
      {
        userId: "u2",
        role: "super_admin",
        permissions: [...ADMIN_PERMISSION_VALUES],
        expiresAt: null,
        createdAt: new Date(),
      },
      {
        userId: "u1",
        role: "super_admin",
        permissions: ["admin.users.read"],
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      },
    );
    await expect(
      revokeAdmin(db as never, { userId: "u2", actorId: "u1", environmentEmails: [] }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(grants).toHaveLength(2);
    expect(db.adminGrant.deleteMany).not.toHaveBeenCalled();
  });

  it("allows revocation with another explicit or usable environment super administrator", async () => {
    const { db, grants, tx } = setup();
    grants.push(
      {
        userId: "u2",
        role: "super_admin",
        permissions: [...ADMIN_PERMISSION_VALUES],
        expiresAt: null,
        createdAt: new Date(),
      },
      {
        userId: "u1",
        role: "super_admin",
        permissions: [...ADMIN_PERMISSION_VALUES],
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      },
    );
    await expect(
      revokeAdmin(db as never, { userId: "u2", actorId: "u1", environmentEmails: [] }),
    ).resolves.toEqual({ ok: true });
    expect(tx.$queryRaw).toHaveBeenCalledOnce();

    grants.length = 0;
    grants.push({
      userId: "u2",
      role: "super_admin",
      permissions: [...ADMIN_PERMISSION_VALUES],
      expiresAt: null,
      createdAt: new Date(),
    });
    await expect(
      revokeAdmin(db as never, {
        userId: "u2",
        actorId: "u1",
        environmentEmails: ["operator@example.test"],
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("allows another super administrator to revoke a normal administrator", async () => {
    const { db, grants } = setup();
    grants.push({
      userId: "u2",
      role: "admin",
      permissions: [ADMIN_PERMISSION_VALUES[0]!],
      expiresAt: null,
      createdAt: new Date(),
    });
    await expect(
      revokeAdmin(db as never, { userId: "u2", actorId: "u1", environmentEmails: [] }),
    ).resolves.toEqual({ ok: true });
  });
});

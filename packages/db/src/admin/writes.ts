import type { AdminGrantView, AdminRole } from "@ella/contracts";
import { ADMIN_PERMISSION_VALUES, AdminAccessSchema } from "@ella/contracts";
import { ClientError } from "@ella/core";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { cancelRunsInTransaction } from "../runs/cancel-runs.js";

type Db = Pick<PrismaClient, "user" | "adminGrant" | "userDevice" | "$transaction">;

export function revokeAdminDevice(db: Db, input: { id: string; actorId: string; reason: string }) {
  return runAsSystem("revoke a platform user's device", async () => {
    const now = new Date();
    const { count } = await db.userDevice.updateMany({
      where: { id: input.id, revokedAt: null },
      data: { revokedAt: now, revokedBy: "admin" },
    });
    if (!count) throw new ClientError("CONFLICT", "Device is missing or already revoked");
    return { ok: true as const };
  });
}

export function cancelAdminRun(db: Pick<PrismaClient, "$transaction">, input: { id: string }) {
  return runAsSystem("cancel a platform run", async () => {
    const result = await db.$transaction(async (tx) => {
      const run = await tx.run.findFirst({
        where: { id: input.id },
        select: { id: true, taskId: true, userId: true, spaceId: true },
      });
      if (!run) throw new ClientError("NOT_FOUND", "Run not found");
      const leases = await tx.computerExecutionLease.findMany({
        where: { runId: { in: [run.id] } },
        select: { computerId: true, botId: true, runId: true, fence: true },
      });
      const computers = leases.length
        ? await tx.computer.findMany({
            where: { id: { in: [...new Set(leases.map((lease) => lease.computerId))] } },
            select: { id: true, homeKey: true, kind: true, providerRef: true },
          })
        : [];
      const cancelled = await cancelRunsInTransaction(tx, [run], new Date());
      if (!cancelled.length) throw new ClientError("CONFLICT", "Run already finished");
      return {
        runIds: cancelled.map((item) => item.id),
        spaceIds: cancelled.map((item) => item.spaceId),
        runs: cancelled,
        computers,
        leases,
      };
    });
    return { ok: true as const, ...result };
  });
}

function environmentEmails(emails: string[]) {
  return new Set(emails.map((email) => email.trim().toLowerCase()));
}

function environmentAdmin(
  row: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    deactivatedAt: Date | null;
  },
  emails: ReadonlySet<string>,
  permissions: string[],
): AdminGrantView | null {
  if (!row.emailVerified || row.deactivatedAt || !emails.has(row.email.trim().toLowerCase()))
    return null;
  return {
    userId: row.id,
    name: row.name,
    email: row.email,
    role: "super_admin",
    permissions,
    expiresAt: null,
    createdAt: new Date(0).toISOString(),
    source: "environment",
  };
}

function storedGrantAccess(row: { role: string; permissions: string[] }) {
  const access = AdminAccessSchema.safeParse({
    role: row.role,
    permissions: row.permissions,
    source: "grant",
  });
  return access.success ? access.data : null;
}

export function listAdminGrants(db: Db, input: { environmentEmails: string[] }) {
  return runAsSystem("list platform administrators", async () => {
    const [users, grants] = await Promise.all([
      db.user.findMany({
        where: { emailVerified: true, deactivatedAt: null },
        select: { id: true, name: true, email: true, emailVerified: true, deactivatedAt: true },
        orderBy: { email: "asc" },
      }),
      db.adminGrant.findMany({
        select: { userId: true, role: true, permissions: true, expiresAt: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    const implicitEmails = environmentEmails(input.environmentEmails);
    const items: AdminGrantView[] = users.flatMap((user) => {
      const implicit = environmentAdmin(user, implicitEmails, [...ADMIN_PERMISSION_VALUES]);
      if (implicit) return [implicit];
      const grant = grants.find(
        (row) => row.userId === user.id && (!row.expiresAt || row.expiresAt.getTime() > Date.now()),
      );
      if (!grant) return [];
      const access = storedGrantAccess(grant);
      return access
        ? [
            {
              userId: user.id,
              name: user.name,
              email: user.email,
              role: access.role,
              permissions: access.permissions,
              expiresAt: grant.expiresAt?.toISOString() ?? null,
              createdAt: grant.createdAt.toISOString(),
              source: "grant" as const,
            },
          ]
        : [];
    });
    return items.sort(
      (a, b) =>
        Number(b.source === "environment") - Number(a.source === "environment") ||
        a.email.localeCompare(b.email),
    );
  });
}

export function grantAdmin(
  db: Db,
  input: {
    actorId: string;
    actorRole: AdminRole;
    actorPermissions: string[];
    email: string;
    role: AdminRole;
    permissions: string[];
    expiresAt: Date | null;
  },
) {
  return runAsSystem("grant platform administrator access", async () => {
    if (input.actorRole !== "super_admin")
      throw new ClientError("FORBIDDEN", "Super administrator access required");
    if (
      input.permissions.some((permission) => !ADMIN_PERMISSION_VALUES.includes(permission as never))
    )
      throw new ClientError("BAD_REQUEST", "Unknown administrator permission");
    if (
      input.role !== "super_admin" &&
      input.permissions.some((permission) => !input.actorPermissions.includes(permission))
    )
      throw new ClientError("FORBIDDEN", "Cannot grant permissions you do not hold");
    if (input.expiresAt && input.expiresAt.getTime() <= Date.now())
      throw new ClientError("BAD_REQUEST", "Grant expiry must be in the future");
    const user = await db.user.findUnique({
      where: { email: input.email.trim().toLowerCase() },
      select: { id: true, emailVerified: true, deactivatedAt: true },
    });
    if (!user?.emailVerified || user.deactivatedAt)
      throw new ClientError("BAD_REQUEST", "Choose an existing verified active user");
    const data = {
      role: input.role,
      permissions: input.role === "super_admin" ? [...ADMIN_PERMISSION_VALUES] : input.permissions,
      expiresAt: input.expiresAt,
      createdById: input.actorId,
    };
    const grant = await db.adminGrant.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...data },
      update: data,
      select: {
        userId: true,
        role: true,
        permissions: true,
        expiresAt: true,
        createdAt: true,
        user: { select: { name: true, email: true } },
      },
    });
    return {
      userId: grant.userId,
      name: grant.user.name,
      email: grant.user.email,
      role: grant.role as AdminRole,
      permissions: grant.permissions,
      expiresAt: grant.expiresAt?.toISOString() ?? null,
      createdAt: grant.createdAt.toISOString(),
      source: "grant" as const,
    };
  });
}

export function revokeAdmin(
  db: Db,
  input: { userId: string; actorId: string; environmentEmails: string[] },
) {
  return runAsSystem("revoke platform administrator access", async () => {
    if (input.userId === input.actorId)
      throw new ClientError("FORBIDDEN", "Administrators cannot revoke their own grant");
    return db.$transaction(async (tx) => {
      const emails = environmentEmails(input.environmentEmails);
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: { id: true, name: true, email: true, emailVerified: true, deactivatedAt: true },
      });
      if (user && environmentAdmin(user, emails, []))
        throw new ClientError("FORBIDDEN", "Environment administrators cannot be revoked here");

      // Serialize revocations across processes, then read grants after waiting so two
      // simultaneous requests cannot remove the final explicit super administrator.
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('platform-admin-revocation', 0))::text AS "lock"
      `;
      const grant = await tx.adminGrant.findUnique({
        where: { userId: input.userId },
        select: { role: true, permissions: true },
      });
      if (!grant) throw new ClientError("CONFLICT", "Administrator grant not found");
      if (storedGrantAccess(grant)?.role === "super_admin") {
        const now = new Date();
        const remaining = await tx.adminGrant.findMany({
          where: {
            role: "super_admin",
            userId: { not: input.userId },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { userId: true, role: true, permissions: true },
        });
        const recoveryGrantIds = remaining.flatMap((row) =>
          storedGrantAccess(row)?.role === "super_admin" ? [row.userId] : [],
        );
        const recoveryUsers = await tx.user.findMany({
          where: {
            OR: [
              { email: { in: [...emails], mode: "insensitive" } },
              { id: { in: recoveryGrantIds } },
            ],
          },
          select: { id: true, name: true, email: true, emailVerified: true, deactivatedAt: true },
        });
        const activeRecoveryUsers = recoveryUsers.filter(
          (row) => row.emailVerified && !row.deactivatedAt,
        );
        const recoverable = new Set(activeRecoveryUsers.map((row) => row.id));
        const hasEnvironmentAdmin = activeRecoveryUsers.some((row) =>
          emails.has(row.email.trim().toLowerCase()),
        );
        if (!recoveryGrantIds.some((id) => recoverable.has(id)) && !hasEnvironmentAdmin)
          throw new ClientError("FORBIDDEN", "Cannot revoke the last super administrator");
      }
      const { count } = await tx.adminGrant.deleteMany({ where: { userId: input.userId } });
      if (!count) throw new ClientError("CONFLICT", "Administrator grant not found");
      return { ok: true as const };
    });
  });
}

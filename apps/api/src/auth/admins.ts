import type { AdminAccess, AdminPermission } from "@ella/contracts";
import { ADMIN_PERMISSION_VALUES, AdminAccessSchema } from "@ella/contracts";
import { ClientError } from "@ella/core";
import type { RouterDeps } from "../router.js";

type AdminDeps = Pick<RouterDeps, "prisma"> & { env: Pick<RouterDeps["env"], "adminEmails"> };

function forbidden(message = "Platform administrator access required"): ClientError {
  return new ClientError("FORBIDDEN", message);
}

async function activeAdminUser(deps: AdminDeps, userId: string) {
  const user = await deps.prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true, deactivatedAt: true },
  });
  return user?.emailVerified && user.deactivatedAt == null ? user : null;
}

/** Accounts listed in ELLA_ADMIN_EMAILS, once their email is verified and the account is active. */
export async function isAdmin(deps: AdminDeps, userId: string): Promise<boolean> {
  const admins = (deps.env.adminEmails ?? []).map((email) => email.trim().toLowerCase());
  if (admins.length === 0) return false;
  const user = await activeAdminUser(deps, userId);
  return Boolean(user && admins.includes(user.email.trim().toLowerCase()));
}

/** Environment administrators take precedence over an explicit, potentially narrower grant. */
export async function resolveAdminAccess(
  deps: AdminDeps,
  userId: string,
): Promise<AdminAccess | null> {
  const user = await activeAdminUser(deps, userId);
  if (!user) return null;
  const admins = (deps.env.adminEmails ?? []).map((email) => email.trim().toLowerCase());
  if (admins.includes(user.email.trim().toLowerCase()))
    return {
      role: "super_admin",
      permissions: [...ADMIN_PERMISSION_VALUES],
      source: "environment",
    };
  const grant = await deps.prisma.adminGrant.findUnique({ where: { userId } });
  if (!grant || (grant.expiresAt !== null && grant.expiresAt.getTime() <= Date.now())) return null;
  const access = AdminAccessSchema.safeParse({
    role: grant.role,
    permissions: grant.permissions,
    source: "grant",
  });
  return access.success ? access.data : null;
}

export async function requireAdmin(deps: AdminDeps, userId: string): Promise<AdminAccess> {
  const access = await resolveAdminAccess(deps, userId);
  if (!access) throw forbidden();
  return access;
}

export async function requireAdminPermission(
  deps: AdminDeps,
  userId: string,
  permission: AdminPermission,
): Promise<AdminAccess> {
  const access = await requireAdmin(deps, userId);
  if (!access.permissions.includes(permission))
    throw forbidden(`Missing permission: ${permission}`);
  return access;
}

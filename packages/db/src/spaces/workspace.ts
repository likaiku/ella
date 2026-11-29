import type { Actor, AuthorizationPermission, OrganizationRole } from "@ella/contracts";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import type { MembershipSession } from "../database/scope.js";
import { IsolationError } from "../database/scope.js";
import { organizationRole } from "./roles.js";

/** A personal workspace is the one every user is given; an enterprise one a company shares. */
export type WorkspaceKind = "personal" | "enterprise";

/**
 * The workspace a request acts in, resolved on the server so authorization reads one shape.
 * The workspace is the Space (the data boundary); its organization is the tenant.
 */
export interface WorkspaceContext {
  /** The Space the request acts in. */
  workspaceId: string;
  /** The organization (tenant) that owns it. */
  organizationId: string;
  workspaceType: WorkspaceKind;
  /** The request's own Space membership. */
  membershipId: string;
  /** The person's role in the organization, regardless of which Space is open. */
  organizationRole: OrganizationRole;
  /** The person's role in this Space, as stored. */
  spaceRole: string;
  roleIds: string[];
  departmentIds: string[];
  effectivePermissions: AuthorizationPermission[];
  policyVersion: number;
}

export interface ResolvedWorkspace {
  actor: Actor;
  workspace: WorkspaceContext;
}

/**
 * Resolves the workspace a request opens into one context. Without a chosen Space, a session
 * opens the organization it was first given, which is the one the user was last active in, so
 * its requests never drift between organizations as runs finish elsewhere.
 */
export async function resolveWorkspace(
  prisma: PrismaClient,
  user: { id: string; email: string },
  requestedSpaceId?: string | null,
  session?: MembershipSession,
): Promise<ResolvedWorkspace> {
  return runAsSystem("resolve the workspace a request opens", async () => {
    // A requested Space is verified by the membership lookup itself.
    const workspace = requestedSpaceId
      ? await membershipWorkspace(prisma, user.id, requestedSpaceId)
      : await openedWorkspace(prisma, user.id, session);
    if (!workspace) throw new IsolationError("No personal space");
    return {
      actor: {
        userId: user.id,
        spaceId: workspace.workspaceId,
        email: user.email,
        isDeploymentOwner: false,
      },
      workspace,
    };
  });
}

async function membershipWorkspace(
  prisma: PrismaClient,
  userId: string,
  spaceId: string,
): Promise<WorkspaceContext | null> {
  const membership = await prisma.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId, userId } },
    select: {
      id: true,
      spaceId: true,
      role: true,
      space: {
        select: {
          organizationId: true,
          organization: {
            select: {
              kind: true,
              members: { where: { userId }, select: { role: true } },
            },
          },
        },
      },
    },
  });
  if (!membership) return null;
  return authorizeWorkspace(prisma, userId, {
    workspaceId: membership.spaceId,
    organizationId: membership.space.organizationId,
    workspaceType: membership.space.organization.kind === "personal" ? "personal" : "enterprise",
    membershipId: membership.id,
    organizationRole: organizationRole(membership.space.organization.members[0]?.role ?? ""),
    spaceRole: membership.role,
  });
}

async function authorizeWorkspace(
  prisma: PrismaClient,
  userId: string,
  workspace: Omit<
    WorkspaceContext,
    "roleIds" | "departmentIds" | "effectivePermissions" | "policyVersion"
  >,
): Promise<WorkspaceContext | null> {
  const authorization = await resolveAuthorizationContext(prisma, {
    userId,
    workspaceId: workspace.workspaceId,
    organizationId: workspace.organizationId,
  });
  if (!authorization) return null;
  return {
    ...workspace,
    roleIds: authorization.roleIds,
    departmentIds: authorization.departmentIds,
    effectivePermissions: authorization.permissions,
    policyVersion: authorization.policyVersion,
  };
}

async function openedWorkspace(
  prisma: PrismaClient,
  userId: string,
  session: MembershipSession | undefined,
): Promise<WorkspaceContext | null> {
  const pinned = session?.activeOrganizationId ?? null;
  if (pinned) {
    const membership = await firstMembership(prisma, userId, pinned);
    if (membership) return membershipWorkspace(prisma, userId, membership.spaceId);
  }
  const organizationId = await sessionOrganizationId(prisma, userId, session?.id, pinned);
  const membership = await firstMembership(prisma, userId, organizationId);
  return membership ? membershipWorkspace(prisma, userId, membership.spaceId) : null;
}

function firstMembership(prisma: PrismaClient, userId: string, organizationId: string | null) {
  return prisma.spaceMember.findFirst({
    where: { userId, ...(organizationId ? { organizationId } : {}), space: { deletingAt: null } },
    orderBy: [{ space: { isDefault: "desc" } }, { createdAt: "asc" }, { id: "asc" }],
    select: { spaceId: true },
  });
}

async function sessionOrganizationId(
  prisma: PrismaClient,
  userId: string,
  sessionId: string | undefined,
  pinned: string | null,
): Promise<string | null> {
  return runAsSystem("pick the organization a session opens", async () => {
    const chosen = await recentOrganizationId(prisma, userId);
    if (!sessionId || !chosen) return chosen;
    // Replace only the pin this request read, so concurrent first requests settle on one.
    const { count } = await prisma.session.updateMany({
      where: { id: sessionId, userId, activeOrganizationId: pinned },
      data: { activeOrganizationId: chosen },
    });
    if (count > 0) return chosen;
    const winner = await sessionPin(prisma, sessionId);
    return winner && (await opensInOrganization(prisma, userId, winner)) ? winner : chosen;
  });
}

async function sessionPin(prisma: PrismaClient, sessionId: string): Promise<string | null> {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { activeOrganizationId: true },
  });
  return session?.activeOrganizationId ?? null;
}

async function opensInOrganization(
  prisma: PrismaClient,
  userId: string,
  organizationId: string,
): Promise<boolean> {
  const membership = await prisma.spaceMember.findFirst({
    where: { userId, organizationId, space: { deletingAt: null } },
    select: { id: true },
  });
  return membership !== null;
}

/** The organization of the user's latest finished run, else of the Space they would open first. */
async function recentOrganizationId(prisma: PrismaClient, userId: string): Promise<string | null> {
  const spaceId = await lastActiveSpaceId(prisma, userId);
  if (spaceId) {
    const space = await prisma.space.findUnique({
      where: { id: spaceId },
      select: { organizationId: true },
    });
    if (space) return space.organizationId;
  }
  const first = await prisma.spaceMember.findFirst({
    where: { userId, space: { deletingAt: null } },
    orderBy: [{ space: { isDefault: "desc" } }, { createdAt: "asc" }, { id: "asc" }],
    select: { organizationId: true },
  });
  return first?.organizationId ?? null;
}

/**
 * The Space of the user's latest finished run, for a client that has not picked one. One
 * index probe per membership, on the partial index that serves recent activity. Ticket work, a
 * background helper and the turn that relays its result finish on their own schedule, so they
 * are not the user's activity.
 */
async function lastActiveSpaceId(prisma: PrismaClient, userId: string): Promise<string | null> {
  const [latest] = await prisma.$queryRaw<Array<{ spaceId: string }>>`
      SELECT member."spaceId"
      FROM "space_members" AS member
      JOIN "spaces" AS space ON space."id" = member."spaceId" AND space."deletingAt" IS NULL
      CROSS JOIN LATERAL (
        SELECT run."completedAt"
        FROM "runs" AS run
        WHERE run."spaceId" = member."spaceId"
          AND run."userId" = member."userId"
          AND run."status" IN ('completed', 'failed', 'cancelled')
          AND run."trigger" NOT IN ('tickets', 'helper', 'helper_result')
          AND run."completedAt" IS NOT NULL
        ORDER BY run."completedAt" DESC
        LIMIT 1
      ) AS latest
      WHERE member."userId" = ${userId}
      ORDER BY latest."completedAt" DESC
      LIMIT 1`;
  return latest?.spaceId ?? null;
}

import type {
  AdminDevice,
  AdminOrganization,
  AdminOrganizationDetail,
  AdminRun,
  AdminUser,
  AdminUserDetail,
} from "@ella/contracts";
import { ClientError } from "@ella/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";

type Db = Pick<
  PrismaClient,
  "user" | "member" | "organization" | "space" | "billingAccount" | "session" | "userDevice" | "run"
>;
function userSelect(now = new Date()) {
  return {
    id: true,
    name: true,
    email: true,
    emailVerified: true,
    createdAt: true,
    deactivatedAt: true,
    sessions: {
      where: { expiresAt: { gt: now } },
      select: { updatedAt: true },
    },
    _count: { select: { members: true, sessions: { where: { expiresAt: { gt: now } } } } },
  } as const satisfies Prisma.UserSelect;
}

type UserRow = Prisma.UserGetPayload<{ select: ReturnType<typeof userSelect> }>;

function userDto(row: UserRow): AdminUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt:
      row.sessions
        .reduce<Date | null>(
          (latest, session) => (!latest || session.updatedAt > latest ? session.updatedAt : latest),
          null,
        )
        ?.toISOString() ?? null,
    deactivatedAt: row.deactivatedAt?.toISOString() ?? null,
    organizationCount: row._count?.members ?? 0,
    activeSessionCount: row._count?.sessions ?? 0,
  };
}

async function after(db: Db["user"], cursor?: string) {
  return cursor
    ? db.findFirst({ where: { id: cursor }, select: { id: true, createdAt: true } })
    : null;
}

export function listAdminUsers(
  db: Db,
  input: {
    query?: string;
    status?: "active" | "deactivated" | "all";
    cursor?: string;
    limit: number;
  },
) {
  return runAsSystem("list platform users", async () => {
    const row = await after(db.user, input.cursor);
    if (input.cursor && !row) return { items: [], nextCursor: null };
    const rows = await db.user.findMany({
      where: {
        ...(input.query
          ? {
              OR: [
                { name: { contains: input.query, mode: "insensitive" } },
                { email: { contains: input.query, mode: "insensitive" } },
              ],
            }
          : {}),
        ...(input.status === "active"
          ? { deactivatedAt: null }
          : input.status === "deactivated"
            ? { deactivatedAt: { not: null } }
            : {}),
        ...(row
          ? {
              AND: [
                {
                  OR: [
                    { createdAt: { lt: row.createdAt } },
                    { createdAt: row.createdAt, id: { lt: row.id } },
                  ],
                },
              ],
            }
          : {}),
      },
      select: userSelect(),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    return {
      items: page.map(userDto),
      nextCursor: rows.length > input.limit ? page.at(-1)!.id : null,
    };
  });
}

export function getAdminUser(db: Db, id: string) {
  return runAsSystem("read a platform user", async (): Promise<AdminUserDetail> => {
    const row = await db.user.findUnique({ where: { id }, select: userSelect() });
    if (!row) throw new ClientError("NOT_FOUND", "User not found");
    const memberships = await db.member.findMany({
      where: { userId: id },
      select: { role: true, organization: { select: { id: true, name: true } } },
      orderBy: { createdAt: "asc" },
    });
    return {
      ...userDto(row),
      organizations: memberships.map((member) => ({
        id: member.organization.id,
        name: member.organization.name,
        role: member.role,
      })),
    };
  });
}

export function listAdminOrganizations(
  db: Db,
  input: { query?: string; cursor?: string; limit: number },
) {
  return runAsSystem("list platform organizations", async () => {
    const row = input.cursor
      ? await db.organization.findFirst({
          where: { id: input.cursor },
          select: { id: true, createdAt: true },
        })
      : null;
    if (input.cursor && !row) return { items: [], nextCursor: null };
    const rows = await db.organization.findMany({
      where: {
        ...(input.query
          ? {
              OR: [
                { name: { contains: input.query, mode: "insensitive" } },
                { slug: { contains: input.query, mode: "insensitive" } },
              ],
            }
          : {}),
        ...(row
          ? {
              AND: [
                {
                  OR: [
                    { createdAt: { lt: row.createdAt } },
                    { createdAt: row.createdAt, id: { lt: row.id } },
                  ],
                },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        _count: { select: { members: true, spaces: true } },
        billing: { select: { status: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const items: AdminOrganization[] = page.map((item) => ({
      id: item.id,
      name: item.name,
      slug: item.slug,
      createdAt: item.createdAt.toISOString(),
      memberCount: item._count.members,
      spaceCount: item._count.spaces,
      billingStatus: item.billing?.status ?? null,
    }));
    return { items, nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
  });
}

export function getAdminOrganization(db: Db, id: string) {
  return runAsSystem("read a platform organization", async (): Promise<AdminOrganizationDetail> => {
    const [row, members, spaces] = await Promise.all([
      db.organization.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          slug: true,
          createdAt: true,
          _count: { select: { members: true, spaces: true } },
          billing: { select: { status: true } },
        },
      }),
      db.member.findMany({
        where: { organizationId: id },
        select: {
          id: true,
          userId: true,
          role: true,
          createdAt: true,
          user: { select: { name: true, email: true } },
        },
        orderBy: { createdAt: "asc" },
      }),
      db.space.findMany({
        where: { organizationId: id },
        select: { id: true, name: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    if (!row) throw new ClientError("NOT_FOUND", "Organization not found");
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      createdAt: row.createdAt.toISOString(),
      memberCount: row._count.members,
      spaceCount: row._count.spaces,
      billingStatus: row.billing?.status ?? null,
      members: members.map((member) => ({
        id: member.id,
        userId: member.userId,
        name: member.user.name,
        email: member.user.email,
        role: member.role,
        createdAt: member.createdAt.toISOString(),
      })),
      spaces: spaces.map((space) => ({
        id: space.id,
        name: space.name,
        createdAt: space.createdAt.toISOString(),
      })),
    };
  });
}

function deviceSelect(now: Date) {
  return {
    id: true,
    userId: true,
    name: true,
    platform: true,
    createdAt: true,
    lastSeenAt: true,
    revokedAt: true,
    user: { select: { name: true, email: true } },
    connections: {
      where: { heartbeatAt: { gt: new Date(now.getTime() - 75_000) } },
      select: { deviceId: true },
    },
  } as const satisfies Prisma.UserDeviceSelect;
}

export function listAdminDevices(
  db: Db,
  input: {
    query?: string;
    status?: "online" | "offline" | "revoked" | "all";
    cursor?: string;
    limit: number;
    now?: Date;
  },
) {
  return runAsSystem("list platform devices", async () => {
    const now = input.now ?? new Date();
    const row = input.cursor
      ? await db.userDevice.findFirst({
          where: { id: input.cursor },
          select: { id: true, createdAt: true },
        })
      : null;
    if (input.cursor && !row) return { items: [], nextCursor: null };
    const connection: Prisma.UserDeviceConnectionWhereInput = {
      heartbeatAt: { gt: new Date(now.getTime() - 75_000) },
    };
    const rows = await db.userDevice.findMany({
      where: {
        ...(input.query
          ? {
              OR: [
                { name: { contains: input.query, mode: "insensitive" } },
                { user: { name: { contains: input.query, mode: "insensitive" } } },
                { user: { email: { contains: input.query, mode: "insensitive" } } },
              ],
            }
          : {}),
        ...(input.status === "online"
          ? { revokedAt: null, connections: { some: connection } }
          : input.status === "offline"
            ? { revokedAt: null, connections: { none: connection } }
            : input.status === "revoked"
              ? { revokedAt: { not: null } }
              : {}),
        ...(row
          ? {
              AND: [
                {
                  OR: [
                    { createdAt: { lt: row.createdAt } },
                    { createdAt: row.createdAt, id: { lt: row.id } },
                  ],
                },
              ],
            }
          : {}),
      },
      select: deviceSelect(now),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const items: AdminDevice[] = page.map((item) => ({
      id: item.id,
      userId: item.userId,
      userName: item.user.name,
      userEmail: item.user.email,
      name: item.name,
      platform: item.platform,
      createdAt: item.createdAt.toISOString(),
      lastSeenAt: item.lastSeenAt?.toISOString() ?? null,
      revokedAt: item.revokedAt?.toISOString() ?? null,
      online: item.revokedAt === null && item.connections.length > 0,
    }));
    return { items, nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
  });
}

export function listAdminRuns(
  db: Db,
  input: { query?: string; status?: string; spaceId?: string; cursor?: string; limit: number },
) {
  return runAsSystem("list platform runs", async () => {
    const row = input.cursor
      ? await db.run.findFirst({
          where: { id: input.cursor },
          select: { id: true, createdAt: true },
        })
      : null;
    if (input.cursor && !row) return { items: [], nextCursor: null };
    const rows = await db.run.findMany({
      where: {
        ...(input.spaceId ? { spaceId: input.spaceId } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.query
          ? {
              OR: [
                { space: { name: { contains: input.query, mode: "insensitive" } } },
                { bot: { name: { contains: input.query, mode: "insensitive" } } },
              ],
            }
          : {}),
        ...(row
          ? {
              AND: [
                {
                  OR: [
                    { createdAt: { lt: row.createdAt } },
                    { createdAt: row.createdAt, id: { lt: row.id } },
                  ],
                },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        spaceId: true,
        botId: true,
        userId: true,
        status: true,
        trigger: true,
        modelProvider: true,
        modelId: true,
        createdAt: true,
        startedAt: true,
        completedAt: true,
        space: { select: { name: true } },
        bot: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const items: AdminRun[] = page.map((item) => ({
      id: item.id,
      spaceId: item.spaceId,
      spaceName: item.space.name,
      botId: item.botId,
      botName: item.bot.name,
      userId: item.userId,
      status: item.status as AdminRun["status"],
      trigger: item.trigger as AdminRun["trigger"],
      modelProvider: item.modelProvider,
      modelId: item.modelId,
      createdAt: item.createdAt.toISOString(),
      startedAt: item.startedAt?.toISOString() ?? null,
      completedAt: item.completedAt?.toISOString() ?? null,
      durationMs:
        item.startedAt && item.completedAt
          ? item.completedAt.getTime() - item.startedAt.getTime()
          : null,
    }));
    return { items, nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
  });
}

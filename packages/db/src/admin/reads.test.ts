import { describe, expect, it, vi } from "vitest";
import {
  getAdminOrganization,
  getAdminUser,
  listAdminDevices,
  listAdminOrganizations,
  listAdminRuns,
  listAdminUsers,
} from "./reads.js";

const at = (day: number) => new Date(`2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`);
const users = [
  {
    id: "u1",
    name: "One",
    email: "one@example.test",
    emailVerified: true,
    createdAt: at(3),
    deactivatedAt: null,
    sessions: [{ updatedAt: at(4) }],
  },
  {
    id: "u2",
    name: "Two",
    email: "two@example.test",
    emailVerified: false,
    createdAt: at(2),
    deactivatedAt: at(4),
    sessions: [],
  },
];
const organizations = [
  { id: "o1", name: "Org One", slug: "org-one", createdAt: at(3) },
  { id: "o2", name: "Org Two", slug: "org-two", createdAt: at(2) },
];
const members = [
  { id: "m1", organizationId: "o1", userId: "u1", role: "owner", createdAt: at(1) },
  { id: "m2", organizationId: "o2", userId: "u1", role: "member", createdAt: at(2) },
];
const spaces = [
  { id: "s1", organizationId: "o1", name: "Space One", createdAt: at(1) },
  { id: "s2", organizationId: "o2", name: "Space Two", createdAt: at(2) },
];
const devices = [
  {
    id: "d1",
    userId: "u1",
    name: "Laptop",
    platform: "desktop",
    createdAt: at(3),
    lastSeenAt: at(4),
    revokedAt: null,
    connections: [{ heartbeatAt: new Date(at(4).getTime() + 10_000) }],
  },
  {
    id: "d2",
    userId: "u2",
    name: "Phone",
    platform: "ios",
    createdAt: at(2),
    lastSeenAt: null,
    revokedAt: at(3),
    connections: [],
  },
  {
    id: "d3",
    userId: "u2",
    name: "Desktop",
    platform: "desktop",
    createdAt: at(1),
    lastSeenAt: at(3),
    revokedAt: null,
    connections: [],
  },
];
const runs = [
  {
    id: "r1",
    spaceId: "s1",
    botId: "b1",
    userId: "u1",
    status: "running",
    trigger: "user",
    modelProvider: "fake",
    modelId: "fake-model",
    createdAt: at(3),
    startedAt: at(3),
    completedAt: null,
    space: { name: "Space One" },
    bot: { name: "Bot One" },
    prompt: "private",
    error: "private",
    checkpoint: "private",
  },
  {
    id: "r2",
    spaceId: "s2",
    botId: "b2",
    userId: "u2",
    status: "completed",
    trigger: "routine",
    modelProvider: null,
    modelId: null,
    createdAt: at(2),
    startedAt: null,
    completedAt: at(2),
    space: { name: "Space Two" },
    bot: { name: "Bot Two" },
    prompt: "private",
    error: null,
    checkpoint: "private",
  },
];

function matches(row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR")
      return (value as Array<Record<string, unknown>>).some((part) => matches(row, part));
    if (key === "AND")
      return (value as Array<Record<string, unknown>>).every((part) => matches(row, part));
    if (key === "contains")
      return String(row[key]).toLowerCase().includes(String(value).toLowerCase());
    if (value && typeof value === "object") {
      const expected = value as Record<string, unknown>;
      if ("in" in expected) return (expected.in as unknown[]).includes(row[key]);
      if ("not" in expected) return row[key] !== expected.not;
      if ("some" in expected)
        return ((row[key] ?? []) as Record<string, unknown>[]).some((item) =>
          matches(item, expected.some as Record<string, unknown>),
        );
      if ("none" in expected)
        return !((row[key] ?? []) as Record<string, unknown>[]).some((item) =>
          matches(item, expected.none as Record<string, unknown>),
        );
      if ("name" in expected || "email" in expected)
        return matches((row.user ?? {}) as Record<string, unknown>, expected);
      if ("gt" in expected)
        return new Date(row[key] as string).getTime() > new Date(expected.gt as string).getTime();
      if ("lt" in expected)
        return new Date(row[key] as string).getTime() < new Date(expected.lt as string).getTime();
      if ("gte" in expected)
        return new Date(row[key] as string).getTime() >= new Date(expected.gte as string).getTime();
      if ("lte" in expected)
        return new Date(row[key] as string).getTime() <= new Date(expected.lte as string).getTime();
    }
    return row[key] === value;
  });
}

function setup() {
  const db = {
    user: {
      findMany: vi.fn(async ({ where, take }: { where?: Record<string, unknown>; take: number }) =>
        users
          .filter((row) => matches(row as never, where))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
          .slice(0, take)
          .map((row) => ({
            ...row,
            _count: {
              members: members.filter((member) => member.userId === row.id).length,
              sessions: 0,
            },
          })),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          users.find((row) => row.id === where.id) ?? null,
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          users.find((row) => row.id === where.id) ?? null,
      ),
      count: vi.fn(async () => users.length),
    },
    member: {
      findMany: vi.fn(async ({ where }: { where?: { userId?: string; organizationId?: string } }) =>
        members
          .filter(
            (row) =>
              (!where?.userId || row.userId === where.userId) &&
              (!where?.organizationId || row.organizationId === where.organizationId),
          )
          .map((row) => ({
            ...row,
            organization: organizations.find((org) => org.id === row.organizationId),
            user: users.find((user) => user.id === row.userId),
          })),
      ),
      count: vi.fn(async () => members.length),
    },
    organization: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          organizations.find((row) => row.id === where.id) ?? null,
      ),
      findMany: vi.fn(async ({ where, take }: { where?: Record<string, unknown>; take: number }) =>
        organizations
          .filter((row) => matches(row as never, where))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
          .slice(0, take)
          .map((row) => ({
            ...row,
            billing: null,
            _count: {
              members: members.filter((member) => member.organizationId === row.id).length,
              spaces: spaces.filter((space) => space.organizationId === row.id).length,
            },
          })),
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = organizations.find((row) => row.id === where.id);
        return row
          ? {
              ...row,
              billing: null,
              _count: {
                members: members.filter((member) => member.organizationId === row.id).length,
                spaces: spaces.filter((space) => space.organizationId === row.id).length,
              },
            }
          : null;
      }),
    },
    space: {
      findMany: vi.fn(async ({ where }: { where?: { organizationId: string } }) =>
        spaces.filter((row) => row.organizationId === where?.organizationId),
      ),
      count: vi.fn(async () => spaces.length),
    },
    billingAccount: { findUnique: vi.fn(async () => null) },
    session: { count: vi.fn(async () => 0) },
    userDevice: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          devices.find((row) => row.id === where.id) ?? null,
      ),
      findMany: vi.fn(
        async ({
          where,
          take,
        }: {
          where?: Record<string, unknown>;
          take: number;
          select: { tokenHash?: boolean; connections: { select: { address?: boolean } } };
        }) =>
          devices
            .filter((row) => {
              if (where?.revokedAt !== undefined) {
                if (where.revokedAt && typeof where.revokedAt === "object") {
                  if ("not" in where.revokedAt && row.revokedAt === where.revokedAt.not)
                    return false;
                } else if (row.revokedAt !== where.revokedAt) return false;
              }
              const connections = where?.connections as
                | {
                    some?: { heartbeatAt?: { gt?: Date } };
                    none?: { heartbeatAt?: { gt?: Date } };
                  }
                | undefined;
              const heartbeatAfter =
                connections?.some?.heartbeatAt?.gt ?? connections?.none?.heartbeatAt?.gt;
              const fresh = heartbeatAfter
                ? (row.connections ?? []).some(
                    (connection) => new Date(connection.heartbeatAt) > heartbeatAfter,
                  )
                : false;
              if (connections?.some && !fresh) return false;
              if (connections?.none?.heartbeatAt?.gt && fresh) return false;
              return true;
            })
            .slice(0, take)
            .map((row) => ({
              ...row,
              connections: row.connections.map(() => ({ deviceId: row.id })),
              user: users.find((user) => user.id === row.userId),
            })),
      ),
    },
    run: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          runs.find((row) => row.id === where.id) ?? null,
      ),
      findMany: vi.fn(
        async ({
          where,
          take,
        }: {
          where?: Record<string, unknown>;
          take: number;
          select: Record<string, unknown>;
        }) => runs.filter((row) => matches(row as never, where)).slice(0, take),
      ),
    },
  };
  return db;
}

describe("platform admin reads", () => {
  it("returns safe user fields and keyset pages", async () => {
    const db = setup();
    const page = await listAdminUsers(db as never, { limit: 1 });
    expect(page.items[0]).toMatchObject({
      id: "u1",
      lastSeenAt: at(4).toISOString(),
      organizationCount: 2,
      activeSessionCount: 0,
    });
    expect(page.nextCursor).toBe("u1");
    expect(JSON.stringify(page)).not.toContain("tokenHash");
    const next = await listAdminUsers(db as never, { limit: 1, cursor: page.nextCursor! });
    expect(next.items.map((row) => row.id)).toEqual(["u2"]);
    expect(next.nextCursor).toBeNull();
  });

  it("combines search and cursor predicates instead of replacing the search", async () => {
    const db = setup();
    await listAdminUsers(db as never, { query: "One", cursor: "u1", limit: 25 });
    await listAdminOrganizations(db as never, { query: "Org One", cursor: "o1", limit: 25 });
    await listAdminDevices(db as never, { query: "Laptop", cursor: "d1", limit: 25 });
    await listAdminRuns(db as never, { query: "Space One", cursor: "r1", limit: 25 });
    const finds = [
      db.user.findMany,
      db.organization.findMany,
      db.userDevice.findMany,
      db.run.findMany,
    ];
    for (const [index, findMany] of finds.entries()) {
      const where = findMany.mock.calls[0]![0].where as { OR?: unknown[]; AND?: unknown[] };
      expect(where.OR).toHaveLength([2, 2, 3, 2][index]!);
      expect(where.AND).toEqual([
        {
          OR: [
            { createdAt: { lt: expect.any(Date) } },
            { createdAt: expect.any(Date), id: { lt: expect.any(String) } },
          ],
        },
      ]);
    }
  });

  it("evaluates active sessions at query time rather than module load", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const db = setup();
      await listAdminUsers(db as never, { limit: 25 });
      vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
      await getAdminUser(db as never, "u1");
      const select = (
        db.user.findUnique.mock.calls[0]![0] as unknown as {
          select: { _count: { select: { sessions: { where: { expiresAt: { gt: Date } } } } } };
        }
      ).select;
      expect(select._count.select.sessions.where.expiresAt.gt).toEqual(
        new Date("2026-01-02T00:00:00Z"),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("includes memberships in a user detail", async () => {
    const detail = await getAdminUser(setup() as never, "u1");
    expect(detail.organizations).toEqual([
      { id: "o1", name: "Org One", role: "owner" },
      { id: "o2", name: "Org Two", role: "member" },
    ]);
  });

  it("returns safe organization pages and details", async () => {
    const db = setup();
    const page = await listAdminOrganizations(db as never, { limit: 1 });
    expect(page.items[0]).toMatchObject({
      id: "o1",
      memberCount: 1,
      spaceCount: 1,
      billingStatus: null,
    });
    expect(page.nextCursor).toBe("o1");
    const detail = await getAdminOrganization(db as never, "o1");
    expect(detail.members[0]).toMatchObject({ id: "m1", userId: "u1", role: "owner" });
    expect(detail.spaces).toEqual([
      { id: "s1", name: "Space One", createdAt: at(1).toISOString() },
    ]);
  });

  it("never selects device tokens or addresses and uses fresh heartbeats", async () => {
    const db = setup();
    const page = await listAdminDevices(db as never, {
      status: "online",
      limit: 25,
      now: new Date("2026-01-04T00:00:20Z"),
    });
    expect(page.items.map((row) => [row.id, row.online])).toEqual([["d1", true]]);
    const select = db.userDevice.findMany.mock.calls[0]![0].select;
    expect(select.tokenHash).toBeUndefined();
    expect(select.connections.select.address).toBeUndefined();
    expect(JSON.stringify(page)).not.toContain("address");
  });

  it("returns only non-revoked devices without a fresh connection as offline", async () => {
    const db = setup();
    const page = await listAdminDevices(db as never, {
      status: "offline",
      limit: 25,
      now: new Date("2026-01-04T00:00:20Z"),
    });
    expect(page.items.map((row) => [row.id, row.online])).toEqual([["d3", false]]);
    expect(db.userDevice.findMany.mock.calls[0]![0].where?.connections).toEqual({
      none: { heartbeatAt: { gt: new Date("2026-01-03T23:59:05Z") } },
    });
  });

  it("returns run summaries without content and stable cursor pages", async () => {
    const db = setup();
    const page = await listAdminRuns(db as never, { limit: 1 });
    expect(page.items[0]).toMatchObject({ id: "r1", spaceName: "Space One", botName: "Bot One" });
    expect(JSON.stringify(page)).not.toContain("private");
    expect(page.nextCursor).toBe("r1");
    const select = db.run.findMany.mock.calls[0]![0].select;
    expect(select.error).toBeUndefined();
    expect(select.checkpoint).toBeUndefined();
    expect(select.prompt).toBeUndefined();
  });
});

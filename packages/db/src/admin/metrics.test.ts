import { describe, expect, it, vi } from "vitest";
import { listPlatformAuditEvents } from "./audit.js";
import { adminDashboard, listAdminModelProviders } from "./metrics.js";

const from = new Date("2026-01-01T00:00:00Z");
const to = new Date("2026-01-08T00:00:00Z");

function metricsDb() {
  const count = vi.fn(
    async ({ where }: { where?: Record<string, unknown> } = {}): Promise<number> => {
      if ((where?.status as { in?: string[] } | undefined)?.in) return 3;
      if (where?.status === "completed") return 4;
      if (where?.status === "failed") return 2;
      if (where?.createdAt) return 10;
      return 10;
    },
  );
  return {
    user: {
      count: vi.fn(
        async ({ where }: { where?: { createdAt?: unknown } } = {}): Promise<number> =>
          where?.createdAt ? 5 : 10,
      ),
      findMany: vi.fn(async () => [
        { createdAt: from },
        { createdAt: from },
        { createdAt: new Date("2026-01-03T12:00:00Z") },
      ]),
    },
    organization: { count },
    userDevice: { count },
    userDeviceConnection: { count: vi.fn(async () => 2) },
    run: { count },
    usageRecord: {
      aggregate: vi.fn(async () => ({ _sum: { costUsd: 12.5 }, _max: { createdAt: from } })),
    },
    pluginSubmission: { count: vi.fn(async () => 7) },
    auditEvent: {
      findMany: vi.fn(async () => [
        {
          id: "event-1",
          createdAt: from,
          organizationId: null,
          scope: "platform",
          spaceId: null,
          spaceName: null,
          actorType: "system",
          actorId: null,
          actorLabel: null,
          action: "admin.device.revoked",
          targetType: "device",
          targetId: "d1",
          targetLabel: null,
          outcome: "success",
          runId: null,
          threadId: null,
          ip: null,
          userAgent: null,
          metadata: {},
        },
      ]),
      findFirst: vi.fn(async () => null),
    },
  };
}

describe("platform metrics", () => {
  it("uses only stored usage, runs, users and fresh devices", async () => {
    const db = metricsDb();
    const result = await adminDashboard(db as never, { from, to, includeAudit: true });
    expect(result.metrics).toEqual({
      users: 10,
      newUsers: 5,
      organizations: 10,
      onlineDevices: 2,
      totalDevices: 10,
      activeRuns: 3,
      runsStarted: 10,
      runsSucceeded: 4,
      runsFailed: 2,
      runSuccessRate: 4 / 6,
      costUsd: 12.5,
    });
    expect(result.newUserTrend.reduce((sum, point) => sum + point.count, 0)).toBe(3);
    expect(result.attention).toEqual({ failedRuns: 2, pendingSubmissions: 7 });
    expect(result.recentActivity[0]).toMatchObject({ scope: "platform", organizationId: null });
    expect(db.run.count).toHaveBeenCalledWith({
      where: { createdAt: { gte: from, lt: to }, status: "completed" },
    });
    expect(db.auditEvent.findMany.mock.calls[0]).toEqual([
      expect.objectContaining({ where: expect.objectContaining({ scope: "platform" }) }),
    ]);
    expect(db.userDeviceConnection.count).toHaveBeenCalledWith({
      where: {
        heartbeatAt: { gt: expect.any(Date) },
        device: { revokedAt: null },
      },
    });
  });

  it("omits audit activity when the dashboard reader lacks audit permission", async () => {
    const db = metricsDb();
    const result = await adminDashboard(db as never, { from, to, includeAudit: false });
    expect(result.recentActivity).toEqual([]);
    expect(result.metrics.onlineDevices).toBe(2);
    expect(db.auditEvent.findMany).not.toHaveBeenCalled();
  });

  it("returns null cost and success rate when nothing is recorded", async () => {
    const db = metricsDb();
    db.user.count.mockResolvedValue(0);
    db.usageRecord.aggregate.mockResolvedValue({ _sum: { costUsd: null } } as never);
    db.run.count.mockResolvedValue(0);
    db.user.findMany.mockResolvedValue([]);
    const result = await adminDashboard(db as never, { from, to, includeAudit: true });
    expect(result.metrics.costUsd).toBeNull();
    expect(result.metrics.runSuccessRate).toBeNull();
    expect(result.newUserTrend).toEqual([]);
  });

  it("aggregates providers without selecting credentials or endpoints", async () => {
    const db = {
      userModelCredential: {
        groupBy: vi.fn(async () => [
          { provider: "fake", _count: { _all: 3 }, userId: "u1" },
          { provider: "fake", _count: { _all: 1 }, userId: "u2" },
          { provider: "other", _count: { _all: 2 }, userId: "u1" },
        ]),
      },
      run: {
        groupBy: vi.fn(async () => [
          { modelProvider: "fake", _count: { _all: 5 }, _max: { createdAt: from } },
        ]),
      },
      usageRecord: {
        groupBy: vi.fn(async () => [
          {
            provider: "fake",
            _count: { _all: 5 },
            _sum: { costUsd: 2 },
            _max: { createdAt: from },
          },
        ]),
      },
    };
    const result = await listAdminModelProviders(db as never);
    expect(result).toEqual([
      {
        provider: "fake",
        connections: 4,
        users: 2,
        runs: 5,
        costUsd: 2,
        lastUsedAt: from.toISOString(),
      },
      { provider: "other", connections: 2, users: 1, runs: 0, costUsd: null, lastUsedAt: null },
    ]);
    expect(JSON.stringify(db.userModelCredential.groupBy.mock.calls)).not.toContain("secretId");
  });
});

describe("platform audit listing", () => {
  it("keeps cursor lookup and page in the requested scope", async () => {
    const db = metricsDb();
    db.auditEvent.findFirst.mockResolvedValue({
      id: "cursor",
      createdAt: from,
      scope: "platform",
      organizationId: null,
    } as never);
    const page = await listPlatformAuditEvents(db as never, {
      scope: "platform",
      cursor: "cursor",
      limit: 10,
    });
    expect(page.events[0]).toMatchObject({ scope: "platform" });
    expect(db.auditEvent.findFirst.mock.calls[0]).toEqual([
      expect.objectContaining({
        where: expect.objectContaining({ id: "cursor", scope: "platform" }),
      }),
    ]);
    expect(db.auditEvent.findMany.mock.calls[0]).toEqual([
      expect.objectContaining({ where: expect.objectContaining({ scope: "platform" }) }),
    ]);
  });

  it("excludes null organizations from organization scope", async () => {
    const db = metricsDb();
    await listPlatformAuditEvents(db as never, { scope: "organization", limit: 10 });
    expect(db.auditEvent.findMany.mock.calls[0]).toEqual([
      expect.objectContaining({
        where: expect.objectContaining({ scope: "organization", organizationId: { not: null } }),
      }),
    ]);
  });
});

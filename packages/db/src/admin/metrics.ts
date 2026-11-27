import type { AdminDashboard, AdminModelProvider } from "@ella/contracts";
import { ACTIVE_RUN_STATUSES } from "@ella/core";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { listPlatformAuditEvents } from "./audit.js";

type Db = Pick<
  PrismaClient,
  | "user"
  | "organization"
  | "userDevice"
  | "userDeviceConnection"
  | "run"
  | "usageRecord"
  | "pluginSubmission"
  | "auditEvent"
>;

export function adminDashboard(db: Db, input: { from: Date; to: Date; includeAudit: boolean }) {
  return runAsSystem("read the platform dashboard", async (): Promise<AdminDashboard> => {
    const now = new Date();
    const fresh = new Date(now.getTime() - 75_000);
    const period = { createdAt: { gte: input.from, lt: input.to } };
    const [
      users,
      newUsers,
      organizations,
      totalDevices,
      onlineDevices,
      activeRuns,
      started,
      succeeded,
      failed,
      cost,
      trendRows,
      pendingSubmissions,
      recent,
    ] = await Promise.all([
      db.user.count(),
      db.user.count({ where: period }),
      db.organization.count(),
      db.userDevice.count(),
      db.userDeviceConnection.count({
        where: { heartbeatAt: { gt: fresh }, device: { revokedAt: null } },
      }),
      db.run.count({ where: { status: { in: [...ACTIVE_RUN_STATUSES] } } }),
      db.run.count({ where: period }),
      db.run.count({ where: { ...period, status: "completed" } }),
      db.run.count({ where: { ...period, status: "failed" } }),
      db.usageRecord.aggregate({ where: period, _sum: { costUsd: true } }),
      db.user.findMany({
        where: period,
        select: { createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
      db.pluginSubmission.count({ where: { status: "pending" } }),
      input.includeAudit
        ? listPlatformAuditEvents(db, { scope: "platform", limit: 8 })
        : { events: [], nextCursor: null },
    ]);
    const trend = new Map<string, number>();
    for (const row of trendRows) {
      const at = row.createdAt.toISOString().slice(0, 10);
      trend.set(at, (trend.get(at) ?? 0) + 1);
    }
    return {
      generatedAt: now.toISOString(),
      range: { from: input.from.toISOString(), to: input.to.toISOString() },
      metrics: {
        users,
        newUsers,
        organizations,
        onlineDevices,
        totalDevices,
        activeRuns,
        runsStarted: started,
        runsSucceeded: succeeded,
        runsFailed: failed,
        runSuccessRate: succeeded + failed ? succeeded / (succeeded + failed) : null,
        costUsd: cost._sum.costUsd ?? null,
      },
      newUserTrend: [...trend].map(([at, count]) => ({ at, count })),
      attention: { failedRuns: failed, pendingSubmissions },
      recentActivity: recent.events,
    };
  });
}

export function listAdminModelProviders(
  db: Pick<PrismaClient, "userModelCredential" | "run" | "usageRecord">,
) {
  return runAsSystem("read platform model usage", async (): Promise<AdminModelProvider[]> => {
    const [connections, runs, usage] = await Promise.all([
      db.userModelCredential.groupBy({ by: ["provider", "userId"], _count: { _all: true } }),
      db.run.groupBy({
        by: ["modelProvider"],
        where: { modelProvider: { not: null } },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      db.usageRecord.groupBy({
        by: ["provider"],
        _count: { _all: true },
        _sum: { costUsd: true },
        _max: { createdAt: true },
      }),
    ]);
    const providers = new Map<string, AdminModelProvider>();
    const get = (provider: string) => {
      let row = providers.get(provider);
      if (!row) {
        row = { provider, connections: 0, users: 0, runs: 0, costUsd: null, lastUsedAt: null };
        providers.set(provider, row);
      }
      return row;
    };
    for (const row of connections) {
      const item = get(row.provider);
      item.connections += row._count._all;
      item.users += 1;
    }
    for (const row of runs) {
      const item = get(row.modelProvider!);
      item.runs = row._count._all;
      if (
        row._max.createdAt &&
        (!item.lastUsedAt || row._max.createdAt > new Date(item.lastUsedAt))
      )
        item.lastUsedAt = row._max.createdAt.toISOString();
    }
    for (const row of usage) {
      const item = get(row.provider);
      item.costUsd = row._sum.costUsd;
      if (
        row._max.createdAt &&
        (!item.lastUsedAt || row._max.createdAt > new Date(item.lastUsedAt))
      )
        item.lastUsedAt = row._max.createdAt.toISOString();
    }
    return [...providers.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  });
}

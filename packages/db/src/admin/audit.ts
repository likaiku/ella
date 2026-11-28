import { auditEventDto } from "../account/audit-events.js";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";

export function listPlatformAuditEvents(
  db: Pick<PrismaClient, "auditEvent">,
  input: {
    scope?: "platform" | "organization" | "all";
    action?: string;
    outcome?: string;
    from?: string;
    to?: string;
    cursor?: string;
    limit: number;
  },
) {
  return runAsSystem("read the platform audit log", async () => {
    const scopeWhere =
      input.scope === "platform"
        ? { scope: "platform" }
        : input.scope === "organization"
          ? { scope: "organization", organizationId: { not: null } }
          : {};
    const after = input.cursor
      ? await db.auditEvent.findFirst({
          where: { id: input.cursor, ...scopeWhere },
          select: { id: true, createdAt: true },
        })
      : null;
    if (input.cursor && !after) return { events: [], nextCursor: null };
    const rows = await db.auditEvent.findMany({
      where: {
        ...scopeWhere,
        ...(input.action ? { action: input.action } : {}),
        ...(input.outcome ? { outcome: input.outcome } : {}),
        ...(input.from || input.to
          ? {
              createdAt: {
                ...(input.from ? { gte: new Date(input.from) } : {}),
                ...(input.to ? { lt: new Date(input.to) } : {}),
              },
            }
          : {}),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        createdAt: true,
        organizationId: true,
        scope: true,
        spaceId: true,
        spaceName: true,
        actorType: true,
        actorId: true,
        actorLabel: true,
        action: true,
        targetType: true,
        targetId: true,
        targetLabel: true,
        outcome: true,
        runId: true,
        threadId: true,
        ip: true,
        userAgent: true,
        metadata: true,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    return {
      events: page.map(auditEventDto),
      nextCursor: rows.length > input.limit ? page.at(-1)!.id : null,
    };
  });
}

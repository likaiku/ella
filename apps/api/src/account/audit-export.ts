import type { Actor } from "@ella/contracts";
import { AuditEventFilterSchema } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { auditLogAccess, auditLogScope, exportAuditEvents, recordAuditEvent } from "@ella/db";
import type { Hono } from "hono";

/**
 * `GET /api/audit-events/export`: the organization's audit log as JSON Lines, newest first.
 * Organization `audit:read` receives everyone's events. Another full member receives only their
 * own, without caller addresses. The export is recorded with the existing audit write.
 */
export function mountAuditExportRoute(
  app: Hono,
  deps: { prisma: PrismaClient; sessionActor: (request: Request) => Promise<Actor | null> },
): void {
  app.get("/api/audit-events/export", async (c) => {
    const headers = { "cache-control": "no-store" };
    const actor = await deps.sessionActor(c.req.raw);
    if (!actor) return c.text("Unauthorized", 401, headers);
    const access = await auditLogAccess(deps.prisma, actor);
    if (!access) return c.text("Forbidden", 403, headers);
    const parsed = AuditEventFilterSchema.safeParse(c.req.query());
    if (!parsed.success) return c.text("Invalid filter", 400, headers);
    const filter = auditLogScope(access, parsed.data);
    const recorded = await recordAuditEvent({
      action: "audit_log.exported",
      actor: { type: "user", id: actor.userId },
      organizationId: access.organizationId,
      metadata: filter,
    });
    if (recorded !== "recorded") return c.text("Audit export is unavailable", 503, headers);
    const lines = exportAuditEvents(deps.prisma, access.organizationId, filter, access);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await lines.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      },
      async cancel() {
        await lines.return(undefined);
      },
    });
    return new Response(body, {
      headers: {
        ...headers,
        "content-type": "application/x-ndjson",
        "content-disposition": `attachment; filename="ella-audit-log-${new Date().toISOString().slice(0, 10)}.jsonl"`,
      },
    });
  });
}

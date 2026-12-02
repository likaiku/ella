import type { Actor } from "@ella/contracts";
import { installAuditEventStore } from "@ella/db";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountAuditExportRoute } from "./audit-export.js";

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "owner@example.test",
  isDeploymentOwner: false,
};

const storedEvent = {
  id: "event-1",
  createdAt: new Date("2026-12-02T00:00:00.000Z"),
  organizationId: "org-1",
  scope: "organization",
  spaceId: "space-1",
  spaceName: "Acme",
  actorType: "user",
  actorId: "user-1",
  actorLabel: "owner@example.test",
  action: "credential.changed",
  targetType: "vault_credential",
  targetId: "item-1",
  targetLabel: "chase-personal",
  outcome: "success",
  runId: null,
  threadId: null,
  ip: "203.0.113.5",
  userAgent: "Mozilla/5.0",
  metadata: {
    kind: "vault_credential",
    secret: "super-secret-value",
    note: "Bearer super-secret-value",
  },
};

afterEach(() => installAuditEventStore(undefined));

function exportApp(role: string | null, signedIn = true) {
  const recorded: Array<Record<string, unknown>> = [];
  const findMany = vi.fn(async () => [storedEvent]);
  const prisma = {
    member: {
      findFirst: vi.fn(async () =>
        role ? { id: "member-1", organizationId: "org-1", role } : null,
      ),
    },
    authorizationRole: { findMany: vi.fn(async () => []) },
    auditEvent: {
      findMany,
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        recorded.push(...data);
        return { count: data.length };
      }),
    },
    space: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => ({ email: "owner@example.test" })) },
  };
  installAuditEventStore(prisma as never);
  const app = new Hono();
  mountAuditExportRoute(app, {
    prisma: prisma as never,
    sessionActor: async () => (signedIn ? actor : null),
  });
  return { app, recorded, findMany };
}

describe("audit export", () => {
  it("does not export events if it cannot record the export", async () => {
    const { app, findMany } = exportApp("owner");
    installAuditEventStore(undefined);
    const response = await app.request("/api/audit-events/export");
    expect(response.status).toBe(503);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("records the export and hides secrets and caller addresses from a member", async () => {
    const { app, recorded, findMany } = exportApp("member");
    const response = await app.request("/api/audit-events/export?actorId=someone-else");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('"action":"credential.changed"');
    expect(body).not.toContain("super-secret-value");
    expect(body).not.toContain("203.0.113.5");
    expect(body).not.toContain("Mozilla/5.0");
    expect(recorded).toEqual([
      expect.objectContaining({
        action: "audit_log.exported",
        organizationId: "org-1",
        actorId: "user-1",
      }),
    ]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ organizationId: "org-1", actorId: "user-1" }),
      }),
    );
  });

  it("keeps caller addresses for an organization audit reader", async () => {
    const { app, recorded } = exportApp("admin");
    const response = await app.request("/api/audit-events/export");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("203.0.113.5");
    expect(body).not.toContain("super-secret-value");
    expect(recorded[0]).toMatchObject({
      action: "audit_log.exported",
      organizationId: "org-1",
    });
  });

  it("denies another organization and does not record an export", async () => {
    const { app, recorded, findMany } = exportApp(null);
    const response = await app.request("/api/audit-events/export?spaceId=other-org-space");
    expect(response.status).toBe(403);
    expect(recorded).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("does not update or delete the log, and an unknown caller is unauthorized", async () => {
    const signedIn = exportApp("admin");
    expect(
      (await signedIn.app.request("/api/audit-events/export", { method: "DELETE" })).status,
    ).toBe(404);
    expect(
      (await signedIn.app.request("/api/audit-events/export", { method: "POST" })).status,
    ).toBe(404);
    const signedOut = exportApp("admin", false);
    expect((await signedOut.app.request("/api/audit-events/export")).status).toBe(401);
    expect(signedOut.recorded).toEqual([]);
  });
});

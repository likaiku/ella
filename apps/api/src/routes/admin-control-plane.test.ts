import type { AdminPermission } from "@ella/contracts";
import {
  ADMIN_PERMISSION_VALUES,
  ADMIN_PERMISSIONS,
  PLATFORM_AUDIT_ORGANIZATION_ID,
} from "@ella/contracts";
import { createRouterClient } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const submissionDb = vi.hoisted(() => ({
  listPluginSubmissions: vi.fn(async () => []),
  reviewPluginSubmission: vi.fn(async () => ({
    id: "submission-1",
    email: "member@example.test",
    name: "Plugin",
    website: null,
    logo: "https://example.test/logo.png",
    source: "https://github.com/example/plugin",
    description: "A plugin",
    testing: "Tested locally",
    claim: null,
    status: "approved",
    reason: null,
    createdAt: new Date(0).toISOString(),
    reviewedAt: new Date(0).toISOString(),
  })),
}));
vi.mock("../integrations/plugin-submissions.js", () => submissionDb);

const accessGrantDb = vi.hoisted(() => ({
  listAccessGrants: vi.fn(async () => []),
  createAccessGrant: vi.fn(async () => ({
    id: "grant-1",
    email: "member@example.test",
    creditCents: 500,
    freeMonths: 0,
    createdBy: "operator@example.test",
    status: "pending",
    createdAt: new Date(0).toISOString(),
    appliedAt: null,
  })),
  revokeAccessGrant: vi.fn(async () => ({
    id: "grant-1",
    email: "member@example.test",
    creditCents: 500,
    freeMonths: 0,
    createdBy: "operator@example.test",
    status: "revoked",
    createdAt: new Date(0).toISOString(),
    appliedAt: null,
  })),
}));
vi.mock("../auth/access-grants.js", () => accessGrantDb);

const adminDb = vi.hoisted(() => ({
  listAdminUsers: vi.fn(async () => ({ items: [], nextCursor: null })),
  getAdminUser: vi.fn(async () => ({
    id: "u1",
    name: "User",
    email: "user@example.test",
    emailVerified: true,
    createdAt: new Date(0).toISOString(),
    lastSeenAt: null,
    deactivatedAt: null,
    organizationCount: 1,
    activeSessionCount: 0,
    organizations: [],
  })),
  listAdminOrganizations: vi.fn(async () => ({ items: [], nextCursor: null })),
  getAdminOrganization: vi.fn(async () => ({
    id: "o1",
    name: "Org",
    slug: "org",
    createdAt: new Date(0).toISOString(),
    memberCount: 0,
    spaceCount: 0,
    billingStatus: null,
    members: [],
    spaces: [],
  })),
  listAdminDevices: vi.fn(async () => ({ items: [], nextCursor: null })),
  revokeAdminDevice: vi.fn(async () => ({ ok: true })),
  listAdminRuns: vi.fn(async () => ({ items: [], nextCursor: null })),
  cancelAdminRun: vi.fn(async () => ({
    ok: true,
    runIds: ["r1"],
    spaceIds: [],
    runs: [],
    leases: [],
    computers: [],
  })),
  listAdminModelProviders: vi.fn(async () => []),
  listPlatformAuditEvents: vi.fn(async () => ({ events: [], nextCursor: null })),
  adminDashboard: vi.fn(async () => ({
    generatedAt: new Date(0).toISOString(),
    range: { from: new Date(0).toISOString(), to: new Date(0).toISOString() },
    metrics: {
      users: 0,
      newUsers: 0,
      organizations: 0,
      onlineDevices: 0,
      totalDevices: 0,
      activeRuns: 0,
      runsStarted: 0,
      runsSucceeded: 0,
      runsFailed: 0,
      runSuccessRate: null,
      costUsd: null,
    },
    newUserTrend: [],
    attention: { failedRuns: 0, pendingSubmissions: 0 },
    recentActivity: [],
  })),
  listAdminGrants: vi.fn(async () => []),
  grantAdmin: vi.fn(
    async (
      _db: unknown,
      input: { role: "admin" | "super_admin"; permissions: string[]; expiresAt: Date | null },
    ) => ({
      userId: "u2",
      name: "Granted",
      email: "granted@example.test",
      role: input.role,
      permissions: input.permissions,
      expiresAt: input.expiresAt?.toISOString() ?? null,
      createdAt: new Date(0).toISOString(),
      source: "grant",
    }),
  ),
  revokeAdmin: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ella/db")>()),
  ...adminDb,
}));

const operator = {
  spaceId: "space-operator",
  userId: "operator",
  email: "operator@example.test",
  isDeploymentOwner: false,
};
const member = {
  spaceId: "space-member",
  userId: "member",
  email: "member@example.test",
  isDeploymentOwner: false,
};
const limited = {
  spaceId: "space-limited",
  userId: "limited",
  email: "limited@example.test",
  isDeploymentOwner: false,
};

function setup() {
  let limitedPermissions: AdminPermission[] = [ADMIN_PERMISSIONS.USERS_READ];
  let limitedRole: "admin" | "super_admin" = "admin";
  const disconnect = vi.fn(async () => undefined);
  const auditRows: Array<Record<string, unknown>> = [];
  const auditStore = {
    auditEvent: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        auditRows.push(...data);
        return { count: data.length };
      }),
    },
    space: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => null) },
    member: { findMany: vi.fn(async () => []) },
  };
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        email:
          where.id === "operator"
            ? operator.email
            : where.id === "limited"
              ? limited.email
              : member.email,
        emailVerified: true,
      })),
    },
    adminGrant: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === "limited"
          ? { role: limitedRole, permissions: limitedPermissions, expiresAt: null }
          : null,
      ),
    },
    pluginSubmission: { count: vi.fn(async () => 0) },
    deploymentPlugin: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "p1",
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ...data,
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "p1",
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ...data,
      })),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    deploymentSettings: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => create),
    },
    auditEventForwarding: {
      findUnique: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
    },
    auditEvent: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
  };
  const deps = {
    prisma: prisma as never,
    env: {
      adminEmails: [operator.email],
      defaultProvider: "fake",
      defaultModel: "fake",
      webOrigin: "http://localhost:5173",
    },
    events: { publishSpaceChange: vi.fn(), notify: vi.fn() },
    sandbox: {},
    userDevices: { disconnect },
    billing: { modelCreditsEnabled: true },
    dataDir: "/tmp/admin-rpc-test",
  } as unknown as RouterDeps;
  const router = createRouter(deps);
  return {
    client: (actor: typeof operator | null) => createRouterClient(router, { context: { actor } }),
    setLimitedPermissions: (permissions: AdminPermission[]) => {
      limitedPermissions = permissions;
    },
    setLimitedRole: (role: "admin" | "super_admin") => {
      limitedRole = role;
    },
    disconnect,
    auditRows,
    auditStore,
    prisma,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  adminDb.listAdminUsers.mockResolvedValue({ items: [], nextCursor: null });
  adminDb.cancelAdminRun.mockResolvedValue({
    ok: true,
    runIds: ["r1"],
    spaceIds: [],
    runs: [],
    leases: [],
    computers: [],
  });
});

describe("platform admin RPC", () => {
  it("denies a non-admin on every platform procedure before reading data", async () => {
    const { client, auditStore } = setup();
    const { installAuditEventStore } = await import("@ella/db");
    installAuditEventStore(auditStore as never);
    const api = client(member);
    const calls = [
      () => api.admin.access(),
      () => api.admin.dashboard({ from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }),
      () => api.admin.users.list({}),
      () => api.admin.users.get({ id: "u1" }),
      () => api.admin.organizations.list({}),
      () => api.admin.organizations.get({ id: "o1" }),
      () => api.admin.devices.list({}),
      () => api.admin.devices.revoke({ id: "d1", reason: "confirmed lost device" }),
      () => api.admin.runs.list({}),
      () => api.admin.runs.cancel({ id: "r1", reason: "confirmed runaway run" }),
      () => api.admin.models.list(),
      () => api.admin.audit.list({}),
      () => api.admin.audit.forwarding(),
      () => api.admin.audit.testForwarding(),
      () => api.admin.admins.list(),
      () => api.admin.admins.grant({ email: "member@example.test", permissions: [] }),
      () => api.admin.admins.revoke({ userId: "u1" }),
      () => api.admin.overview(),
      () => api.admin.settings.get(),
      () => api.admin.settings.update({ marketplaceEnabled: false }),
      () => api.admin.plugins.list(),
      () =>
        api.admin.plugins.create({
          displayName: "Plugin",
          source: "https://github.com/example/plugin",
        }),
      () =>
        api.admin.plugins.update({
          id: "p1",
          plugin: { displayName: "Plugin", source: "https://github.com/example/plugin" },
        }),
      () => api.admin.plugins.remove({ id: "p1" }),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(adminDb.listAdminUsers).not.toHaveBeenCalled();
    expect(adminDb.revokeAdminDevice).not.toHaveBeenCalled();
    expect(adminDb.cancelAdminRun).not.toHaveBeenCalled();
    expect(adminDb.grantAdmin).not.toHaveBeenCalled();
    expect(auditStore.auditEvent.createMany).toHaveBeenCalled();
    installAuditEventStore(undefined);
  });

  it("checks explicit grants per action and gives environment admins all access", async () => {
    const { client } = setup();
    await expect(client(limited).admin.users.list({})).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(client(limited).admin.devices.list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(client(operator).admin.access()).resolves.toMatchObject({
      role: "super_admin",
      source: "environment",
    });
    await expect(
      client(operator).admin.dashboard({
        from: "2026-01-01T00:00:00Z",
        to: "2026-01-02T00:00:00Z",
      }),
    ).resolves.toMatchObject({ metrics: { users: 0 } });
  });

  it("reports audit forwarding and posts a test event to the configured receiver", async () => {
    const { client, prisma } = setup();
    prisma.auditEventForwarding.findUnique.mockResolvedValue({
      id: "default",
      lastCreatedAt: new Date("2026-01-01T00:00:00.000Z"),
      lastEventId: "event-1",
      failures: 0,
      nextAttemptAt: null,
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    prisma.auditEvent.count.mockResolvedValue(2);
    vi.stubEnv("AUDIT_LOG_WEBHOOK_URL", "https://siem.example.test/in");
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 202 }));

    await expect(client(operator).admin.audit.forwarding()).resolves.toMatchObject({
      configured: true,
      destinationHost: "siem.example.test",
      authorizationConfigured: false,
      pending: 2,
      lastEventId: "event-1",
    });
    await expect(client(operator).admin.audit.testForwarding()).resolves.toEqual({
      ok: true,
      status: null,
      error: null,
    });
    expect(send).toHaveBeenCalledWith(
      "https://siem.example.test/in",
      expect.objectContaining({ method: "POST" }),
    );
    send.mockRestore();
  });

  it("refuses a test event while the deployment forwards nowhere", async () => {
    const { client } = setup();
    await expect(client(operator).admin.audit.testForwarding()).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("requires the matching permission on every implemented admin action", async () => {
    const { client, setLimitedPermissions, setLimitedRole } = setup();
    const api = client(limited);
    const actions = [
      {
        permission: ADMIN_PERMISSIONS.DASHBOARD_READ,
        call: () =>
          api.admin.dashboard({ from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }),
      },
      { permission: ADMIN_PERMISSIONS.USERS_READ, call: () => api.admin.users.list({}) },
      { permission: ADMIN_PERMISSIONS.USERS_READ, call: () => api.admin.users.get({ id: "u1" }) },
      {
        permission: ADMIN_PERMISSIONS.ORGANIZATIONS_READ,
        call: () => api.admin.organizations.list({}),
      },
      {
        permission: ADMIN_PERMISSIONS.ORGANIZATIONS_READ,
        call: () => api.admin.organizations.get({ id: "o1" }),
      },
      { permission: ADMIN_PERMISSIONS.DEVICES_READ, call: () => api.admin.devices.list({}) },
      {
        permission: ADMIN_PERMISSIONS.DEVICES_REVOKE,
        call: () => api.admin.devices.revoke({ id: "d1", reason: "confirmed lost device" }),
      },
      { permission: ADMIN_PERMISSIONS.RUNS_READ, call: () => api.admin.runs.list({}) },
      {
        permission: ADMIN_PERMISSIONS.RUNS_CANCEL,
        call: () => api.admin.runs.cancel({ id: "r1", reason: "confirmed runaway run" }),
      },
      { permission: ADMIN_PERMISSIONS.MODELS_READ, call: () => api.admin.models.list() },
      { permission: ADMIN_PERMISSIONS.AUDIT_READ, call: () => api.admin.audit.list({}) },
      {
        permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE,
        call: () => api.admin.overview(),
        superOnly: false,
      },
      { permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE, call: () => api.admin.settings.get() },
      {
        permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE,
        call: () => api.admin.settings.update({ marketplaceEnabled: false }),
      },
      { permission: ADMIN_PERMISSIONS.PLUGINS_MANAGE, call: () => api.admin.plugins.list() },
      {
        permission: ADMIN_PERMISSIONS.PLUGINS_MANAGE,
        call: () =>
          api.admin.plugins.create({
            displayName: "Plugin",
            source: "https://github.com/example/plugin",
          }),
      },
      {
        permission: ADMIN_PERMISSIONS.PLUGINS_MANAGE,
        call: () =>
          api.admin.plugins.update({
            id: "p1",
            plugin: { displayName: "Plugin", source: "https://github.com/example/plugin" },
          }),
      },
      {
        permission: ADMIN_PERMISSIONS.PLUGINS_MANAGE,
        call: () => api.admin.plugins.remove({ id: "p1" }),
      },
      {
        permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE,
        call: () => api.admin.admins.list(),
        superOnly: true,
      },
      {
        permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE,
        call: () => api.admin.admins.grant({ email: "member@example.test", permissions: [] }),
        superOnly: true,
      },
      {
        permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE,
        call: () => api.admin.admins.revoke({ userId: "u1" }),
        superOnly: true,
      },
    ];
    for (const action of actions) {
      setLimitedPermissions([action.permission]);
      if (action.superOnly)
        await expect(action.call()).rejects.toMatchObject({ code: "FORBIDDEN" });
      else await expect(action.call()).resolves.toBeDefined();
      setLimitedPermissions([]);
      await expect(action.call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    setLimitedPermissions([...ADMIN_PERMISSION_VALUES]);
    setLimitedRole("super_admin");
    await expect(api.admin.admins.list()).resolves.toEqual({ items: [] });
    await expect(
      api.admin.admins.grant({ email: "member@example.test", permissions: [] }),
    ).resolves.toMatchObject({ source: "grant" });
    await expect(api.admin.admins.revoke({ userId: "u2" })).resolves.toEqual({ ok: true });
  });

  it("requires plugin management for submission RPCs while preserving environment access", async () => {
    const { client, setLimitedPermissions } = setup();
    setLimitedPermissions([ADMIN_PERMISSIONS.USERS_READ]);
    await expect(
      client(limited).marketplace.submissions({ status: "pending" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      client(limited).marketplace.review({ id: "submission-1", decision: "approve" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(submissionDb.listPluginSubmissions).not.toHaveBeenCalled();
    expect(submissionDb.reviewPluginSubmission).not.toHaveBeenCalled();

    setLimitedPermissions([ADMIN_PERMISSIONS.PLUGINS_MANAGE]);
    await expect(client(limited).marketplace.submissions({ status: "pending" })).resolves.toEqual(
      [],
    );
    await expect(
      client(limited).marketplace.review({ id: "submission-1", decision: "approve" }),
    ).resolves.toMatchObject({ status: "approved" });
    await expect(client(operator).marketplace.submissions({ status: "pending" })).resolves.toEqual(
      [],
    );
  });

  it("requires settings management for billing credit grants", async () => {
    const { client, setLimitedPermissions } = setup();
    setLimitedPermissions([ADMIN_PERMISSIONS.USERS_READ]);
    await expect(client(limited).accessGrants.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client(limited).accessGrants.create({ email: "member@example.test", creditCents: 500 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(client(limited).accessGrants.revoke({ id: "grant-1" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(accessGrantDb.listAccessGrants).not.toHaveBeenCalled();
    expect(accessGrantDb.createAccessGrant).not.toHaveBeenCalled();
    expect(accessGrantDb.revokeAccessGrant).not.toHaveBeenCalled();

    setLimitedPermissions([ADMIN_PERMISSIONS.SETTINGS_MANAGE]);
    await expect(client(limited).accessGrants.list()).resolves.toEqual([]);
    await expect(
      client(limited).accessGrants.create({ email: "member@example.test", creditCents: 500 }),
    ).resolves.toMatchObject({ id: "grant-1" });
    await expect(client(limited).accessGrants.revoke({ id: "grant-1" })).resolves.toMatchObject({
      status: "revoked",
    });
    await expect(client(operator).accessGrants.list()).resolves.toEqual([]);
  });

  it("omits dashboard audit activity without audit read permission", async () => {
    const { client, setLimitedPermissions } = setup();
    setLimitedPermissions([ADMIN_PERMISSIONS.DASHBOARD_READ]);
    adminDb.adminDashboard.mockResolvedValueOnce({
      generatedAt: new Date(0).toISOString(),
      range: { from: new Date(0).toISOString(), to: new Date(0).toISOString() },
      metrics: {
        users: 0,
        newUsers: 0,
        organizations: 0,
        onlineDevices: 0,
        totalDevices: 0,
        activeRuns: 0,
        runsStarted: 0,
        runsSucceeded: 0,
        runsFailed: 0,
        runSuccessRate: null,
        costUsd: null,
      },
      newUserTrend: [],
      attention: { failedRuns: 0, pendingSubmissions: 0 },
      recentActivity: [
        {
          id: "private-event",
          createdAt: new Date(0).toISOString(),
          organizationId: null,
          scope: "platform",
          spaceId: null,
          spaceName: null,
          actorType: "system",
          actorId: null,
          actorLabel: null,
          action: "admin.grant",
          targetType: "user",
          targetId: "u1",
          targetLabel: null,
          outcome: "success",
          runId: null,
          threadId: null,
          ip: null,
          userAgent: null,
          metadata: {},
        },
      ],
    } as never);
    const result = await client(limited).admin.dashboard({
      from: "2026-01-01T00:00:00Z",
      to: "2026-01-02T00:00:00Z",
    });
    expect(result.recentActivity).toEqual([]);
    expect(adminDb.adminDashboard).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ includeAudit: false }),
    );
  });

  it("forwards cursor pagination and strips undeclared fields from admin output", async () => {
    const { client } = setup();
    adminDb.listAdminUsers.mockResolvedValueOnce({
      items: [
        {
          id: "u1",
          name: "User",
          email: "user@example.test",
          emailVerified: true,
          createdAt: new Date(0).toISOString(),
          lastSeenAt: null,
          deactivatedAt: null,
          organizationCount: 1,
          activeSessionCount: 0,
          password: "private",
          tokenHash: "private",
          apiKey: "private",
        },
      ],
      nextCursor: "u1",
    } as never);
    const page = await client(operator).admin.users.list({
      query: "user",
      cursor: "previous",
      limit: 1,
    });
    expect(adminDb.listAdminUsers).toHaveBeenCalledWith(expect.anything(), {
      query: "user",
      status: "all",
      cursor: "previous",
      limit: 1,
    });
    expect(page.nextCursor).toBe("u1");
    expect(JSON.stringify(page)).not.toContain("private");
  });

  it("audits sensitive success and denial without exposing reason text", async () => {
    const { client, auditStore, disconnect } = setup();
    const { installAuditEventStore } = await import("@ella/db");
    installAuditEventStore(auditStore as never);
    await expect(
      client(operator).admin.devices.revoke({ id: "d1", reason: "private detailed reason" }),
    ).resolves.toEqual({ ok: true });
    expect(disconnect).toHaveBeenCalledWith("d1");
    await expect(
      client(member).admin.runs.cancel({ id: "r1", reason: "private detailed reason" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client(operator).admin.admins.grant({
        email: "member@example.test",
        permissions: [ADMIN_PERMISSIONS.USERS_READ],
        expiresAt: "2027-01-01T00:00:00Z",
      }),
    ).resolves.toMatchObject({ source: "grant" });
    const rows = auditStore.auditEvent.createMany.mock.calls.flatMap(
      ([call]) => (call as { data: Array<Record<string, unknown>> }).data,
    );
    expect(rows.map((row) => [row.action, row.outcome, row.scope, row.organizationId])).toEqual([
      ["admin.device.revoked", "success", "platform", PLATFORM_AUDIT_ORGANIZATION_ID],
      ["admin.run.cancel", "denied", "platform", PLATFORM_AUDIT_ORGANIZATION_ID],
      ["admin.grant", "success", "platform", PLATFORM_AUDIT_ORGANIZATION_ID],
    ]);
    expect(rows.map((row) => row.targetId)).toEqual(["d1", "r1", "u2"]);
    expect(rows[2]!.metadata).toEqual({
      permission: "admin.settings.manage",
      role: "admin",
      permissions: "admin.users.read",
      expiresAt: "2027-01-01T00:00:00.000Z",
    });
    expect(JSON.stringify(rows)).not.toContain("private detailed reason");
    installAuditEventStore(undefined);
  });

  it("audits settings and plugin mutations with safe metadata on success and failure", async () => {
    const { client, auditStore, prisma } = setup();
    const { installAuditEventStore } = await import("@ella/db");
    installAuditEventStore(auditStore as never);
    const api = client(operator);
    await expect(api.admin.settings.update({ marketplaceEnabled: false })).resolves.toEqual({
      marketplaceEnabled: false,
      githubInstallEnabled: true,
    });
    prisma.deploymentSettings.upsert.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(api.admin.settings.update({ githubInstallEnabled: false })).rejects.toThrow(
      "database unavailable",
    );
    const created = await api.admin.plugins.create({
      displayName: "Team Notes",
      source: "https://github.com/example/plugins#notes",
    });
    prisma.deploymentPlugin.create.mockRejectedValueOnce(new Error("write failed"));
    await expect(
      api.admin.plugins.create({
        displayName: "Other Notes",
        source: "https://github.com/example/other",
      }),
    ).rejects.toThrow("write failed");
    await expect(
      api.admin.plugins.update({
        id: created.id,
        plugin: {
          displayName: "Team Notes",
          source: "https://github.com/example/plugins#notes",
          enabled: false,
        },
      }),
    ).resolves.toMatchObject({ enabled: false });
    prisma.deploymentPlugin.update.mockRejectedValueOnce(new Error("write failed"));
    await expect(
      api.admin.plugins.update({
        id: created.id,
        plugin: {
          displayName: "Team Notes",
          source: "https://github.com/example/plugins#notes",
        },
      }),
    ).rejects.toThrow("write failed");
    await expect(api.admin.plugins.remove({ id: created.id })).resolves.toEqual({ ok: true });

    const rows = auditStore.auditEvent.createMany.mock.calls.flatMap(
      ([call]) => (call as { data: Array<Record<string, unknown>> }).data,
    );
    expect(rows.map((row) => [row.action, row.outcome])).toEqual([
      ["admin.settings.update", "success"],
      ["admin.settings.update", "failure"],
      ["admin.plugins.create", "success"],
      ["admin.plugins.create", "failure"],
      ["admin.plugins.update", "success"],
      ["admin.plugins.update", "failure"],
      ["admin.plugins.remove", "success"],
    ]);
    expect(rows[0]!.metadata).toEqual({
      permission: "admin.settings.manage",
      marketplaceEnabled: false,
    });
    expect(rows[2]!.metadata).toEqual({
      permission: "admin.plugins.manage",
      pluginId: "p1",
      pluginName: "team-notes",
      enabled: true,
    });
    expect(rows[4]!.metadata).toEqual({
      permission: "admin.plugins.manage",
      pluginId: "p1",
      pluginName: "team-notes",
      enabled: false,
    });
    expect(JSON.stringify(rows)).not.toContain("github.com");
    installAuditEventStore(undefined);
  });

  it("audits denied settings, plugin and grant mutations", async () => {
    const { client, auditStore, setLimitedPermissions } = setup();
    const { installAuditEventStore } = await import("@ella/db");
    installAuditEventStore(auditStore as never);
    setLimitedPermissions([]);
    const api = client(limited);
    const plugin = {
      displayName: "Team Notes",
      source: "https://github.com/example/plugins#notes",
    };
    for (const call of [
      () => api.admin.settings.update({ marketplaceEnabled: false }),
      () => api.admin.plugins.create(plugin),
      () => api.admin.plugins.update({ id: "p1", plugin }),
      () => api.admin.plugins.remove({ id: "p1" }),
      () => api.admin.admins.grant({ email: "member@example.test", permissions: [] }),
    ])
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    const rows = auditStore.auditEvent.createMany.mock.calls.flatMap(
      ([call]) => (call as { data: Array<Record<string, unknown>> }).data,
    );
    expect(rows.map((row) => [row.action, row.outcome])).toEqual([
      ["admin.settings.update", "denied"],
      ["admin.plugins.create", "denied"],
      ["admin.plugins.update", "denied"],
      ["admin.plugins.remove", "denied"],
      ["admin.grant", "denied"],
    ]);
    expect(rows.at(-1)!.metadata).toEqual({
      permission: "admin.settings.manage",
      role: "admin",
      permissions: "",
      expiresAt: null,
    });
    installAuditEventStore(undefined);
  });

  it("does not replace a cancellation failure with its audit", async () => {
    const { client, auditStore } = setup();
    const { installAuditEventStore } = await import("@ella/db");
    installAuditEventStore(auditStore as never);
    adminDb.cancelAdminRun.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(
      client(operator).admin.runs.cancel({ id: "r1", reason: "confirmed runaway run" }),
    ).rejects.toThrow("database unavailable");
    expect(auditStore.auditEvent.createMany).toHaveBeenCalledOnce();
    installAuditEventStore(undefined);
  });
});

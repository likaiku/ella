import { appContract } from "@ella/contracts";
import { createLogger, createTestSink, installLogger } from "@ella/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  auditEventDto,
  auditEventRetentionDays,
  auditLogAccess,
  auditLogScope,
  installAuditEventStore,
  listAuditEvents,
  recordAuditEvent,
  recordAuditEventInTransaction,
} from "./audit-events.js";
import { recordSecurityEvent, withSecurityRequest } from "./security-events.js";

function fakeStore() {
  const rows: Array<Record<string, unknown>> = [];
  return {
    rows,
    $queryRaw: vi.fn(async () => [{ bypass: null, key: null, login: "ella_app" }]),
    auditEvent: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        rows.push(...data);
        return { count: data.length };
      }),
    },
    space: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "space-1" ? { organizationId: "org-1", name: "Acme" } : null,
      ),
    },
    user: {
      findUnique: vi.fn(async () => ({ email: "owner@example.test" })),
    },
    member: {
      findMany: vi.fn(async () => [{ organizationId: "org-1" }, { organizationId: "org-2" }]),
    },
  };
}

let sink: ReturnType<typeof createTestSink>;
let store: ReturnType<typeof fakeStore>;

beforeEach(() => {
  sink = createTestSink();
  installLogger(createLogger({ service: "ella-api", sinks: [sink], level: "debug" }));
  store = fakeStore();
  installAuditEventStore(store as never);
});

afterEach(() => installAuditEventStore(undefined));

describe("authorization audit metadata", () => {
  it("keeps the authorization policy version without retaining credential-like fields", async () => {
    await recordAuditEvent({
      action: "authorization.role.created",
      actor: { type: "user", id: "user-1" },
      organizationId: "org-1",
      metadata: { authorizationPolicyVersion: 7, authorization: "Bearer private" },
    });

    expect(store.rows[0]?.metadata).toEqual({ authorizationPolicyVersion: 7 });
  });
});

describe("recordAuditEventInTransaction", () => {
  const approval = {
    action: "tool.approval",
    actor: { type: "user", id: "user-1" },
    spaceId: "space-1",
    target: { type: "tool", id: "gmail_send" },
    outcome: "success",
    runId: "run-1",
    threadId: "thread-1",
    metadata: { decision: "allow", effectKey: "effect-key-1" },
  } as const;

  it("writes the event on the caller's transaction", async () => {
    await recordAuditEventInTransaction(store as never, approval);

    expect(store.rows).toEqual([
      expect.objectContaining({
        organizationId: "org-1",
        action: "tool.approval",
        outcome: "success",
        targetType: "tool",
        targetId: "gmail_send",
        metadata: { decision: "allow", effectKey: "effect-key-1" },
      }),
    ]);
  });

  it("preserves bounded tool lifecycle bindings after the real metadata projection", async () => {
    const metadata = {
      ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`noise${index}`, "x"])),
      stage: "completed",
      contractVersion: 2,
      botId: "bot-1",
      provider: "docker",
      sandboxProvider: "docker",
      sandboxPolicyVersion: 1,
      providerCapabilityVersion: 1,
      vaultMode: "broker",
      policyVersion: 3,
      authorizationPolicyVersion: 4,
      authorizationSnapshotVersion: 2,
      authorizationSnapshotPolicyVersion: 4,
      authorizationSnapshotRunId: "run-1",
      authorizationRoleIds: "role-1",
      authorizationDepartmentIds: "department-1",
      authorizationReasonCode: "allowed",
      authorizationSource: "frozen_ceiling",
      manifestVersion: 7,
      manifestDigest: "a".repeat(64),
      requestHash: "b".repeat(64),
      effectKey: "effect-key",
      effectId: "effect-1",
      approvalManifestDigest: "c".repeat(64),
      approvalApprovedByUserId: "user-1",
      environment: "sandbox",
      cleanupState: "cleaned",
      costUsd: 0.01,
      durationMs: 25,
      secret: "must-not-persist",
      prompt: "must-not-persist",
    };
    await recordAuditEventInTransaction(store as never, {
      action: "tool.completed",
      actor: { type: "bot", id: "bot-1", label: "Researcher" },
      spaceId: "space-1",
      runId: "run-1",
      threadId: "thread-1",
      metadata,
    });
    expect(store.rows[0]?.metadata).toMatchObject({
      stage: "completed",
      contractVersion: 2,
      botId: "bot-1",
      provider: "docker",
      sandboxPolicyVersion: 1,
      providerCapabilityVersion: 1,
      vaultMode: "broker",
      policyVersion: 3,
      authorizationPolicyVersion: 4,
      authorizationSnapshotVersion: 2,
      authorizationSnapshotPolicyVersion: 4,
      authorizationSnapshotRunId: "run-1",
      authorizationRoleIds: "role-1",
      authorizationDepartmentIds: "department-1",
      authorizationReasonCode: "allowed",
      authorizationSource: "frozen_ceiling",
      manifestVersion: 7,
      manifestDigest: "a".repeat(64),
      requestHash: "b".repeat(64),
      effectKey: "effect-key",
      effectId: "effect-1",
      approvalManifestDigest: "c".repeat(64),
      approvalApprovedByUserId: "user-1",
      environment: "sandbox",
      cleanupState: "cleaned",
      costUsd: 0.01,
      durationMs: 25,
    });
    expect(JSON.stringify(store.rows)).not.toContain("must-not-persist");
  });

  it("throws when the write fails so the caller's transaction rolls back", async () => {
    store.auditEvent.createMany.mockRejectedValueOnce(new Error("connection reset"));

    await expect(recordAuditEventInTransaction(store as never, approval)).rejects.toThrow(
      "connection reset",
    );
    expect(store.rows).toEqual([]);
  });
});

describe("recordAuditEvent", () => {
  it("preserves required bindings on standalone tool audit writes too", async () => {
    await recordAuditEvent({
      action: "tool.policy_decided",
      actor: { type: "bot", id: "bot-1", label: "Researcher" },
      spaceId: "space-1",
      runId: "run-1",
      metadata: {
        ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`noise${index}`, "x"])),
        contractVersion: 2,
        stage: "policy_decided",
        authorizationPolicyVersion: 4,
        authorizationRoleIds: "role-1",
        manifestVersion: 7,
        manifestDigest: "a".repeat(64),
        requestHash: "b".repeat(64),
      },
    });
    expect(store.rows[0]?.metadata).toMatchObject({
      contractVersion: 2,
      stage: "policy_decided",
      authorizationPolicyVersion: 4,
      authorizationRoleIds: "role-1",
      manifestVersion: 7,
      manifestDigest: "a".repeat(64),
      requestHash: "b".repeat(64),
    });
  });

  it("copies labels so the row reads the same after its space and bot are gone", async () => {
    await recordAuditEvent({
      action: "tool.call",
      actor: { type: "bot", id: "bot-1", label: "Researcher" },
      spaceId: "space-1",
      target: { type: "tool", id: "gmail_send", label: "Gmail send" },
      runId: "run-1",
      threadId: "thread-1",
      metadata: { effectId: "effect-1" },
    });
    expect(store.rows).toEqual([
      expect.objectContaining({
        organizationId: "org-1",
        spaceId: "space-1",
        spaceName: "Acme",
        actorType: "bot",
        actorId: "bot-1",
        actorLabel: "Researcher",
        action: "tool.call",
        targetLabel: "Gmail send",
        outcome: "success",
        runId: "run-1",
        threadId: "thread-1",
        metadata: { effectId: "effect-1" },
      }),
    ]);
  });

  it("names a member's use in the space, and a guest's account item use in theirs", async () => {
    // space-1 belongs to org-1; a guest owns org-own, made before org-later.
    const roles: Record<string, string | undefined> = { owner: "owner", guest: "guest" };
    Object.assign(store.member, {
      findUnique: vi.fn(
        async ({ where }: { where: { organizationId_userId: { userId: string } } }) => {
          const role = roles[where.organizationId_userId.userId];
          return role ? { role } : null;
        },
      ),
      findMany: vi.fn(async () => [
        { organizationId: "org-own", role: "owner" },
        { organizationId: "org-later", role: "owner" },
      ]),
    });
    const use = (userId: string, scope = "account") =>
      recordAuditEvent({
        action: "credential.used",
        actor: { type: "bot", id: "bot-1", label: "Researcher" },
        spaceId: "space-1",
        userId,
        target: { type: "vault_credential", id: "item-1", label: "chase-personal" },
        metadata: { scope, name: "chase-personal", site: "https://bank.example.test" },
      });
    const landed = () =>
      store.rows.splice(0).map((row) => [row.organizationId, row.targetLabel ?? "withheld"]);
    await use("owner");
    expect(landed()).toEqual([["org-1", "chase-personal"]]);
    // One whose membership is gone mid-write counts as a guest: an account item's use is unnamed
    // in the space's, and named, at the same time, in the oldest organization they own.
    for (const person of ["guest", "departed"]) {
      await use(person);
      const [inSpace, own] = store.rows;
      expect(inSpace?.createdAt).toEqual(own?.createdAt);
      expect(landed()).toEqual([
        ["org-1", "withheld"],
        ["org-own", "chase-personal"],
      ]);
      // A Space vault item's use stays in the space alone.
      await use(person, "space");
      expect(landed()).toEqual([["org-1", "withheld"]]);
    }
    // Owning none, the use stays in the space it happened in, unnamed, rather than being lost.
    store.member.findMany.mockResolvedValue([]);
    await use("guest");
    await use("departed");
    expect(landed()).toEqual([
      ["org-1", "withheld"],
      ["org-1", "withheld"],
    ]);
    expect(sink.events.filter((event) => event.level === "error")).toEqual([]);
  });

  it("records a user's caller and gives an account-wide event to each of their organizations", async () => {
    await withSecurityRequest({ ip: "203.0.113.5", userAgent: "Mozilla/5.0" }, () =>
      recordAuditEvent({ action: "auth.sign_in", actor: { type: "user", id: "user-1" } }),
    );
    expect(store.rows.map((row) => row.organizationId)).toEqual(["org-1", "org-2"]);
    expect(store.rows[0]).toMatchObject({
      actorLabel: "owner@example.test",
      ip: "203.0.113.5",
      userAgent: "Mozilla/5.0",
    });
  });

  it("stores one platform row without copying it into organizations", async () => {
    await recordAuditEvent({
      action: "admin.device.revoked",
      actor: { type: "user", id: "user-1" },
      scope: "platform",
      target: { type: "device", id: "device-1" },
      metadata: { reasonLength: 9 },
    });
    expect(store.member.findMany).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      organizationId: "platform",
      scope: "platform",
      action: "admin.device.revoked",
    });
  });

  it("keeps platform rows compatible with the previous release's audit forwarder", async () => {
    await recordAuditEvent({
      action: "admin.settings.updated",
      actor: { type: "user", id: "user-1" },
      scope: "platform",
    });
    expect(store.rows[0]).toMatchObject({ organizationId: "platform", scope: "platform" });
    expect(
      auditEventDto({
        ...store.rows[0],
        id: "audit-1",
        createdAt: new Date("2026-11-27T00:00:00.000Z"),
      } as never),
    ).toMatchObject({
      organizationId: null,
      scope: "platform",
    });
  });

  it("keeps secret values and message content out of the row", async () => {
    await recordAuditEvent({
      action: "credential.changed",
      actor: { type: "user", id: "user-1" },
      spaceId: "space-1",
      metadata: {
        kind: "vault_credential",
        name: "GITHUB_TOKEN",
        secret: "ghp-secret-value",
        apiKey: "sk-test-value",
        message: "send the quarterly numbers",
        note: "Bearer fake-bearer-value",
      },
    });
    const stored = JSON.stringify(store.rows);
    for (const sensitive of ["ghp-secret-value", "sk-test-value", "quarterly", "fake-bearer"]) {
      expect(stored).not.toContain(sensitive);
    }
    expect(store.rows[0]?.metadata).toMatchObject({
      kind: "vault_credential",
      name: "GITHUB_TOKEN",
    });
  });

  it("never throws, reports the failed write, and logs the event it could not store", async () => {
    store.auditEvent.createMany.mockRejectedValueOnce(new Error("connection reset"));
    await expect(
      recordAuditEvent({
        action: "space.deleted",
        actor: { type: "user", id: "user-1" },
        organizationId: "org-1",
        target: { type: "space", id: "space-9", label: "Old" },
      }),
    ).resolves.toBe("failed");
    expect(sink.events.find((event) => event.message === "audit.event.write_failed")).toMatchObject(
      {
        level: "error",
        "audit.event.action": "space.deleted",
        "audit.event.actor": "user:user-1",
        "audit.event.target": "space:space-9",
      },
    );
  });
});

describe("security events in the audit log", () => {
  it("records an account's own security action in its organization", async () => {
    await recordSecurityEvent({
      type: "credential.deleted",
      userId: "user-1",
      spaceId: "space-1",
      metadata: { kind: "model", provider: "openrouter" },
    });
    expect(store.rows).toEqual([
      expect.objectContaining({
        organizationId: "org-1",
        action: "credential.deleted",
        actorType: "user",
        actorId: "user-1",
        targetType: "model",
      }),
    ]);
  });

  // Each vault event as its route or tool builds it; scope is undefined where an app that predates
  // Space overrides leaves it out of a save or a removal.
  const vaultEvents = {
    import: (scope?: "account" | "space") =>
      recordSecurityEvent({
        type: "credential.created",
        userId: "person",
        spaceId: "space-1",
        metadata: { procedure: "vault.import", kind: "vault_credential", scope },
      }),
    save: (scope?: "account" | "space") =>
      recordSecurityEvent({
        type: "credential.changed",
        userId: "person",
        spaceId: "space-1",
        metadata: {
          procedure: "vault.put",
          kind: "vault_credential",
          scope,
          name: "chase-personal",
        },
      }),
    remove: (scope?: "account" | "space") =>
      recordSecurityEvent({
        type: "credential.deleted",
        userId: "person",
        spaceId: "space-1",
        metadata: {
          procedure: "vault.remove",
          kind: "vault_credential",
          scope,
          name: "chase-personal",
        },
      }),
    reveal: (scope?: "account" | "space") =>
      recordSecurityEvent({
        type: "credential.revealed",
        userId: "person",
        spaceId: "space-1",
        metadata: {
          procedure: "vault.reveal",
          kind: "vault_credential",
          scope,
          name: "chase-personal",
        },
      }),
    use: (scope?: "account" | "space") =>
      recordAuditEvent({
        action: "credential.used",
        actor: { type: "bot", id: "bot-1", label: "Researcher" },
        spaceId: "space-1",
        userId: "person",
        target: { type: "vault_credential", id: "item-1", label: "chase-personal" },
        metadata: {
          tool: "browser_act",
          scope,
          name: "chase-personal",
          kind: "login",
          site: "https://bank.example.test",
        },
      }),
    // A command variable a shell command was sent with: a use that has no site.
    shell: (scope?: "account" | "space") =>
      recordAuditEvent({
        action: "credential.used",
        actor: { type: "bot", id: "bot-1", label: "Researcher" },
        spaceId: "space-1",
        userId: "person",
        target: { type: "vault_credential", id: "item-1", label: "chase-personal" },
        metadata: { tool: "shell", scope, name: "chase-personal", kind: "command" },
      }),
  };
  const uses = ["use", "shell"];
  // space-1 belongs to org-1, and the person's own organization is org-own. An account vault item
  // is its person's own; a Space vault item, or one whose vault isn't said, is recorded only in
  // the Space's organization, named there only for a full member of it.
  const N = "named";
  const W = "withheld";
  const both = [
    ["org-1", W],
    ["org-own", N],
  ];
  const matrix: [string, "account" | "space" | undefined, string[][], string[][]][] = [
    // Who acts, the item's vault, then the rows of an action of theirs (import, save, remove,
    // reveal) and of a bot's use in a run of theirs, on a site or in a shell.
    ["member", "account", [["org-1", W]], [["org-1", N]]],
    ["member owning an organization", "account", [["org-own", N]], [["org-1", N]]],
    ["member", "space", [["org-1", N]], [["org-1", N]]],
    ["member", undefined, [["org-1", N]], [["org-1", N]]],
    // An account vault action of their own happened in no space; a use did.
    ["guest owning an organization", "account", [["org-own", N]], both],
    // Nothing of a Space vault item reaches their own organization.
    ["guest owning an organization", "space", [["org-1", W]], [["org-1", W]]],
    ["guest owning an organization", undefined, [["org-1", W]], [["org-1", W]]],
    ["guest owning none", "account", [["org-1", W]], [["org-1", W]]],
    ["guest owning none", "space", [["org-1", W]], [["org-1", W]]],
    ["guest owning none", undefined, [["org-1", W]], [["org-1", W]]],
  ];
  it.each(
    matrix.flatMap(([who, scope, action, use]) =>
      Object.keys(vaultEvents).map((kind) => ({
        kind: kind as keyof typeof vaultEvents,
        who,
        scope,
        vault: scope ?? "unknown",
        rows: uses.includes(kind) ? use : action,
        lands: (uses.includes(kind) ? use : action).map((row) => row.join(" ")).join(", "),
      })),
    ),
  )(
    "$kind by a $who of an item in the $vault vault: $lands",
    async ({ kind, who, scope, rows }) => {
      Object.assign(store.member, {
        findUnique: vi.fn(async () => ({ role: who.startsWith("member") ? "member" : "guest" })),
        findMany: vi.fn(async () =>
          who.endsWith("owning an organization")
            ? [{ organizationId: "org-own", role: "owner" }]
            : [],
        ),
      });
      await vaultEvents[kind](scope);
      // Exactly these organizations: no row anywhere else.
      expect(store.rows.map((row) => row.organizationId)).toEqual(rows.map(([org]) => org));
      if (scope !== "account")
        expect(store.rows.filter((row) => row.organizationId !== "org-1")).toEqual([]);
      for (const [index, [org, named]] of rows.entries()) {
        const row = store.rows[index]!;
        const text = JSON.stringify(row);
        // The actor is kept either way.
        expect(row.actorType).toBe(uses.includes(kind) ? "bot" : "user");
        // The shared space's name stays out of the person's own organization.
        expect(row.spaceName).toBe(org === "org-own" ? null : "Acme");
        if (org === "org-own") expect(text).not.toContain("Acme");
        if (named === W) {
          // Nothing that names the item anywhere in the row: no target label, and of its metadata
          // only the kind, scope, tool and procedure.
          expect(row.targetLabel).toBeNull();
          for (const name of ["chase-personal", "bank.example.test"])
            expect(text).not.toContain(name);
          for (const key of Object.keys(row.metadata as object))
            expect(["procedure", "kind", "scope", "tool"]).toContain(key);
        } else {
          // An import's event never carries the login's name; a use names it and its site.
          if (kind !== "import") expect(text).toContain("chase-personal");
          if (uses.includes(kind)) expect(row).toMatchObject({ targetLabel: "chase-personal" });
          if (kind === "use") expect(text).toContain("bank.example.test");
        }
      }
      if (store.rows.length > 1) expect(store.rows[0]?.createdAt).toEqual(store.rows[1]?.createdAt);
    },
  );

  it("leaves deployment-wide signals out", async () => {
    await recordSecurityEvent({ type: "auth.sign_in.failed", ip: "203.0.113.5" });
    await recordSecurityEvent({ type: "rate_limit.hit", userId: "user-1", ip: "203.0.113.5" });
    await recordSecurityEvent({ type: "deployment.settings.changed", userId: "user-1" });
    expect(store.rows).toEqual([]);
  });
});

describe("who reads the audit log", () => {
  const actor = { userId: "user-1", spaceId: "space-1" };
  const withRole = (
    role: string | null,
    permissions: { permissionKey: string; scope: string }[] = [],
  ) => {
    const findFirst = vi.fn(async (_args: unknown) =>
      role ? { id: "member-1", organizationId: "org-1", role } : null,
    );
    const findMany = vi.fn(async () => [{ permissions }]);
    return {
      db: { member: { findFirst }, authorizationRole: { findMany } } as never,
      findFirst,
      findMany,
    };
  };

  it("gives organization audit readers everyone's events and other members only their own", async () => {
    expect(await auditLogAccess(withRole("owner").db, actor)).toEqual({
      organizationId: "org-1",
      actorId: null,
    });
    expect(await auditLogAccess(withRole("admin").db, actor)).toEqual({
      organizationId: "org-1",
      actorId: null,
    });
    // Better Auth stores several roles comma-separated.
    expect(await auditLogAccess(withRole("member,admin").db, actor)).toEqual({
      organizationId: "org-1",
      actorId: null,
    });
    const member = withRole("member");
    expect(await auditLogAccess(member.db, actor)).toEqual({
      organizationId: "org-1",
      actorId: "user-1",
    });
    expect(member.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: "org-1",
          kind: "custom",
          members: { some: { memberId: "member-1" } },
        },
      }),
    );
  });

  it("lets a custom organization audit:read grant read everyone's events, and no narrower grant", async () => {
    expect(
      await auditLogAccess(
        withRole("member", [{ permissionKey: "audit:read", scope: "organization" }]).db,
        actor,
      ),
    ).toEqual({ organizationId: "org-1", actorId: null });
    expect(
      await auditLogAccess(
        withRole("member", [{ permissionKey: "audit:read", scope: "space" }]).db,
        actor,
      ),
    ).toEqual({ organizationId: "org-1", actorId: "user-1" });
    expect(
      await auditLogAccess(
        withRole("member", [{ permissionKey: "audit:read", scope: "own" }]).db,
        actor,
      ),
    ).toEqual({ organizationId: "org-1", actorId: "user-1" });
  });

  it("gives nothing to someone outside the space's organization or only a guest of it", async () => {
    expect(await auditLogAccess(withRole(null).db, actor)).toBeNull();
    const { db, findFirst } = withRole(null);
    await auditLogAccess(db, actor);
    expect(findFirst.mock.calls[0]![0]).toMatchObject({
      where: { userId: "user-1", role: { not: "guest" } },
    });
  });

  it("overrides an actor filter a member asked for, and leaves an admin's alone", () => {
    expect(auditLogScope({ actorId: "user-1" }, { actorId: "user-2", action: "x" })).toEqual({
      actorId: "user-1",
      action: "x",
    });
    expect(auditLogScope({ actorId: "user-1" }, {})).toEqual({ actorId: "user-1" });
    expect(auditLogScope({ actorId: null }, { actorId: "user-2" })).toEqual({ actorId: "user-2" });
  });
});

describe("listAuditEvents", () => {
  it("scopes every query to the organization and pages past the cursor", async () => {
    const createdAt = new Date("2026-10-30T10:00:00.000Z");
    const row = (id: string) => ({
      id,
      createdAt,
      organizationId: "org-1",
      scope: "organization",
      spaceId: null,
      spaceName: null,
      actorType: "user",
      actorId: "user-1",
      actorLabel: null,
      action: "space.created",
      targetType: null,
      targetId: null,
      targetLabel: null,
      outcome: "success",
      runId: null,
      threadId: null,
      ip: null,
      userAgent: null,
      metadata: {},
    });
    const db = {
      auditEvent: {
        findFirst: vi.fn(async () => ({ id: "event-9", createdAt })),
        findMany: vi.fn(async (_args: unknown) => [row("event-8"), row("event-7"), row("event-6")]),
      },
    };
    const page = await listAuditEvents(
      db as never,
      "org-1",
      {
        cursor: "event-9",
        limit: 2,
        action: "space.created",
      },
      { actorId: null },
    );
    expect(page.events.map((event) => event.id)).toEqual(["event-8", "event-7"]);
    expect(page.nextCursor).toBe("event-7");
    expect(db.auditEvent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "event-9", organizationId: "org-1" } }),
    );
    const where = (db.auditEvent.findMany.mock.calls[0]![0] as { where: Record<string, unknown> })
      .where;
    expect(where).toMatchObject({ organizationId: "org-1", action: "space.created" });
  });

  it("returns nothing when the cursor belongs to another organization", async () => {
    const findMany = vi.fn();
    const db = {
      auditEvent: {
        findFirst: vi.fn(async () => null),
        findMany,
      },
    };
    const page = await listAuditEvents(
      db as never,
      "org-1",
      { cursor: "event-other", limit: 10 },
      { actorId: null },
    );
    expect(page).toEqual({ events: [], nextCursor: null });
    expect(findMany).not.toHaveBeenCalled();
    expect(db.auditEvent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "event-other", organizationId: "org-1" } }),
    );
  });

  it("hides caller addresses from a member and never returns a secret", async () => {
    const createdAt = new Date("2026-12-02T00:00:00.000Z");
    const row = {
      id: "event-1",
      createdAt,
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
        apiKey: "sk-live-secret-value",
        note: "Bearer super-secret-value",
        attempts: 2,
      },
    };
    const db = {
      auditEvent: {
        findMany: vi.fn(async () => [row]),
      },
    };
    const member = await listAuditEvents(
      db as never,
      "org-1",
      { limit: 10 },
      { actorId: "user-1" },
    );
    const reader = await listAuditEvents(db as never, "org-1", { limit: 10 }, { actorId: null });
    const memberText = JSON.stringify(member);
    const readerText = JSON.stringify(reader);
    expect(member.events[0]).toMatchObject({
      action: "credential.changed",
      actorLabel: "owner@example.test",
      targetLabel: "chase-personal",
      ip: null,
      userAgent: null,
      metadata: { kind: "vault_credential", attempts: 2 },
    });
    expect(reader.events[0]).toMatchObject({
      ip: "203.0.113.5",
      userAgent: "Mozilla/5.0",
      actorLabel: "owner@example.test",
    });
    for (const text of [memberText, readerText]) {
      expect(text).not.toContain("super-secret-value");
      expect(text).not.toContain("sk-live-secret-value");
    }
    expect(member.events[0]?.metadata).not.toHaveProperty("secret");
    expect(member.events[0]?.metadata).not.toHaveProperty("apiKey");
    expect(db.auditEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ organizationId: "org-1" }) }),
    );
  });
});

describe("audit procedures", () => {
  it("has no procedure that updates or deletes an audit event", () => {
    const names: string[] = [];
    const walk = (node: unknown, prefix: string) => {
      if (!node || typeof node !== "object") return;
      if ("~orpc" in node) {
        names.push(prefix);
        return;
      }
      for (const [key, value] of Object.entries(node)) {
        if (key.startsWith("~")) continue;
        walk(value, prefix ? `${prefix}/${key}` : key);
      }
    };
    walk(appContract, "");
    expect(names).toContain("audit/events");
    expect(names.filter((name) => name.startsWith("audit/"))).toEqual(["audit/events"]);
    expect(
      names.filter(
        (name) => name.includes("audit") && /(update|delete|remove|patch|edit)/.test(name),
      ),
    ).toEqual([]);
  });
});

describe("stored audit metadata", () => {
  const row = (id: string, metadata: unknown) =>
    ({ id, createdAt: new Date(0), actorType: "user", outcome: "success", metadata }) as never;

  it("keeps every value it can read beside one in another shape", () => {
    const metadata = { tool: "shell", attempts: 2, nested: { private: "detail" }, list: ["x"] };
    for (let read = 0; read < 2; read += 1)
      expect(auditEventDto(row("audit-mixed", metadata)).metadata).toEqual({
        tool: "shell",
        attempts: 2,
      });
    expect(sink.events).toMatchObject([
      { level: "warn", table: "audit_events", column: "metadata", id: "audit-mixed", dropped: 2 },
    ]);
    expect(JSON.stringify(sink.events)).not.toContain("detail");
  });

  it("reads a value that is not an object as no metadata", () => {
    expect(auditEventDto(row("audit-list", ["x"])).metadata).toEqual({});
    expect(auditEventDto(row("audit-none", null)).metadata).toEqual({});
  });
});

describe("auditEventRetentionDays", () => {
  it("defaults to a year when unset or blank", () => {
    expect(auditEventRetentionDays({})).toBe(365);
    expect(auditEventRetentionDays({ AUDIT_EVENT_RETENTION_DAYS: " " })).toBe(365);
  });

  it("reads a whole number of days", () => {
    expect(auditEventRetentionDays({ AUDIT_EVENT_RETENTION_DAYS: " 730 " })).toBe(730);
    expect(auditEventRetentionDays({ AUDIT_EVENT_RETENTION_DAYS: "36500" })).toBe(36_500);
  });

  it.each(["0", "-1", "abc", "1.5", "2y", "730 days", "36501", "99999999999999"])(
    "refuses %j instead of falling back or never pruning",
    (value) => {
      expect(() => auditEventRetentionDays({ AUDIT_EVENT_RETENTION_DAYS: value })).toThrow(
        /AUDIT_EVENT_RETENTION_DAYS must be a whole number of days from 1 to 36500/,
      );
    },
  );
});

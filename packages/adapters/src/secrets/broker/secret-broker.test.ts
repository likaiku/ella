import type { SandboxPolicy } from "@ella/adapter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storeBotSecret } from "../bot-secrets.js";
import { fakeDatabase } from "../bot-secrets.test-support.js";
import { EncryptedSecretStore } from "../secrets.js";
import type { VaultItemUse } from "../vault/vault-access.js";
import { SecretBroker, SecretBrokerServer } from "./secret-broker.js";

const scope = { userId: "user-1", spaceId: "space-1", botId: "bot-1" };
const secretStore = new EncryptedSecretStore("test-only-broker-encryption-key");
const servers: SecretBrokerServer[] = [];
const frozenPolicy: SandboxPolicy = {
  policyVersion: 1,
  profile: "strict",
  providerKind: "test-computer",
  providerCapabilityVersion: 2,
  isolation: "run",
  files: {
    roots: [{ path: "workspace", access: "write" }],
    denyOutsideRoots: true,
  },
  network: { default: "deny", allowedTargets: [{ host: "api.example.test", port: 443 }] },
  resources: { cpuCount: 1, memoryMb: 512, diskMb: 1024, pids: 32 },
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock"],
  credentials: { mode: "broker" },
  capturedAt: "2026-09-01T00:00:00.000Z",
};

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function setup() {
  const db = fakeDatabase();
  let storedRun: Record<string, unknown> | null = {
    id: "run-1",
    status: "running",
    completedAt: null,
    userId: scope.userId,
    spaceId: scope.spaceId,
    botId: scope.botId,
    sandboxPolicySnapshot: frozenPolicy,
  };
  Object.assign(db.prisma, {
    spaceMember: { findUnique: vi.fn(async () => ({ id: "membership-1" })) },
    run: {
      findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        storedRun && Object.entries(where).every(([key, value]) => storedRun?.[key] === value)
          ? {
              id: storedRun.id,
              status: storedRun.status,
              completedAt: storedRun.completedAt,
              sandboxPolicySnapshot: storedRun.sandboxPolicySnapshot,
            }
          : null,
      ),
    },
  });
  await saveApi(db);
  const uses: Array<{ item: VaultItemUse; site: string; subject: string }> = [];
  const broker = new SecretBroker({
    prisma: db.prisma,
    secretStore,
    recordUse: async (item, site, subject) => {
      uses.push({ item, site, subject });
    },
  });
  const handle = await broker.issue({
    scope,
    name: "api",
    origin: "https://api.example.test",
    subject: "run-1",
  });
  if (!handle) throw new Error("expected a broker handle");
  return {
    db,
    broker,
    uses,
    handle,
    setRun: (run: Record<string, unknown> | null) => {
      storedRun = run;
    },
  };
}

async function saveApi(db: ReturnType<typeof fakeDatabase>, plaintext = "fake-broker-secret") {
  await storeBotSecret({
    prisma: db.prisma,
    secretStore,
    scope,
    destination: { name: "api", origin: "https://api.example.test", auth: { type: "bearer" } },
    plaintext,
  });
}

function remote(body = "ok") {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(JSON.stringify({ echoed: body }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  return { fetch, resolveHostname: async () => [{ address: "203.0.113.10", family: 4 as const }] };
}

describe("SecretBroker", () => {
  it.each([
    ["missing Run", null],
    [
      "missing policy",
      {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        sandboxPolicySnapshot: null,
      },
    ],
    [
      "damaged policy",
      {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        sandboxPolicySnapshot: { policyVersion: 2 },
      },
    ],
    [
      "unsupported profile",
      {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        sandboxPolicySnapshot: { ...frozenPolicy, profile: "standard" },
      },
    ],
    [
      "legacy credentials",
      {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        sandboxPolicySnapshot: { ...frozenPolicy, credentials: { mode: "legacy_env" } },
      },
    ],
    [
      "another Bot's Run",
      {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-2",
        sandboxPolicySnapshot: frozenPolicy,
      },
    ],
    [
      "another Space's Run",
      {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-2",
        botId: "bot-1",
        sandboxPolicySnapshot: frozenPolicy,
      },
    ],
  ])("refuses issuance for a %s", async (_label, run) => {
    const { db, broker, setRun } = await setup();
    setRun(run);
    await expect(
      broker.issue({ scope, name: "api", origin: "https://api.example.test", subject: "run-1" }),
    ).resolves.toBeNull();
    expect(db.prisma.secretBrokerHandle.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another host", [{ host: "other.example.test", port: 443 }]],
    ["another port", [{ host: "api.example.test", port: 8443 }]],
  ])(
    "refuses a destination outside the frozen allowlist for %s",
    async (_label, allowedTargets) => {
      const { db, broker, setRun } = await setup();
      setRun({
        id: "run-1",
        userId: scope.userId,
        spaceId: scope.spaceId,
        botId: scope.botId,
        sandboxPolicySnapshot: { ...frozenPolicy, network: { default: "deny", allowedTargets } },
      });
      await expect(
        broker.issue({ scope, name: "api", origin: "https://api.example.test", subject: "run-1" }),
      ).resolves.toBeNull();
      await expect(broker.issueAvailable({ scope, subject: "run-1" })).resolves.toEqual([]);
      expect(db.prisma.secretBrokerHandle.create).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["completed", "failed", "cancelled"])(
    "refuses a handle after its Run is %s",
    async (status) => {
      const { broker, handle, setRun } = await setup();
      setRun({
        id: "run-1",
        status,
        completedAt: new Date(),
        userId: scope.userId,
        spaceId: scope.spaceId,
        botId: scope.botId,
        sandboxPolicySnapshot: frozenPolicy,
      });
      const transport = remote();
      await expect(
        broker.redeem(
          handle.token,
          { handle: handle.token, request: { name: "api", url: "https://api.example.test/items" } },
          transport,
        ),
      ).resolves.toEqual({ error: "This credential cannot be sent to that destination." });
      expect(transport.fetch).not.toHaveBeenCalled();
    },
  );

  it("rechecks the originating Run and its frozen policy before decrypting", async () => {
    const { db, broker, handle, setRun } = await setup();
    await saveApi(db);
    setRun({
      id: "run-1",
      status: "running",
      completedAt: null,
      userId: scope.userId,
      spaceId: scope.spaceId,
      botId: scope.botId,
      sandboxPolicySnapshot: {
        ...frozenPolicy,
        network: { default: "deny", allowedTargets: [{ host: "other.example.test" }] },
      },
    });
    const load = vi.spyOn(secretStore, "load");
    const transport = remote();
    await expect(
      broker.redeem(
        handle.token,
        { handle: handle.token, request: { name: "api", url: "https://api.example.test/items" } },
        transport,
      ),
    ).resolves.toEqual({ error: "This credential cannot be sent to that destination." });
    expect(load).not.toHaveBeenCalled();
    expect(transport.fetch).not.toHaveBeenCalled();
    load.mockRestore();
  });

  it("issues opaque, expiring, single-use handles and records the host-side use", async () => {
    const { db, broker, handle, uses } = await setup();
    await saveApi(db);
    expect(handle.token).toMatch(/^sb_[\w-]+$/);
    expect(JSON.stringify(handle)).not.toContain("fake-broker-secret");
    const transport = remote();
    const result = await broker.redeem(
      handle.token,
      {
        handle: handle.token,
        request: {
          name: "api",
          url: "https://api.example.test/items",
          method: "POST",
          body: "hello",
        },
      },
      transport,
    );
    expect(result).toMatchObject({ status: 200, body: { echoed: "ok" } });
    expect(transport.fetch.mock.calls[0]![1]?.body).toBe("hello");
    expect(uses).toEqual([
      {
        item: expect.objectContaining({ name: "api", kind: "bearer" }),
        site: "https://api.example.test",
        subject: "run-1",
      },
    ]);
    expect(JSON.stringify(uses)).not.toContain("fake-broker-secret");
    const headers = new Headers(transport.fetch.mock.calls[0]![1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer fake-broker-secret");
    await expect(
      broker.redeem(
        handle.token,
        { handle: handle.token, request: { name: "api", url: "https://api.example.test/" } },
        transport,
      ),
    ).resolves.toEqual({ error: "Secret handle is invalid, expired, or already used." });
    expect(transport.fetch).toHaveBeenCalledTimes(1);
  });

  it("offers shell handles from vault metadata without decrypting credentials", async () => {
    const { db, broker } = await setup();
    await saveApi(db);
    const load = vi.spyOn(secretStore, "load");
    const handles = await broker.issueAvailable({ scope, subject: "run-1" });
    expect(handles).toEqual([
      expect.objectContaining({
        name: "api",
        origin: "https://api.example.test",
        token: expect.stringMatching(/^sb_/),
      }),
    ]);
    expect(JSON.stringify(handles)).not.toContain("fake-broker-secret");
    expect(load).not.toHaveBeenCalled();
    load.mockRestore();
  });

  it("redeems across broker instances and atomically refuses concurrent replay", async () => {
    const first = await setup();
    const second = new SecretBroker({
      prisma: first.db.prisma,
      secretStore,
      recordUse: async () => {},
    });
    const transport = remote();
    const body = {
      handle: first.handle.token,
      request: { name: "api", url: "https://api.example.test/" },
    };
    const results = await Promise.all([
      second.redeem(first.handle.token, body, transport),
      second.redeem(first.handle.token, body, transport),
    ]);
    expect(
      results.filter(
        (result) => typeof result === "object" && result !== null && "status" in result,
      ),
    ).toHaveLength(1);
    expect(results).toContainEqual({
      error: "Secret handle is invalid, expired, or already used.",
    });
    expect(transport.fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses another origin, userinfo, or credential name without decrypting or sending", async () => {
    const { db, broker } = await setup();
    await saveApi(db);
    const load = vi.spyOn(secretStore, "load");
    for (const request of [
      { name: "api", url: "https://other.example.test/" },
      { name: "api", url: "https://api.example.test.evil.test/" },
      { name: "api", url: "https://person@api.example.test/" },
      { name: "other", url: "https://api.example.test/" },
    ]) {
      const fresh = await broker.issue({
        scope,
        name: "api",
        origin: "https://api.example.test",
        subject: "run-1",
      });
      const transport = remote();
      await expect(
        broker.redeem(fresh!.token, { handle: fresh!.token, request }, transport),
      ).resolves.toEqual({
        error: "This credential cannot be sent to that destination.",
      });
      expect(transport.fetch).not.toHaveBeenCalled();
    }
    expect(load).not.toHaveBeenCalled();
    load.mockRestore();
  });

  it("rejects tampering, wrong scopes, expired handles, and non-HTTP credentials", async () => {
    vi.useFakeTimers();
    const { db, broker, handle } = await setup();
    await saveApi(db);
    const transport = remote();
    await expect(
      broker.redeem(
        "sb_tampered",
        { handle: "sb_tampered", request: { name: "api", url: "https://api.example.test/" } },
        transport,
      ),
    ).resolves.toEqual({ error: "Secret handle is invalid, expired, or already used." });
    vi.advanceTimersByTime(60_001);
    await expect(
      broker.redeem(
        handle.token,
        { handle: handle.token, request: { name: "api", url: "https://api.example.test/" } },
        transport,
      ),
    ).resolves.toEqual({ error: "Secret handle is invalid, expired, or already used." });
    await expect(
      broker.issue({
        scope: { ...scope, userId: "user-2" },
        name: "api",
        origin: "https://api.example.test",
        subject: "run-1",
      }),
    ).resolves.toBeNull();
    await storeBotSecret({
      prisma: db.prisma,
      secretStore,
      scope,
      destination: { name: "cli", origin: "", auth: { type: "command" } },
      plaintext: "fake-command-secret",
    });
    await expect(
      broker.issue({ scope, name: "cli", origin: "", subject: "run-1" }),
    ).resolves.toBeNull();
    expect(transport.fetch).not.toHaveBeenCalled();
  });

  it("keeps plaintext out of redacted responses and never puts it in broker errors", async () => {
    const { db, broker, handle } = await setup();
    await saveApi(db, "fake-broker-echo-secret");
    const redactions: string[] = [];
    const original = remote("fake-broker-echo-secret");
    const result = await broker.redeem(
      handle.token,
      { handle: handle.token, request: { name: "api", url: "https://api.example.test/" } },
      original,
      { registerRedactions: (values) => redactions.push(...values) },
    );
    expect(result).toMatchObject({ body: { echoed: "[redacted]" } });
    expect(redactions).toContain("fake-broker-echo-secret");
    expect(JSON.stringify(result)).not.toContain("fake-broker-echo-secret");
  });

  it("rechecks vault policy on redemption and reuses the destination-bound request boundary", async () => {
    const { db, broker, handle } = await setup();
    await saveApi(db);
    await db.prisma.vaultCredential.updateMany({ where: { name: "api" }, data: { policy: "off" } });
    const transport = remote();
    const result = await broker.redeem(
      handle.token,
      { handle: handle.token, request: { name: "api", url: "https://api.example.test/" } },
      transport,
    );
    expect(result).toEqual({
      error: "Credential is unavailable. Use request_secret to save it first.",
    });
    expect(transport.fetch).not.toHaveBeenCalled();
  });
});

describe("SecretBrokerServer", () => {
  it("authenticates a loopback HTTP client and returns no plaintext or request details", async () => {
    const { db, broker, handle } = await setup();
    await saveApi(db);
    const transport = remote();
    const server = await SecretBrokerServer.listen({
      broker,
      transport,
      authorization: "test-transport-token-at-least-32-characters",
    });
    servers.push(server);
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const send = (token: string, body: unknown) =>
      fetch(`${server.url}/secret-requests`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await send("wrong", {})).status).toBe(401);
    expect((await send("test-transport-token-at-least-32-characters", {})).status).toBe(400);
    const response = await send("test-transport-token-at-least-32-characters", {
      handle: handle.token,
      request: { name: "api", url: "https://api.example.test/" },
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("fake-broker-secret");
    expect(JSON.parse(text)).toMatchObject({ status: 200 });
  });
});

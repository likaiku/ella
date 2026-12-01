import { randomUUID } from "node:crypto";
import type { SandboxPolicy } from "@ella/adapter-kit";
import { EncryptedSecretStore, SecretBroker, storeBotSecret } from "@ella/adapters";
import {
  asSystem,
  createDb,
  currentDbContext,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  setSpaceSettingOverride,
} from "@ella/db";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mountSecretBrokerRoute, SECRET_BROKER_REQUESTS_PATH } from "./secret-broker-route.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;
const brokerToken = "ab".repeat(32);
const plaintext = "fake-space-broker-secret";
const invalidHandle = { error: "Secret handle is invalid, expired, or already used." };
const policy: SandboxPolicy = {
  policyVersion: 1,
  profile: "strict",
  providerKind: "test-computer",
  providerCapabilityVersion: 2,
  isolation: "run",
  files: { roots: [{ path: "workspace", access: "write" }], denyOutsideRoots: true },
  network: { default: "deny", allowedTargets: [{ host: "api.example.test", port: 443 }] },
  resources: { cpuCount: 1, memoryMb: 512, diskMb: 1024, pids: 32 },
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock"],
  credentials: { mode: "broker" },
  capturedAt: "2026-09-01T00:00:00.000Z",
};

describePostgres("secret broker route (PostgreSQL)", () => {
  const subject = `secret-broker-route-${randomUUID()}`;
  const address = `${subject}@ella.test`;
  const secretStore = new EncryptedSecretStore("test-only-broker-route-encryption-key");
  let db: ReturnType<typeof createDb> | undefined;
  let broker: SecretBroker;
  let app: Hono;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  let runId: string;
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  const remote = {
    fetch,
    resolveHostname: async () => [{ address: "203.0.113.10", family: 4 as const }],
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    const provisioned = await runAsSystem("secret broker route fixture", () =>
      provisionMessagingIdentity(db!.prisma, { provider: "email", address }),
    );
    identity = { ...provisioned, userId: provisioned.userId! };
    await runAsTenant(identity, () =>
      setSpaceSettingOverride(db!.prisma, identity, "credentials", true),
    );
    const scope = {
      userId: identity.userId,
      spaceId: identity.spaceId,
      botId: identity.botId,
      threadId: identity.threadId,
    };
    const system = asSystem(db.prisma);
    const task = await system.task.create({
      data: { ...scope, prompt: "fixture", status: "running" },
    });
    const run = await system.run.create({
      data: {
        ...scope,
        taskId: task.id,
        status: "running",
        trigger: "user",
        sandboxPolicySnapshot: policy,
      },
    });
    runId = run.id;
    await runAsTenant(identity, () =>
      storeBotSecret({
        prisma: db!.prisma,
        secretStore,
        scope: identity,
        destination: { name: "api", origin: "https://api.example.test", auth: { type: "bearer" } },
        plaintext,
      }),
    );
    broker = new SecretBroker({
      prisma: db.prisma,
      secretStore,
      recordUse: vi.fn(async () => undefined),
    });
    app = new Hono();
    mountSecretBrokerRoute(app, { broker, token: brokerToken, remote });
  });

  afterAll(async () => {
    if (!db) return;
    const system = asSystem(db.prisma);
    try {
      await system.secretBrokerHandle.deleteMany({ where: { subject: runId } });
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("redeems a Space credential once through the route without an ambient tenant", async () => {
    const handle = await runAsTenant(identity, () =>
      broker.issue({
        scope: identity,
        name: "api",
        origin: "https://api.example.test",
        subject: runId,
      }),
    );
    if (!handle) throw new Error("expected a broker handle");
    const request = () =>
      app.request(SECRET_BROKER_REQUESTS_PATH, {
        method: "POST",
        headers: {
          authorization: `Bearer ${brokerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          handle: handle.token,
          request: { name: "api", url: "https://api.example.test/items" },
        }),
      });

    expect(currentDbContext()).toBeUndefined();
    const first = await request();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      status: 200,
      body: { ok: true },
      truncated: false,
    });
    expect(currentDbContext()).toBeUndefined();

    const replay = await request();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(invalidHandle);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
      `Bearer ${plaintext}`,
    );
  });
});

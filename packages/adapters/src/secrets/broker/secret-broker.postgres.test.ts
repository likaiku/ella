import { createHash, randomUUID } from "node:crypto";
import type { SandboxPolicy } from "@ella/adapter-kit";
import { deferred } from "@ella/core/test-async";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@ella/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { storeBotSecret } from "../bot-secrets.js";
import { EncryptedSecretStore } from "../secrets.js";
import { SecretBroker } from "./secret-broker.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const invalidHandle = { error: "Secret handle is invalid, expired, or already used." };
const plaintext = "fake-broker-postgres-secret";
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

function remote() {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  return { fetch, resolveHostname: async () => [{ address: "203.0.113.10", family: 4 as const }] };
}

describePostgres("SecretBroker (PostgreSQL)", () => {
  const subject = `secret-broker-${randomUUID()}`;
  const address = `${subject}@ella.test`;
  const secretStore = new EncryptedSecretStore("test-only-broker-postgres-encryption-key");
  let first: ReturnType<typeof createDb>;
  let second: ReturnType<typeof createDb>;
  let broker: SecretBroker;
  let otherBroker: SecretBroker;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  let runId: string;

  beforeAll(async () => {
    first = createDb(url!);
    second = createDb(url!);
    const provisioned = await runAsSystem("secret broker fixture", () =>
      provisionMessagingIdentity(first.prisma, { provider: "email", address }),
    );
    identity = { ...provisioned, userId: provisioned.userId! };
    const scope = { userId: identity.userId, spaceId: identity.spaceId, botId: identity.botId };
    const system = asSystem(first.prisma);
    const task = await system.task.create({
      data: { ...scope, threadId: identity.threadId, prompt: "fixture", status: "running" },
    });
    const run = await system.run.create({
      data: {
        ...scope,
        threadId: identity.threadId,
        taskId: task.id,
        status: "running",
        trigger: "user",
        sandboxPolicySnapshot: policy,
      },
    });
    runId = run.id;
    await runAsTenant(identity, () =>
      storeBotSecret({
        prisma: first.prisma,
        secretStore,
        scope,
        destination: { name: "api", origin: "https://api.example.test", auth: { type: "bearer" } },
        plaintext,
      }),
    );
    broker = new SecretBroker({
      prisma: first.prisma,
      secretStore,
      recordUse: vi.fn(async () => undefined),
    });
    otherBroker = new SecretBroker({
      prisma: second.prisma,
      secretStore,
      recordUse: vi.fn(async () => undefined),
    });
  });

  afterAll(async () => {
    if (!first) return;
    const system = asSystem(first.prisma);
    try {
      await system.secretBrokerHandle.deleteMany({ where: { subject: runId } });
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
    } finally {
      await Promise.all(
        [first, second].map(async (db) => {
          if (!db) return;
          await db.prisma.$disconnect();
          await db.pool.end();
        }),
      );
    }
  });

  const issue = async (): Promise<string> => {
    const handle = await runAsTenant(identity, () =>
      broker.issue({
        scope: { userId: identity.userId, spaceId: identity.spaceId, botId: identity.botId },
        name: "api",
        origin: "https://api.example.test",
        subject: runId,
      }),
    );
    if (!handle) throw new Error("expected a broker handle");
    return handle.token;
  };
  const body = (token: string) => ({
    handle: token,
    request: { name: "api", url: "https://api.example.test/items" },
  });

  it("lets independent brokers redeem an issued handle at most once under concurrency", async () => {
    const token = await issue();
    const transport = remote();
    const start = deferred();
    const attempts = Array.from({ length: 12 }, (_, index) =>
      start.promise.then(() =>
        runAsTenant(identity, () =>
          (index % 2 === 0 ? broker : otherBroker).redeem(token, body(token), transport),
        ),
      ),
    );
    start.resolve();
    const results = await Promise.all(attempts);

    expect(
      results.filter(
        (result) => typeof result === "object" && result !== null && "status" in result,
      ),
    ).toHaveLength(1);
    expect(
      results.filter((result) => JSON.stringify(result) === JSON.stringify(invalidHandle)),
    ).toHaveLength(11);
    expect(transport.fetch).toHaveBeenCalledTimes(1);
    const row = await runAsSystem("inspect consumed broker handle", () =>
      asSystem(first.prisma).secretBrokerHandle.findUniqueOrThrow({
        where: { tokenHash: createHash("sha256").update(token).digest("hex") },
      }),
    );
    expect(row.consumedAt).toBeInstanceOf(Date);
  });

  it("refuses an expired handle without consuming it or making a request", async () => {
    const token = await issue();
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await runAsSystem("expire broker handle", () =>
      asSystem(first.prisma).secretBrokerHandle.update({
        where: { tokenHash },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      }),
    );
    const transport = remote();

    await expect(
      runAsTenant(identity, () => otherBroker.redeem(token, body(token), transport)),
    ).resolves.toEqual(invalidHandle);
    expect(transport.fetch).not.toHaveBeenCalled();
    const row = await runAsSystem("inspect expired broker handle", () =>
      asSystem(second.prisma).secretBrokerHandle.findUniqueOrThrow({ where: { tokenHash } }),
    );
    expect(row.consumedAt).toBeNull();
  });

  it("persists only the SHA-256 digest of the opaque handle token", async () => {
    const token = await issue();
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const { rows } = await runAsSystem("inspect stored broker handle", () =>
      first.pool.query<Record<string, unknown>>(
        'SELECT * FROM "secret_broker_handles" WHERE "tokenHash" = $1',
        [tokenHash],
      ),
    );
    const [row] = rows;

    expect(row).toEqual({
      tokenHash,
      userId: identity.userId,
      spaceId: identity.spaceId,
      botId: identity.botId,
      name: "api",
      origin: "https://api.example.test",
      subject: runId,
      expiresAt: expect.any(Date),
      consumedAt: null,
      createdAt: expect.any(Date),
    });
    expect(tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenHash).not.toBe(token);
    expect(JSON.stringify(row)).not.toContain(token);
  });
});

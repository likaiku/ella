import type { Actor } from "@ella/contracts";
import { deferred, flush } from "@ella/core/test-async";
import type { PrismaClient } from "@ella/db";
import { IsolationError } from "@ella/db";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router-test-support.js";

const checkedAt = new Date("2026-12-05T10:00:00.000Z");
const lastSuccessAt = new Date("2026-12-04T10:00:00.000Z");

function connectionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "conn-1",
    spaceId: "space-1",
    userId: "user-1",
    connectorId: "apps",
    provider: "mail",
    displayName: "Mail",
    status: "connected",
    secretId: "secret-must-not-leak",
    providerRef: "account-1" as string | null,
    allowedTools: [],
    metadata: {},
    healthStatus: "unknown",
    healthMessage: null,
    healthCheckedAt: null,
    healthLastSuccessAt: null,
    healthRevision: 0,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
    ...overrides,
  };
}

function harness(
  options: {
    row?: ReturnType<typeof connectionRow> | null;
    verify?: unknown;
    actor?: Partial<Actor> | null;
    supportsProbe?: boolean;
    signal?: AbortSignal;
  } = {},
) {
  let row: Record<string, unknown> | null =
    options.row === undefined ? connectionRow() : (options.row ?? null);
  const verifyConnection = vi.fn(
    (options.verify as (() => Promise<unknown>) | undefined) ??
      (async () => ({ status: "healthy", checkedAt })),
  );
  const matches = (where: Record<string, unknown>) =>
    Boolean(row) &&
    Object.entries(where).every(([key, value]) => {
      if (value && typeof value === "object" && "in" in value) {
        return (value as { in: unknown[] }).in.includes((row as Record<string, unknown>)[key]);
      }
      return (row as Record<string, unknown>)[key] === value;
    });
  const findFirst = vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
    matches(where) ? { ...row } : null,
  );
  const updateMany = vi.fn(
    async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (!matches(where)) return { count: 0 };
      row = { ...row, ...data };
      return { count: 1 };
    },
  );
  const findMany = vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
    row && matches(where) ? [{ ...row }] : [],
  );
  const prisma = {
    connection: { findFirst, findMany, updateMany },
  } as unknown as PrismaClient;
  const managed = vi.fn(() => (options.supportsProbe === false ? {} : { verifyConnection }));
  const deps = {
    prisma,
    connectors: { managed },
    env: {
      defaultProvider: "fake",
      defaultModel: "fake-model",
      webOrigin: "http://127.0.0.1:5173",
      screenProxySecret: "fake-test-secret",
      sandboxProvider: "fake",
    },
  } as unknown as RouterDeps;
  const actor: Partial<Actor> = {
    spaceId: "space-1",
    userId: "user-1",
    email: "user@example.test",
    isDeploymentOwner: false,
    ...(options.actor === null ? {} : options.actor),
  };
  const client = createRouterClient(createRouter(deps), {
    context: options.actor === null ? ({} as never) : ({ actor, signal: options.signal } as never),
  });
  return { client, verifyConnection, findFirst, findMany, updateMany, managed };
}

describe("connections.health", () => {
  it("lists only the caller's saved probe results without credential references", async () => {
    const { client, findMany } = harness({
      row: connectionRow({
        healthStatus: "rate_limited",
        healthMessage: "RATE_LIMITED",
        healthCheckedAt: checkedAt,
        healthLastSuccessAt: lastSuccessAt,
      }),
    });

    await expect(client.connections.health.list()).resolves.toEqual([
      {
        connectionId: "conn-1",
        status: "rate_limited",
        reason: "RATE_LIMITED",
        checkedAt: checkedAt.toISOString(),
        lastSuccessAt: lastSuccessAt.toISOString(),
      },
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { spaceId: "space-1", userId: "user-1" },
      select: {
        id: true,
        status: true,
        healthStatus: true,
        healthMessage: true,
        healthCheckedAt: true,
        healthLastSuccessAt: true,
        healthRevision: true,
      },
    });
  });

  it.each([
    { status: "pending", health: "unknown", reason: "NOT_CONNECTED" },
    { status: "error", health: "degraded", reason: "CONNECTION_ERROR" },
  ])(
    "does not present the previous healthy result while the lifecycle is $status",
    async ({ status, health, reason }) => {
      const { client } = harness({
        row: connectionRow({
          status,
          healthStatus: "healthy",
          healthMessage: null,
          healthCheckedAt: checkedAt,
          healthLastSuccessAt: lastSuccessAt,
        }),
      });

      await expect(client.connections.health.list()).resolves.toMatchObject([
        { status: health, reason },
      ]);
    },
  );

  it("persists a successful probe and remembers its successful check time", async () => {
    const { client, verifyConnection, updateMany } = harness({
      row: connectionRow({ healthLastSuccessAt: lastSuccessAt }),
    });

    const result = await client.connections.health.check({ connectionId: "conn-1" });
    expect(result).toEqual({
      connectionId: "conn-1",
      status: "healthy",
      reason: null,
      checkedAt: expect.any(String),
      lastSuccessAt: result.checkedAt,
    });
    expect(Date.parse(result.checkedAt ?? "")).not.toBeNaN();
    expect(verifyConnection).toHaveBeenCalledWith(
      "account-1",
      expect.objectContaining({ spaceId: "space-1", userId: "user-1" }),
      "mail",
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          healthStatus: "healthy",
          healthMessage: null,
          healthCheckedAt: expect.any(Date),
          healthLastSuccessAt: expect.any(Date),
        },
      }),
    );
  });

  it("returns a stable failure code, keeps the last success, and never exposes the upstream error", async () => {
    const { client, updateMany } = harness({
      row: connectionRow({ healthLastSuccessAt: lastSuccessAt }),
      verify: async () => {
        throw new Error("Bearer super-secret-token and upstream response body");
      },
    });

    const result = await client.connections.health.check({ connectionId: "conn-1" });
    expect(result).toMatchObject({ status: "degraded", reason: "UNKNOWN" });
    expect(JSON.stringify(result)).not.toContain("super-secret-token");
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          healthStatus: "degraded",
          healthMessage: "UNKNOWN",
          healthCheckedAt: expect.any(Date),
        },
      }),
    );
  });

  it("normalizes an arbitrary uppercase diagnostic instead of storing it as a reason", async () => {
    const { client, updateMany } = harness({
      verify: async () => {
        throw Object.assign(new Error("upstream body"), {
          failure: { code: "TOKEN_SUPER_SECRET_VALUE" },
        });
      },
    });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).resolves.toMatchObject({ status: "degraded", reason: "UNKNOWN" });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ healthMessage: "UNKNOWN" }),
      }),
    );
  });

  it("does not probe or reveal another user's connection", async () => {
    const { client, verifyConnection, updateMany } = harness({ row: null });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(verifyConnection).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("does not probe a revoked connection", async () => {
    const { client, verifyConnection, updateMany } = harness({
      row: connectionRow({ status: "revoked" }),
    });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).resolves.toMatchObject({ status: "revoked", reason: "revoked" });
    expect(verifyConnection).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("keeps a legacy app-scoped row unproven instead of probing the wrong account", async () => {
    const { client, verifyConnection, updateMany } = harness({
      row: connectionRow({ providerRef: null }),
    });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).resolves.toMatchObject({ status: "unknown", reason: "ACCOUNT_REFERENCE_MISSING" });
    expect(verifyConnection).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("does not overwrite the last saved result when the provider cannot probe", async () => {
    const { client, verifyConnection, updateMany } = harness({
      supportsProbe: false,
      row: connectionRow({
        healthStatus: "rate_limited",
        healthMessage: "RATE_LIMITED",
        healthCheckedAt: checkedAt,
        healthLastSuccessAt: lastSuccessAt,
      }),
    });

    await expect(client.connections.health.check({ connectionId: "conn-1" })).resolves.toEqual({
      connectionId: "conn-1",
      status: "unknown",
      reason: "UNSUPPORTED",
      checkedAt: checkedAt.toISOString(),
      lastSuccessAt: lastSuccessAt.toISOString(),
    });
    expect(verifyConnection).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("does not save a probe result after reauthorization changes the account ref", async () => {
    const current = connectionRow({
      healthStatus: "healthy",
      healthCheckedAt: checkedAt,
      healthLastSuccessAt: lastSuccessAt,
    });
    const { client, updateMany } = harness({
      row: current,
      verify: async () => {
        current.providerRef = "account-2";
        return { status: "healthy", checkedAt };
      },
    });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).resolves.toMatchObject({ status: "unknown", reason: "CONNECTION_CHANGED" });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerRef: "account-1" }),
      }),
    );
    expect(current.healthStatus).toBe("healthy");
  });

  it("does not return the previous healthy result after the connection becomes pending", async () => {
    const current = connectionRow({
      healthStatus: "healthy",
      healthCheckedAt: checkedAt,
      healthLastSuccessAt: lastSuccessAt,
    });
    const { client } = harness({
      row: current,
      verify: async () => {
        current.status = "pending";
        current.providerRef = null;
        return { status: "healthy", checkedAt };
      },
    });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).resolves.toMatchObject({ status: "unknown", reason: "NOT_CONNECTED" });
  });

  it("does not save over a same-account reauthorization during the probe", async () => {
    const current = connectionRow({
      healthStatus: "healthy",
      healthCheckedAt: checkedAt,
    });
    const { client, updateMany } = harness({
      row: current,
      verify: async () => {
        current.healthRevision = 1;
        current.healthStatus = "unknown";
        return { status: "healthy", checkedAt };
      },
    });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).resolves.toMatchObject({ status: "unknown", reason: "CONNECTION_CHANGED" });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ healthRevision: 0 }),
      }),
    );
    expect(current.healthStatus).toBe("unknown");
  });

  it("does not save a probe when the caller cancels while upstream is still running", async () => {
    const controller = new AbortController();
    const pending = deferred<{ status: "healthy"; checkedAt: Date }>();
    const { client, updateMany } = harness({
      signal: controller.signal,
      verify: () => pending.promise,
    });

    const request = client.connections.health.check({ connectionId: "conn-1" });
    await flush();
    controller.abort();
    await expect(request).resolves.toMatchObject({ status: "unknown" });
    expect(updateMany).not.toHaveBeenCalled();
    pending.resolve({ status: "healthy", checkedAt });
    await flush();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated health read", async () => {
    const { client, findMany } = harness({ actor: null });

    await expect(client.connections.health.list()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it("does not save a probe result after the connection is revoked mid-check", async () => {
    const current = connectionRow();
    const { client } = harness({
      row: current,
      verify: async () => {
        current.status = "revoked";
        return { status: "healthy", checkedAt };
      },
    });

    await expect(
      client.connections.health.check({ connectionId: "conn-1" }),
    ).resolves.toMatchObject({ status: "revoked", reason: "revoked" });
  });
});

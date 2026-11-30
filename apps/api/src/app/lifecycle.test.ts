import { describe, expect, it, vi } from "vitest";
import type { LifecycleDependencies } from "./lifecycle.js";
import { createLifecycle, releaseStarted } from "./lifecycle.js";

function dependencies(order: string[], overrides: Partial<LifecycleDependencies> = {}) {
  const record = (name: string) => async () => {
    order.push(name);
  };
  const deps: LifecycleDependencies = {
    runDrain: { end: () => order.push("runDrain.end") },
    shutdown: Object.assign(new AbortController(), {
      abort: () => {
        order.push("shutdown.abort");
      },
    }),
    runs: { stop: record("runs.stop") },
    messagingRuntime: {
      stopReceiving: record("messaging.stopReceiving"),
      stop: record("messaging.stop"),
    },
    inFlight: {
      settled: async () => {
        order.push("inFlight.settled");
      },
    },
    auth: { disposeOidcDiscovery: () => order.push("auth.disposeOidcDiscovery") },
    userDeviceHub: { close: record("userDeviceHub.close") },
    oauthLogins: { abortAll: record("oauthLogins.abortAll") },
    stopReferralEmails: record("stopReferralEmails"),
    stopHomeRetention: record("stopHomeRetention"),
    stopOrganizationDeletions: record("stopOrganizationDeletions"),
    reconciler: { stop: record("reconciler.stop") },
    oauthTokenUpgrade: Promise.resolve(),
    mcpArgsMove: Promise.resolve(),
    botEmail: { drain: record("botEmail.drain") },
    email: { drain: record("email.drain") },
    jobs: { close: record("jobs.close") },
    egressProxy: { close: record("egressProxy.close") },
    secrets: { close: record("secrets.close") },
    realtime: { close: record("realtime.close") },
    mcp: { close: record("mcp.close") },
    installed: { close: record("installed.close") },
    prisma: { $disconnect: record("prisma.$disconnect") },
    pool: { end: record("pool.end") },
    analytics: { flush: record("analytics.flush") },
    logger: { flush: async () => void order.push("logger.flush") },
    ...overrides,
  };
  return deps;
}

describe("createLifecycle", () => {
  it("releases what startup created, ending the database client before its pools", async () => {
    const order: string[] = [];
    await createLifecycle(dependencies(order))();
    expect(order).toEqual([
      "runDrain.end",
      "shutdown.abort",
      "runs.stop",
      "messaging.stopReceiving",
      "inFlight.settled",
      "auth.disposeOidcDiscovery",
      "userDeviceHub.close",
      "oauthLogins.abortAll",
      "stopReferralEmails",
      "stopHomeRetention",
      "stopOrganizationDeletions",
      "reconciler.stop",
      "messaging.stop",
      "botEmail.drain",
      "email.drain",
      "jobs.close",
      "egressProxy.close",
      "secrets.close",
      "realtime.close",
      "mcp.close",
      "installed.close",
      "prisma.$disconnect",
      "pool.end",
      "analytics.flush",
      "logger.flush",
    ]);
  });

  it("shares one teardown between repeated stops", async () => {
    const order: string[] = [];
    const stop = createLifecycle(dependencies(order));
    const first = stop();
    expect(stop()).toBe(first);
    await first;
    expect(order.filter((name) => name === "jobs.close")).toHaveLength(1);
    expect(order.filter((name) => name === "egressProxy.close")).toHaveLength(1);
    expect(order.indexOf("jobs.close")).toBeLessThan(order.indexOf("egressProxy.close"));
    expect(order.indexOf("egressProxy.close")).toBeLessThan(order.indexOf("secrets.close"));
  });

  it("waits for connections to close and for handlers still in flight", async () => {
    const order: string[] = [];
    let releaseConnections: () => void = () => {};
    const connectionsClosed = new Promise<void>((resolve) => {
      releaseConnections = () => {
        order.push("connectionsClosed");
        resolve();
      };
    });
    const stopping = createLifecycle(dependencies(order))({ connectionsClosed });
    await Promise.resolve();
    expect(order).not.toContain("messaging.stop");
    releaseConnections();
    await stopping;
    expect(order.indexOf("connectionsClosed")).toBeLessThan(order.indexOf("messaging.stop"));
    expect(order.indexOf("inFlight.settled")).toBeLessThan(order.indexOf("jobs.close"));
  });

  it("lets runs finish when asked, and hands them back on the next stop without it", async () => {
    const order: string[] = [];
    const stop = createLifecycle(dependencies(order));
    await stop({ letRunsFinish: true });
    expect(order).not.toContain("runDrain.end");
    await stop();
    expect(order).toContain("runDrain.end");
  });

  it("skips optional resources that were never created", async () => {
    const order: string[] = [];
    await createLifecycle(
      dependencies(order, {
        runs: undefined,
        messagingRuntime: undefined,
        userDeviceHub: undefined,
        stopReferralEmails: undefined,
        stopHomeRetention: undefined,
        reconciler: undefined,
        botEmail: undefined,
        email: undefined,
        pool: undefined,
        analytics: undefined,
      }),
    )();
    expect(order).toEqual([
      "runDrain.end",
      "shutdown.abort",
      "inFlight.settled",
      "auth.disposeOidcDiscovery",
      "oauthLogins.abortAll",
      "stopOrganizationDeletions",
      "jobs.close",
      "egressProxy.close",
      "secrets.close",
      "realtime.close",
      "mcp.close",
      "installed.close",
      "prisma.$disconnect",
      "logger.flush",
    ]);
  });
});

describe("releaseStarted", () => {
  it("releases what startup created in reverse order", async () => {
    const order: string[] = [];
    await releaseStarted(
      [
        { name: "database", close: async () => void order.push("database") },
        { name: "realtime", close: async () => void order.push("realtime") },
        { name: "jobs", close: async () => void order.push("jobs") },
      ],
      { warn: () => undefined },
    );
    expect(order).toEqual(["jobs", "realtime", "database"]);
  });

  it("releases the rest when one resource throws", async () => {
    const order: string[] = [];
    const warn = vi.fn();
    await releaseStarted(
      [
        { name: "database", close: async () => void order.push("database") },
        {
          name: "jobs",
          close: async () => {
            throw new Error("already closed");
          },
        },
        { name: "realtime", close: async () => void order.push("realtime") },
      ],
      { warn },
    );
    expect(order).toEqual(["realtime", "database"]);
    expect(warn).toHaveBeenCalledWith("release jobs after a failed startup", {
      error: expect.any(Error),
    });
  });
});

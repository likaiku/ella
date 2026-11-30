import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import type { SandboxPolicy } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSafeHttpRequest } from "../../web/web-ssrf.js";
import {
  createRunSandboxEgressProxy,
  createSandboxEgressProxy,
  sandboxEgressToken,
} from "./egress-proxy.js";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";

vi.mock("../../web/web-ssrf.js", () => ({ fetchSafeHttpRequest: vi.fn() }));

const secret = "test-only-egress-secret";
const runId = "run-1";
const token = sandboxEgressToken(secret, runId);
const resolved = resolveRunSandboxPolicy({
  providerKind: "docker",
  profile: "strict",
  capturedAt: new Date(0),
});
const policy: SandboxPolicy = {
  ...resolved,
  network: { default: "deny", allowedTargets: [{ host: "allowed.example" }] },
};

async function start(selectedPolicy = policy) {
  const proxy = await createSandboxEgressProxy({
    port: 0,
    secret,
    policy: (id) => (id === runId ? selectedPolicy : undefined),
  });
  return { proxy, base: proxy.url, close: () => proxy.close() };
}

async function request(base: string, path: string, init?: RequestInit) {
  const target = new URL(base);
  if (init?.method === "CONNECT") {
    return new Promise<{ status: number; text: () => Promise<string>; headers: Headers }>(
      (resolve, reject) => {
        const socket = connect(Number(target.port), target.hostname, () => {
          socket.write(`CONNECT ${path} HTTP/1.1\r\nHost: ${target.host}\r\n\r\n`);
        });
        socket.once("error", reject);
        socket.once("data", (chunk) => {
          const status = Number(/^HTTP\/1\.1 (\d+)/.exec(String(chunk))?.[1]);
          socket.destroy();
          resolve({ status, text: async () => "", headers: new Headers() });
        });
      },
    );
  }
  const body = init?.body ? String(init.body) : undefined;
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, name) => {
    headers[name] = value;
  });
  if (body) headers["content-length"] = String(Buffer.byteLength(body));
  return new Promise<{ status: number; text: () => Promise<string>; headers: Headers }>(
    (resolve, reject) => {
      const outgoing = httpRequest(
        target,
        {
          path,
          method: init?.method ?? "GET",
          headers,
          agent: false,
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          incoming.once("error", reject);
          incoming.once("end", () =>
            resolve({
              status: incoming.statusCode ?? 0,
              headers: new Headers(
                Object.entries(incoming.headers).flatMap(([name, value]) =>
                  value === undefined ? [] : [[name, String(value)]],
                ),
              ),
              text: async () => Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      outgoing.once("error", reject);
      outgoing.end(body);
    },
  );
}

describe("sandbox egress proxy", () => {
  let handle: Awaited<ReturnType<typeof start>>;
  beforeEach(async () => {
    vi.mocked(fetchSafeHttpRequest).mockReset();
    vi.mocked(fetchSafeHttpRequest).mockResolvedValue({
      url: "http://allowed.example/",
      status: 200,
      headers: new Headers({ "content-type": "text/plain" }),
      body: new TextEncoder().encode("safe"),
      truncated: false,
    });
    handle = await start();
  });
  afterEach(async () => handle.close());

  it("authenticates the Run and strips proxy credentials before forwarding", async () => {
    const response = await request(
      handle.base,
      `http://allowed.example/path?run=${runId}&token=${token}&item=1`,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("safe");
    expect(fetchSafeHttpRequest).toHaveBeenCalledWith(
      "http://allowed.example/path?item=1",
      expect.objectContaining({ method: "GET" }),
      {
        maxBytes: 5 * 1024 * 1024,
        timeoutMs: 15_000,
        allowedPorts: [80],
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("accepts the bearer capability without forwarding proxy authorization", async () => {
    const response = await request(handle.base, `http://allowed.example/?run=${runId}`, {
      headers: { "proxy-authorization": `Bearer ${token}`, accept: "text/plain" },
    });
    expect(response.status).toBe(200);
    expect(vi.mocked(fetchSafeHttpRequest).mock.calls[0]?.[1].headers).not.toHaveProperty(
      "proxy-authorization",
    );
  });

  it("refuses another Run's token and targets outside the frozen allowlist", async () => {
    expect(
      (await request(handle.base, `http://allowed.example/?run=other&token=${token}`)).status,
    ).toBe(407);
    expect(
      (await request(handle.base, `http://denied.example/?run=${runId}&token=${token}`)).status,
    ).toBe(403);
    expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
  });

  it("refuses a strict policy that does not use the credential broker", async () => {
    const unsafePolicy: SandboxPolicy = {
      ...policy,
      credentials: { mode: "legacy_env" },
    };
    await handle.close();
    handle = await start(unsafePolicy);

    const response = await request(
      handle.base,
      `http://allowed.example/?run=${runId}&token=${token}`,
    );
    expect(response.status).toBe(403);
    expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
  });

  it("rejects an upstream response truncated at the egress size limit", async () => {
    vi.mocked(fetchSafeHttpRequest).mockResolvedValue({
      url: "http://allowed.example/",
      status: 200,
      headers: new Headers({ "content-type": "text/plain" }),
      body: new TextEncoder().encode("partial"),
      truncated: true,
    });

    const response = await request(
      handle.base,
      `http://allowed.example/?run=${runId}&token=${token}`,
    );
    expect(response.status).toBe(413);
    expect(await response.text()).toBe("");
  });

  it("refuses unauthenticated requests, unauthenticated CONNECT and unsupported methods", async () => {
    expect((await request(handle.base, "http://allowed.example/")).status).toBe(407);
    expect(
      (
        await request(handle.base, "allowed.example:443", {
          method: "CONNECT",
        })
      ).status,
    ).toBe(407);
    expect(
      (
        await request(handle.base, `http://allowed.example/?run=${runId}&token=${token}`, {
          method: "PUT",
        })
      ).status,
    ).toBe(405);
    expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
  });

  it("returns redirects without asking the safe fetcher to follow them", async () => {
    vi.mocked(fetchSafeHttpRequest).mockResolvedValue({
      url: "http://allowed.example/",
      status: 302,
      headers: new Headers({ location: "http://denied.example/", "content-type": "text/plain" }),
      body: new Uint8Array(),
      truncated: false,
    });
    const response = await request(
      handle.base,
      `http://allowed.example/?run=${runId}&token=${token}`,
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBeNull();
    expect(fetchSafeHttpRequest).toHaveBeenCalledTimes(1);
  });

  it("bounds the request body", async () => {
    const response = await request(
      handle.base,
      `http://allowed.example/?run=${runId}&token=${token}`,
      {
        method: "POST",
        body: "x".repeat(1024 * 1024 + 1),
      },
    );
    expect(response.status).toBe(400);
    expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
  });

  it("composes one supervisor-addressed listener and resolves its policy by authenticated Run id", async () => {
    const findUnique = vi.fn(
      async (): Promise<{
        status: string;
        threadId: string;
        sandboxPolicySnapshot: SandboxPolicy | null;
      } | null> => ({
        status: "running",
        threadId: "thread-1",
        sandboxPolicySnapshot: policy,
      }),
    );
    const proxy = await createRunSandboxEgressProxy({
      prisma: { run: { findUnique } } as unknown as PrismaClient,
      secret,
      url: "http://supervisor.test:0/",
    });
    const loopback = new URL(proxy.url);
    loopback.hostname = "127.0.0.1";
    try {
      expect(new URL(proxy.url).hostname).toBe("supervisor.test");
      expect(new URL(proxy.url).port).not.toBe("0");
      const response = await request(
        loopback.origin,
        `http://allowed.example/path?run=${runId}&token=${token}`,
      );
      expect(response.status).toBe(200);
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: runId },
        select: { status: true, threadId: true, sandboxPolicySnapshot: true },
      });
      expect(fetchSafeHttpRequest).toHaveBeenCalledWith(
        "http://allowed.example/path",
        expect.objectContaining({ method: "GET" }),
        {
          maxBytes: 5 * 1024 * 1024,
          timeoutMs: 15_000,
          allowedPorts: [80],
          signal: expect.any(AbortSignal),
        },
      );
      findUnique.mockResolvedValueOnce(null);
      const missingToken = sandboxEgressToken(secret, "missing-run");
      expect(
        (
          await request(
            loopback.origin,
            `http://allowed.example/?run=missing-run&token=${missingToken}`,
          )
        ).status,
      ).toBe(403);
      expect(fetchSafeHttpRequest).toHaveBeenCalledTimes(1);
    } finally {
      await proxy.close();
    }
    await expect(fetch(loopback.origin)).rejects.toThrow();
  });

  it("refuses to compose a strict proxy without a secret or with an unsafe advertised URL", async () => {
    const prisma = { run: { findUnique: vi.fn() } } as unknown as PrismaClient;
    await expect(
      createRunSandboxEgressProxy({ prisma, secret: "", url: "http://supervisor.test:0" }),
    ).rejects.toThrow("egress proxy secret");
    for (const url of [
      "https://supervisor.test:7092",
      "http://user:pass@supervisor.test:7092",
      "http://supervisor.test:7092/path",
      "http://supervisor.test:7092/?token=embedded",
    ]) {
      await expect(createRunSandboxEgressProxy({ prisma, secret, url })).rejects.toThrow(
        "SANDBOX_EGRESS_PROXY_URL",
      );
    }
  });
});

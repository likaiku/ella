import { connect } from "node:net";
import tls from "node:tls";
import type { SandboxPolicy } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { fetchSafeHttpRequest } from "../../web/web-ssrf.js";
import type { SandboxEgressProxy } from "./egress-proxy.js";
import {
  createRunSandboxEgressProxy,
  createSandboxEgressProxy,
  sandboxEgressToken,
} from "./egress-proxy.js";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";

vi.mock("../../web/web-ssrf.js", () => ({ fetchSafeHttpRequest: vi.fn() }));

const secret = "test-only-egress-secret";
const runId = "run-https";
const policy: SandboxPolicy = {
  ...resolveRunSandboxPolicy({
    providerKind: "docker",
    profile: "strict",
    capturedAt: new Date(0),
  }),
  network: { default: "deny", allowedTargets: [{ host: "allowed.example", port: 443 }] },
};

async function proxyFor(value = policy) {
  return createSandboxEgressProxy({ port: 0, secret, policy: () => value });
}

function openProxySocket(proxy: SandboxEgressProxy) {
  const target = new URL(proxy.url);
  return connect(Number(target.port), target.hostname);
}

async function establishTunnel(
  proxy: SandboxEgressProxy,
  authority: string,
  token = sandboxEgressToken(secret, runId),
) {
  const socket = openProxySocket(proxy);
  const credentials = Buffer.from(`${runId}:${token}`).toString("base64");
  const status = await new Promise<number>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      data += String(chunk);
      if (!data.includes("\r\n\r\n")) return;
      socket.off("data", onData);
      resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1]));
    };
    let data = "";
    socket.once("error", reject);
    socket.on("data", onData);
    socket.setTimeout(5_000, () => socket.destroy(new Error("CONNECT timed out")));
    socket.write(
      `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Basic ${credentials}\r\n\r\n`,
    );
  });
  return { socket, status };
}

async function tlsRequest(
  proxy: SandboxEgressProxy,
  socket: ReturnType<typeof connect>,
  options: { servername?: string; host?: string; method?: string; body?: string } = {},
) {
  const { servername = "allowed.example", host = servername, method = "GET", body = "" } = options;
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const secure = tls.connect({
      socket,
      servername,
      ca: proxy.caCertificate,
      ALPNProtocols: ["http/1.1"],
    });
    let data = "";
    secure.once("error", reject);
    secure.once("secureConnect", () => {
      secure.write(
        `${method} /path HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
    });
    secure.on("data", (chunk) => (data += String(chunk)));
    secure.once("end", () => {
      resolve({
        status: Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1]),
        body: data.slice(data.indexOf("\r\n\r\n") + 4),
      });
    });
  });
}

function safeResponse(body = "safe", truncated = false) {
  return {
    url: "https://allowed.example/path",
    status: 200,
    headers: new Headers({ "content-type": "text/plain", "set-cookie": "a=1" }),
    body: new TextEncoder().encode(body),
    truncated,
  };
}

describe("strict HTTPS egress", () => {
  it("authenticates CONNECT and inspects HTTP inside a CA-verified TLS terminator", async () => {
    vi.mocked(fetchSafeHttpRequest).mockResolvedValue(safeResponse());
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, "allowed.example:443");
    try {
      expect(tunnel.status).toBe(200);
      const response = await tlsRequest(proxy, tunnel.socket);
      expect(response).toEqual({ status: 200, body: "safe" });
      expect(fetchSafeHttpRequest).toHaveBeenCalledWith(
        "https://allowed.example/path",
        { method: "GET", headers: {} },
        {
          maxBytes: 5 * 1024 * 1024,
          timeoutMs: 15_000,
          allowedPorts: [443],
          signal: expect.any(AbortSignal),
        },
      );
    } finally {
      tunnel.socket.destroy();
      await proxy.close();
    }
  });

  it.each([
    ["another Run's token", "allowed.example:443", "wrong-token", 407],
    ["a denied host", "denied.example:443", undefined, 403],
    ["a non-TLS port", "allowed.example:8443", undefined, 403],
  ])("refuses CONNECT with %s", async (_name, authority, token, status) => {
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, authority, token);
    try {
      expect(tunnel.status).toBe(status);
      expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
    } finally {
      tunnel.socket.destroy();
      await proxy.close();
    }
  });

  it("binds TLS SNI to the authenticated CONNECT authority", async () => {
    vi.mocked(fetchSafeHttpRequest).mockResolvedValue(safeResponse());
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, "allowed.example:443");
    try {
      expect(tunnel.status).toBe(200);
      const response = await tlsRequest(proxy, tunnel.socket, {
        servername: "other.example",
        host: "allowed.example",
      });
      expect(response.status).not.toBe(200);
      expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
    } finally {
      tunnel.socket.destroy();
      await proxy.close();
    }
  });

  it("refuses an inner Host that differs from the CONNECT authority", async () => {
    vi.mocked(fetchSafeHttpRequest).mockResolvedValue(safeResponse());
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, "allowed.example:443");
    try {
      expect(tunnel.status).toBe(200);
      expect((await tlsRequest(proxy, tunnel.socket, { host: "denied.example" })).status).toBe(403);
      expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
    } finally {
      tunnel.socket.destroy();
      await proxy.close();
    }
  });

  it("rejects an oversized inner request before contacting the target", async () => {
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, "allowed.example:443");
    try {
      expect(tunnel.status).toBe(200);
      const response = await tlsRequest(proxy, tunnel.socket, {
        method: "POST",
        body: "x".repeat(1024 * 1024 + 1),
      });
      expect(response.status).toBe(400);
      expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
    } finally {
      tunnel.socket.destroy();
      await proxy.close();
    }
  });

  it("closes an authenticated tunnel that stalls before TLS", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, "allowed.example:443");
    try {
      expect(tunnel.status).toBe(200);
      const closed = new Promise<void>((resolve) => tunnel.socket.once("close", () => resolve()));
      deadline.abort(new Error("TLS handshake deadline reached"));
      await closed;
      expect(tunnel.socket.destroyed).toBe(true);
      expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
    } finally {
      tunnel.socket.destroy();
      timeout.mockRestore();
      await proxy.close();
    }
  });

  it("closes an idle established TLS tunnel when its Run is cancelled", async () => {
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, "allowed.example:443");
    const secure = tls.connect({
      socket: tunnel.socket,
      servername: "allowed.example",
      ca: proxy.caCertificate,
      ALPNProtocols: ["http/1.1"],
    });
    try {
      expect(tunnel.status).toBe(200);
      await new Promise<void>((resolve, reject) => {
        secure.once("secureConnect", resolve);
        secure.once("error", reject);
      });
      const closed = new Promise<void>((resolve) => secure.once("close", () => resolve()));
      await proxy.closeRun(runId);
      await closed;
      expect(secure.destroyed).toBe(true);
      expect(fetchSafeHttpRequest).not.toHaveBeenCalled();
    } finally {
      secure.destroy();
      await proxy.close();
    }
  });

  it("closes a Run's idle tunnels when its content-free thread signal reports cancellation", async () => {
    let status = "running";
    let signal: ((payload: string) => void) | undefined;
    const unsubscribe = vi.fn(async () => undefined);
    const proxy = await createRunSandboxEgressProxy({
      prisma: {
        run: {
          findUnique: vi.fn(async () => ({
            sandboxPolicySnapshot: policy,
            status,
            threadId: "thread-1",
          })),
        },
      } as unknown as PrismaClient,
      secret,
      url: "http://supervisor.test:0",
      realtime: {
        subscribe: vi.fn(async (_topic: string, onMessage: (payload: string) => void) => {
          signal = onMessage;
          return unsubscribe;
        }),
      },
    });
    const target = new URL(proxy.url);
    target.hostname = "127.0.0.1";
    const loopback = { ...proxy, url: target.href };
    const tunnel = await establishTunnel(loopback, "allowed.example:443");
    const secure = tls.connect({
      socket: tunnel.socket,
      servername: "allowed.example",
      ca: proxy.caCertificate,
      ALPNProtocols: ["http/1.1"],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        secure.once("secureConnect", resolve);
        secure.once("error", reject);
      });
      await vi.waitFor(() => expect(signal).toBeTypeOf("function"));
      const closed = new Promise<void>((resolve) => secure.once("close", () => resolve()));
      status = "cancelled";
      signal!("");
      await closed;
      expect(secure.destroyed).toBe(true);
      expect(unsubscribe).toHaveBeenCalledOnce();
    } finally {
      secure.destroy();
      await proxy.close();
    }
  });

  it("rejects a truncated upstream response inside TLS", async () => {
    vi.mocked(fetchSafeHttpRequest).mockResolvedValue(safeResponse("truncated", true));
    const proxy = await proxyFor();
    const tunnel = await establishTunnel(proxy, "allowed.example:443");
    try {
      expect(tunnel.status).toBe(200);
      expect((await tlsRequest(proxy, tunnel.socket)).status).toBe(413);
    } finally {
      tunnel.socket.destroy();
      await proxy.close();
    }
  });
});

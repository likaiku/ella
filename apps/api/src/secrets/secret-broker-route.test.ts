import type { SecretBroker } from "@ella/adapters";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mountSecretBrokerRoute } from "./secret-broker-route.js";

const token = "ab".repeat(32);
const remote = { fetch: vi.fn() };

function fixture(configuredToken: string | null = token, redeem = vi.fn()) {
  const app = new Hono();
  const broker = { redeem } as unknown as SecretBroker;
  mountSecretBrokerRoute(app, {
    broker,
    token: configuredToken ?? undefined,
    remote,
  });
  const request = (body: string, authorization: string | null = `Bearer ${token}`) =>
    app.request("/internal/secret-broker/requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization === null ? {} : { authorization }),
      },
      body,
    });
  return { app, broker, redeem, request };
}

function fromPeer(
  app: Hono,
  remoteAddress: string,
  headers: Record<string, string> = {},
  body = '{"handle":"sb_handle","request":{}}',
) {
  return app.fetch(
    new Request("http://api.test/internal/secret-broker/requests", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...headers,
      },
      body,
    }),
    { incoming: { socket: { remoteAddress } } },
  );
}

describe("secret broker route", () => {
  it("refuses every request when the capability is unset", async () => {
    const f = fixture(null);
    expect((await f.request("{}")).status).toBe(401);
    expect(f.redeem).not.toHaveBeenCalled();
  });

  it("is reachable only by a direct caller on the deployment's private network", async () => {
    const redeem = vi.fn(async () => ({ status: 200, body: "ok" }));
    const f = fixture(token, redeem);
    for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "172.18.0.2"]) {
      const response = await fromPeer(f.app, address);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 200, body: "ok" });
    }
    expect(redeem).toHaveBeenCalledTimes(4);
  });

  it("hides the fixed endpoint from public and proxy-forwarded callers", async () => {
    const redeem = vi.fn(async () => ({ status: 200, body: "ok" }));
    const f = fixture(token, redeem);
    for (const address of ["203.0.113.7", "2001:db8::7"]) {
      const response = await fromPeer(f.app, address);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("sb_handle");
    }
    const forwardedHeaders: Record<string, string>[] = [
      { "x-forwarded-for": "203.0.113.7" },
      { forwarded: "for=203.0.113.7;proto=http" },
    ];
    for (const headers of forwardedHeaders) {
      const response = await fromPeer(f.app, "127.0.0.1", headers);
      expect(response.status).toBe(404);
    }
    expect(redeem).not.toHaveBeenCalled();
  });

  it("requires the exact bearer token before parsing or redeeming", async () => {
    const f = fixture();
    for (const authorization of [
      null,
      `Basic ${token}`,
      `Bearer ${token}x`,
      `Bearer ${"cd".repeat(32)}`,
    ]) {
      const response = await f.request('{"handle":"secret-handle"}', authorization);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain("secret-handle");
    }
    expect(f.redeem).not.toHaveBeenCalled();
  });

  it("caps request bodies before parsing", async () => {
    const f = fixture();
    const response = await f.request(
      JSON.stringify({ handle: "h", request: { text: "x".repeat(64 * 1024) } }),
    );
    expect(response.status).toBe(413);
    expect(await response.text()).not.toContain("x".repeat(100));
    expect(f.redeem).not.toHaveBeenCalled();
  });

  it.each(["", "{", "null", "[]", '"text"', "{}", '{"handle":1}'])(
    "rejects malformed input %j without reflecting it",
    async (body) => {
      const f = fixture();
      const response = await f.request(body);
      expect(response.status).toBe(400);
      expect(f.redeem).not.toHaveBeenCalled();
    },
  );

  it("does not reflect a malformed request's handle or secret fields", async () => {
    const f = fixture();
    const response = await f.request(
      '{"handle":"private-handle","request":{"password":"private-value"},',
    );
    expect(response.status).toBe(400);
    expect(await response.text()).not.toMatch(/private-handle|private-value/);
    expect(f.redeem).not.toHaveBeenCalled();
  });

  it("forwards the parsed body, handle and safe remote transport to one shared broker", async () => {
    const result = { status: 200, body: "destination response", headers: {} };
    const redeem = vi.fn(async () => result);
    const f = fixture(token, redeem);
    const body = { handle: "sb_handle", request: { name: "example", url: "https://example.test" } };
    const response = await f.request(JSON.stringify(body));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(result);
    expect(redeem).toHaveBeenCalledWith("sb_handle", body, remote);
  });

  it("returns broker errors without exposing transport details", async () => {
    const redeem = vi.fn(async () => {
      throw new Error("vault secret and request details");
    });
    const f = fixture(token, redeem);
    const response = await f.request(
      '{"handle":"sb_handle","request":{"password":"private-value"}}',
    );
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("private-value");
    expect(text).not.toContain("vault secret");
  });
});

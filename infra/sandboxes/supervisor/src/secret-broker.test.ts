import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { managedBotContainer } from "./identity.js";
import {
  authorizedSecretBroker,
  createSecretBrokerServer,
  forwardSecretBrokerRequest,
  secretBrokerCapability,
} from "./secret-broker.js";

vi.mock("./identity.js", () => ({ managedBotContainer: vi.fn() }));

const token = "test-supervisor-token-with-enough-entropy";
const botId = "bot-1";
const app = new Hono();
app.post("/secret-broker/bots/:botId/requests", (c) =>
  forwardSecretBrokerRequest(c, {
    supervisorToken: token,
    apiUrl: "http://broker.test/internal/secret-broker/requests",
    apiToken: "host-broker-token",
  }),
);

function request(authorization = `Bearer ${secretBrokerCapability(token, botId)}`) {
  return app.request(`/secret-broker/bots/${botId}/requests`, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ handle: "sb_opaque", request: { url: "https://api.example.test" } }),
  });
}

describe("supervisor secret broker boundary", () => {
  it("bounds direct Unix-socket clients as well as the computer control service", () => {
    const server = createSecretBrokerServer(app);
    expect(server.maxConnections).toBe(32);
    expect(server.headersTimeout).toBe(10_000);
    expect(server.requestTimeout).toBe(10_000);
    expect(server.keepAliveTimeout).toBe(5_000);
  });

  beforeEach(() => {
    vi.mocked(managedBotContainer).mockResolvedValue(
      {} as Awaited<ReturnType<typeof managedBotContainer>>,
    );
  });

  it("binds a deterministic capability to one bot", () => {
    expect(secretBrokerCapability(token, botId)).toBe(secretBrokerCapability(token, botId));
    expect(secretBrokerCapability(token, botId)).not.toBe(secretBrokerCapability(token, "bot-2"));
    expect(secretBrokerCapability(token, botId)).not.toBe(secretBrokerCapability("other", botId));
    expect(
      authorizedSecretBroker(`Bearer ${secretBrokerCapability(token, botId)}`, token, botId),
    ).toBe(true);
    expect(
      authorizedSecretBroker(`Bearer ${secretBrokerCapability(token, "bot-2")}`, token, botId),
    ).toBe(false);
  });

  it("refuses another bot's capability before any lookup or host request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await request(`Bearer ${secretBrokerCapability(token, "bot-2")}`);
    expect(response.status).toBe(401);
    expect(managedBotContainer).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("forwards only through the fixed host boundary and never returns secrets in errors", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: 200, body: "ok" }), {
        headers: { "content-type": "application/json" },
      }),
    );
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://broker.test/internal/secret-broker/requests",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        headers: expect.objectContaining({ authorization: "Bearer host-broker-token" }),
      }),
    );
    expect(await response.text()).toContain('"body":"ok"');
    fetchSpy.mockRestore();
  });

  it("stops reading an oversized broker body before buffering the rest", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (pulls === 1) controller.enqueue(new Uint8Array(64_000));
          else if (pulls === 2) controller.enqueue(new Uint8Array(1));
          else throw new Error("the body must not be read after the limit");
        },
      },
      { highWaterMark: 0 },
    );
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { authorization: `Bearer ${secretBrokerCapability(token, botId)}` },
      body,
      duplex: "half",
    };
    const response = await app.request(`/secret-broker/bots/${botId}/requests`, init);
    expect(response.status).toBe(413);
    expect(pulls).toBeLessThanOrEqual(2);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("stops reading an oversized upstream response before buffering the rest", async () => {
    let pulls = 0;
    const upstream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (pulls === 1) controller.enqueue(new Uint8Array(1024 * 1024));
          else if (pulls === 2) controller.enqueue(new Uint8Array(1));
          else throw new Error("the response must not be read after the limit");
        },
      },
      { highWaterMark: 0 },
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(upstream));
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Secret broker response was too large." });
    expect(pulls).toBeLessThanOrEqual(2);
    fetchSpy.mockRestore();
  });

  it("does not reflect upstream failure details", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("private-host-detail"));
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.text()).toBe('{"error":"Secret broker request failed."}');
    fetchSpy.mockRestore();
  });
});

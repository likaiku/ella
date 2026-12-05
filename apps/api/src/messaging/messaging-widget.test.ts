import type { WidgetIntake } from "@ella/adapters";
import { WidgetRefusedError } from "@ella/adapters";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  MESSAGING_WIDGET_BASE_PATH,
  MESSAGING_WIDGET_MAX_BODY_BYTES,
  mountMessagingWidgetRoutes,
} from "./messaging-widget.js";

const ORIGIN = "https://example.test";

function appFor(widget: Partial<WidgetIntake>) {
  const app = new Hono();
  mountMessagingWidgetRoutes(app, {
    widget: {
      allowsOrigin: async () => true,
      frameAncestors: async () => [ORIGIN],
      watchReplies: async () => emptyPages(),
      ...widget,
    } as WidgetIntake,
  });
  return app;
}

async function* emptyPages() {
  yield { cursor: 0, replies: [] };
}

describe("widget routes", () => {
  it("answers a refusal with its status and stable code", async () => {
    const app = appFor({
      issueSession: async () => {
        throw new WidgetRefusedError("origin_not_allowed");
      },
    });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/session`, {
      method: "POST",
      headers: { origin: ORIGIN },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "widget_origin_not_allowed" });
  });

  it("answers an expired token as unauthorized", async () => {
    const app = appFor({
      readReplies: async () => {
        throw new WidgetRefusedError("expired");
      },
    });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
      method: "GET",
      headers: { origin: ORIGIN, authorization: "Bearer wv_stale" },
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "widget_expired" });
  });

  it("refuses a message without a token before reading its body", async () => {
    const postMessage = vi.fn();
    const app = appFor({ postMessage });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ clientNonce: "nonce-12345678", content: "Hi" }),
    });
    expect(response.status).toBe(401);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("passes the origin, token and body of a message through", async () => {
    const postMessage = vi.fn(async () => ({ duplicate: false }));
    const app = appFor({ postMessage });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        authorization: "Bearer wv_live",
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientNonce: "nonce-12345678", content: "Hi" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: true, duplicate: false });
    expect(postMessage).toHaveBeenCalledWith({
      connectionId: "connection-1",
      origin: ORIGIN,
      token: "wv_live",
      clientNonce: "nonce-12345678",
      content: "Hi",
    });
  });

  it("refuses a message body larger than the widget limit", async () => {
    const postMessage = vi.fn();
    const app = appFor({ postMessage });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
      method: "POST",
      headers: { origin: ORIGIN, authorization: "Bearer wv_live" },
      body: "x".repeat(MESSAGING_WIDGET_MAX_BODY_BYTES + 1),
    });
    expect(response.status).toBe(400);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("refuses a body that is not a JSON object", async () => {
    const postMessage = vi.fn();
    const app = appFor({ postMessage });
    for (const body of ["{", "[]", "null"]) {
      const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
        method: "POST",
        headers: { origin: ORIGIN, authorization: "Bearer wv_live" },
        body,
      });
      expect(response.status).toBe(400);
    }
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("reads replies after the cursor the query names", async () => {
    const readReplies = vi.fn(async () => ({ cursor: 3, replies: [] }));
    const app = appFor({ readReplies });
    const response = await app.request(
      `${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages?after=2`,
      { headers: { origin: ORIGIN, authorization: "Bearer wv_live" } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cursor: 3, replies: [] });
    expect(readReplies).toHaveBeenCalledWith({
      connectionId: "connection-1",
      origin: ORIGIN,
      token: "wv_live",
      after: 2,
    });
  });

  it("never lets a browser cache a visitor's conversation", async () => {
    const app = appFor({
      readReplies: async () => ({ cursor: 0, replies: [] }),
    });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
      headers: { origin: ORIGIN, authorization: "Bearer wv_live" },
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("lets a server failure propagate instead of answering it as a refusal", async () => {
    const app = appFor({
      issueSession: async () => {
        throw new Error("database is down");
      },
    });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/session`, {
      method: "POST",
      headers: { origin: ORIGIN },
    });
    expect(response.status).toBe(500);
  });

  it("lets an allowed page read the refusal it caused", async () => {
    const app = appFor({
      issueSession: async () => {
        throw new WidgetRefusedError("origin_not_allowed");
      },
    });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/session`, {
      method: "POST",
      headers: { origin: ORIGIN },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it("never lets another page read an answer, even one the connection does not know", async () => {
    const app = appFor({
      allowsOrigin: async () => false,
      readReplies: async () => ({ cursor: 0, replies: [] }),
    });
    const response = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
      headers: { origin: "https://evil.test", authorization: "Bearer wv_live" },
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers a preflight only for a page the connection allows", async () => {
    const app = appFor({});
    const allowed = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`, {
      method: "OPTIONS",
      headers: { origin: ORIGIN, "access-control-request-method": "POST" },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(allowed.headers.get("access-control-allow-headers")).toBe("authorization, content-type");

    const refused = await appFor({ allowsOrigin: async () => false }).request(
      `${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages`,
      { method: "OPTIONS", headers: { origin: "https://evil.test" } },
    );
    expect(refused.status).toBe(204);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("holds the answer open and writes each new reply as a frame", async () => {
    const app = appFor({
      watchReplies: async () => pages({ cursor: 2, replies: [reply(2)] }),
    });
    const response = await app.request(
      `${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages/stream?after=1`,
      { headers: { origin: ORIGIN, authorization: "Bearer wv_live" } },
    );
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const body = await response.text();
    expect(body).toContain("event: replies");
    expect(body).toContain(JSON.stringify({ cursor: 2, replies: [reply(2)] }));
  });

  it("keeps a held answer alive with a heartbeat when nothing is new", async () => {
    const app = appFor({});
    const response = await app.request(
      `${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages/stream`,
      { headers: { origin: ORIGIN, authorization: "Bearer wv_live" } },
    );
    expect(await response.text()).toContain("event: ping");
  });

  it("refuses a held answer without a token before the stream opens", async () => {
    const app = appFor({});
    const response = await app.request(
      `${MESSAGING_WIDGET_BASE_PATH}/connection-1/messages/stream`,
      { headers: { origin: ORIGIN } },
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "widget_unknown_session" });
  });

  it("frames a connection only on the pages it allows", async () => {
    const response = await appFor({}).request(`${MESSAGING_WIDGET_BASE_PATH}/connection-1/frame`, {
      headers: { origin: ORIGIN },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain(`frame-ancestors ${ORIGIN}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.text()).toContain(`${MESSAGING_WIDGET_BASE_PATH}/frame.js`);
  });

  it("refuses no page when the connection allows none, and no frame for a connection that is gone", async () => {
    const closed = await appFor({ frameAncestors: async () => [] }).request(
      `${MESSAGING_WIDGET_BASE_PATH}/connection-1/frame`,
    );
    expect(closed.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");

    const missing = await appFor({ frameAncestors: async () => null }).request(
      `${MESSAGING_WIDGET_BASE_PATH}/connection-1/frame`,
    );
    expect(missing.status).toBe(404);
  });

  it("serves the snippet every site pastes, and the frame's own script and style", async () => {
    const app = appFor({});
    const snippet = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/embed.js`);
    expect(snippet.status).toBe(200);
    expect(snippet.headers.get("content-type")).toContain("text/javascript");
    const embed = await snippet.text();
    expect(embed).toContain("data-connection");
    // A reload continues the tab's conversation; an expired session starts a new one.
    expect(embed).toContain("ella-widget-session:");
    expect(embed).toContain("sessionStorage");
    expect(embed).toContain("restart");

    const script = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/frame.js`);
    expect(script.status).toBe(200);
    const style = await app.request(`${MESSAGING_WIDGET_BASE_PATH}/frame.css`);
    expect(style.headers.get("content-type")).toContain("text/css");
  });
});

function reply(seq: number) {
  return { seq, role: "bot" as const, text: `Reply ${seq}`, at: "2026-12-01T00:00:00.000Z" };
}

async function* pages(...items: Array<{ cursor: number; replies: ReturnType<typeof reply>[] }>) {
  for (const item of items) yield item;
}

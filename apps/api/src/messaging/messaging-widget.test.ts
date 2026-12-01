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
  mountMessagingWidgetRoutes(app, { widget: widget as WidgetIntake });
  return app;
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
});

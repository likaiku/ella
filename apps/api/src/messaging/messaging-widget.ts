import type { WidgetIntake } from "@ella/adapters";
import { WidgetRefusedError } from "@ella/adapters";
import { SatisfactionAnswersSchema } from "@ella/contracts";
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { clientErrorStatus } from "../client-error-status.js";
import {
  WIDGET_EMBED_SCRIPT,
  WIDGET_FRAME_SCRIPT,
  WIDGET_FRAME_STYLE,
  widgetFrameHtml,
} from "./widget/widget-assets.js";

export const MESSAGING_WIDGET_BASE_PATH = "/api/v1/messaging/widget";

/** The largest widget request body; one message never needs more than this. */
export const MESSAGING_WIDGET_MAX_BODY_BYTES = 16 * 1024;

/** The scripts and styles a page loads once; a new release changes what they do, not their type. */
const WIDGET_ASSET_CACHE = "public, max-age=300";

/**
 * The public widget endpoints, beside the provider webhooks. There is no shared secret: the
 * browser cannot keep one. The trust anchors are the allowlisted origin, an unguessable session
 * token, and the Space/connection ownership checks in the intake. CORS only decides whether a
 * browser may read an answer; every refusal is decided here, on the server.
 */
export function mountMessagingWidgetRoutes(app: Hono, deps: { widget: WidgetIntake }) {
  /** CORS for one call: the page's own origin is echoed only when the connection allows it. */
  async function pageHeaders(c: Context): Promise<Record<string, string>> {
    const origin = c.req.header("origin") ?? "";
    const headers: Record<string, string> = { Vary: "Origin", "Cache-Control": "no-store" };
    if (!origin) return headers;
    const allowed = await deps.widget.allowsOrigin({
      connectionId: c.req.param("connectionId") ?? "",
      origin,
    });
    if (allowed) headers["Access-Control-Allow-Origin"] = origin;
    return headers;
  }

  /**
   * Answers one widget call. A refusal the visitor caused is answered here with its status; any
   * other failure propagates as a server error, as on every other route.
   */
  async function answer(c: Context, run: () => Promise<unknown>): Promise<Response> {
    const headers = await pageHeaders(c);
    try {
      return c.json(await run(), 200, headers);
    } catch (error) {
      if (!(error instanceof WidgetRefusedError)) throw error;
      return c.json({ error: error.code }, clientErrorStatus(error.kind), headers);
    }
  }

  app.post(`${MESSAGING_WIDGET_BASE_PATH}/:connectionId/session`, (c) =>
    answer(c, async () => {
      const token = bearer(c);
      const grant = await deps.widget.issueSession({
        connectionId: c.req.param("connectionId"),
        origin: c.req.header("origin") ?? "",
        ...(token ? { token } : {}),
      });
      return {
        token: grant.token,
        expiresAt: grant.expiresAt.toISOString(),
        botName: grant.botName,
        resumed: grant.resumed,
      };
    }),
  );

  app.post(`${MESSAGING_WIDGET_BASE_PATH}/:connectionId/messages`, (c) =>
    answer(c, async () => {
      const body = await readJson(c);
      const result = await deps.widget.postMessage({
        connectionId: c.req.param("connectionId"),
        origin: c.req.header("origin") ?? "",
        token: requireBearer(c),
        clientNonce: typeof body.clientNonce === "string" ? body.clientNonce : "",
        content: typeof body.content === "string" ? body.content : "",
      });
      return { accepted: true, duplicate: result.duplicate };
    }),
  );

  app.post(`${MESSAGING_WIDGET_BASE_PATH}/:connectionId/satisfaction`, (c) =>
    answer(c, async () => {
      const token = requireBearer(c);
      const answers = SatisfactionAnswersSchema.safeParse(await readJson(c));
      if (!answers.success) throw new WidgetRefusedError("invalid_request");
      await deps.widget.submitSatisfaction({
        connectionId: c.req.param("connectionId"),
        origin: c.req.header("origin") ?? "",
        token,
        answers: answers.data,
      });
      return { accepted: true };
    }),
  );

  app.get(`${MESSAGING_WIDGET_BASE_PATH}/:connectionId/messages`, (c) =>
    answer(c, async () =>
      deps.widget.readReplies({
        connectionId: c.req.param("connectionId"),
        origin: c.req.header("origin") ?? "",
        token: requireBearer(c),
        after: afterOf(c),
      }),
    ),
  );

  // One held read instead of repeated ones: the page keeps this open and the server answers when
  // the visitor's thread moves, with a heartbeat while it does not.
  app.get(`${MESSAGING_WIDGET_BASE_PATH}/:connectionId/messages/stream`, async (c) => {
    const headers = await pageHeaders(c);
    const input = {
      connectionId: c.req.param("connectionId"),
      origin: c.req.header("origin") ?? "",
      token: "",
      after: afterOf(c),
      signal: c.req.raw.signal,
    };
    let pages: Awaited<ReturnType<WidgetIntake["watchReplies"]>>;
    try {
      pages = await deps.widget.watchReplies({ ...input, token: requireBearer(c) });
    } catch (error) {
      if (!(error instanceof WidgetRefusedError)) throw error;
      return c.json({ error: error.code }, clientErrorStatus(error.kind), headers);
    }
    for (const [name, value] of Object.entries(headers)) c.header(name, value);
    return streamSSE(c, async (sse) => {
      for await (const page of pages) {
        if (!page.replies.length) await sse.writeSSE({ event: "ping", data: "" });
        else await sse.writeSSE({ event: "replies", data: JSON.stringify(page) });
      }
    });
  });

  for (const path of [
    `${MESSAGING_WIDGET_BASE_PATH}/:connectionId/session`,
    `${MESSAGING_WIDGET_BASE_PATH}/:connectionId/messages`,
    `${MESSAGING_WIDGET_BASE_PATH}/:connectionId/messages/stream`,
    `${MESSAGING_WIDGET_BASE_PATH}/:connectionId/satisfaction`,
  ]) {
    app.options(path, async (c) => {
      const headers = await pageHeaders(c);
      if (headers["Access-Control-Allow-Origin"]) {
        headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        headers["Access-Control-Allow-Headers"] = "authorization, content-type";
        headers["Access-Control-Max-Age"] = "600";
      }
      return c.body(null, 204, headers);
    });
  }

  // The snippet every site pastes: one file for all sites, naming its connection in its own tag.
  app.get(`${MESSAGING_WIDGET_BASE_PATH}/embed.js`, (c) =>
    asset(c, WIDGET_EMBED_SCRIPT, "javascript"),
  );
  app.get(`${MESSAGING_WIDGET_BASE_PATH}/frame.js`, (c) =>
    asset(c, WIDGET_FRAME_SCRIPT, "javascript"),
  );
  app.get(`${MESSAGING_WIDGET_BASE_PATH}/frame.css`, (c) => asset(c, WIDGET_FRAME_STYLE, "css"));

  /**
   * The frame a page embeds. Only the connection's own allowlist may frame it, and a connection
   * that is gone is not framed at all, so a removed widget leaves nothing behind on the site.
   */
  app.get(`${MESSAGING_WIDGET_BASE_PATH}/:connectionId/frame`, async (c) => {
    const ancestors = await deps.widget.frameAncestors(c.req.param("connectionId"));
    if (!ancestors) return c.body(null, 404, { "Cache-Control": "no-store" });
    return c.html(widgetFrameHtml(MESSAGING_WIDGET_BASE_PATH), 200, {
      "Content-Security-Policy": [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "connect-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        `frame-ancestors ${ancestors.length ? ancestors.join(" ") : "'none'"}`,
      ].join("; "),
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
  });
}

function asset(c: Context, body: string, kind: "javascript" | "css") {
  return c.body(body, 200, {
    "Cache-Control": WIDGET_ASSET_CACHE,
    "Content-Type":
      kind === "javascript" ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
}

/** A cursor the page sent; anything else starts from the beginning of the conversation. */
function afterOf(c: Context): number {
  const after = Number.parseInt(c.req.query("after") ?? "0", 10);
  return Number.isSafeInteger(after) && after > 0 ? after : 0;
}

function bearer(c: Context): string | undefined {
  const header = (c.req.header("authorization") ?? "").trim();
  const match = /^Bearer (.+)$/i.exec(header);
  return match?.[1];
}

function requireBearer(c: Context): string {
  const token = bearer(c);
  // No token is answered as an unknown session: the widget cannot tell the two apart.
  if (!token) throw new WidgetRefusedError("unknown_session");
  return token;
}

async function readJson(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (text.length > MESSAGING_WIDGET_MAX_BODY_BYTES)
    throw new WidgetRefusedError("invalid_request");
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new WidgetRefusedError("invalid_request");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new WidgetRefusedError("invalid_request");
  return parsed as Record<string, unknown>;
}

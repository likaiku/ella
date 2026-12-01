import type { WidgetIntake } from "@ella/adapters";
import { WidgetRefusedError } from "@ella/adapters";
import type { Context, Hono } from "hono";
import { clientErrorStatus } from "../client-error-status.js";

export const MESSAGING_WIDGET_BASE_PATH = "/api/v1/messaging/widget";

/** The largest widget request body; one message never needs more than this. */
export const MESSAGING_WIDGET_MAX_BODY_BYTES = 16 * 1024;

/**
 * The public widget endpoints, beside the provider webhooks. There is no shared secret: the
 * browser cannot keep one. The trust anchors are the allowlisted origin, an unguessable session
 * token, and the Space/connection ownership checks in the intake. CORS only decides whether a
 * browser may read an answer; every refusal is decided here, on the server.
 */
export function mountMessagingWidgetRoutes(app: Hono, deps: { widget: WidgetIntake }) {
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

  app.get(`${MESSAGING_WIDGET_BASE_PATH}/:connectionId/messages`, (c) =>
    answer(c, async () => {
      const after = Number.parseInt(c.req.query("after") ?? "0", 10);
      return deps.widget.readReplies({
        connectionId: c.req.param("connectionId"),
        origin: c.req.header("origin") ?? "",
        token: requireBearer(c),
        after: Number.isSafeInteger(after) && after > 0 ? after : 0,
      });
    }),
  );
}

/**
 * Answers one widget call. A refusal the visitor caused is answered here with its status; any
 * other failure propagates as a server error, as on every other route.
 */
async function answer(c: Context, run: () => Promise<unknown>): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  try {
    return c.json(await run(), 200, headers);
  } catch (error) {
    if (!(error instanceof WidgetRefusedError)) throw error;
    return c.json({ error: error.code }, clientErrorStatus(error.kind), headers);
  }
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

import type { MessagingSurface } from "@ella/adapter-kit";
import { recordAuditEvent } from "@ella/db";
import type { Hono } from "hono";

export const MESSAGING_WEBHOOK_BASE_PATH = "/api/v1/messaging/webhook";

/**
 * Signature verification happens inside the surface's platform adapters; replay safety comes
 * from per-message client nonces downstream.
 */
export function mountMessagingWebhookRoutes(app: Hono, deps: { messaging: MessagingSurface }) {
  async function receive(provider: string, request: Request): Promise<Response | null> {
    let replayBlocked = false;
    const response = await deps.messaging.handleWebhook(provider, request, () => {
      replayBlocked = true;
    });
    if (response && response.status >= 400) {
      // A refused request has no trusted account. Keep the event in platform audit.
      await recordAuditEvent({
        action: "messaging.webhook.rejected",
        actor: { type: "system" },
        scope: "platform",
        outcome: response.status === 401 || response.status === 403 ? "denied" : "failure",
        metadata: { provider, status: response.status },
      });
    } else if (response?.ok && replayBlocked) {
      await recordAuditEvent({
        action: "messaging.webhook.replay_blocked",
        actor: { type: "system" },
        scope: "platform",
        outcome: "denied",
        metadata: { provider },
      });
    }
    return response;
  }

  app.all(`${MESSAGING_WEBHOOK_BASE_PATH}/:provider`, async (c) => {
    const response = await receive(c.req.param("provider"), c.req.raw);
    if (!response) return c.json({ error: "Unknown provider" }, 404);
    return response;
  });
  // The pre-multi-platform sendblue path; already-configured dashboards
  // keep delivering without an update.
  app.post("/api/v1/phone/webhook", async (c) => {
    const response = await receive("sendblue", c.req.raw);
    if (!response) return c.json({ error: "Unknown provider" }, 404);
    return response;
  });
}

import { createHash, timingSafeEqual } from "node:crypto";
import type { SecretBroker } from "@ella/adapters";
import { isPrivateNetworkAddress } from "@ella/contracts/network-host";
import type { Hono } from "hono";
import { requestBodyLimit } from "../http/request-body-limit.js";
import { socketPeer } from "../http/socket-peer.js";

export const SECRET_BROKER_REQUESTS_PATH = "/internal/secret-broker/requests";
const MAX_SECRET_BROKER_REQUEST_BYTES = 64 * 1024;

/** Fixed host-only endpoint; the supervisor's capability is never sent to a sandbox. */
export function mountSecretBrokerRoute(
  app: Hono,
  input: {
    broker: SecretBroker;
    token: string | undefined;
    remote: Parameters<SecretBroker["redeem"]>[2];
  },
): void {
  const expected = input.token ? createHash("sha256").update(input.token).digest() : undefined;
  app.use(SECRET_BROKER_REQUESTS_PATH, async (c, next) => {
    c.header("cache-control", "no-store");
    // The supervisor reaches this fixed endpoint directly on the deployment network. A public
    // caller, or one forwarded by the web proxy, must not be able to probe the route at all.
    const peer = socketPeer(c);
    if (
      c.req.header("x-forwarded-for") ||
      c.req.header("forwarded") ||
      (peer !== undefined && !isPrivateNetworkAddress(unmapped(peer)))
    )
      return c.notFound();
    await next();
  });
  app.post(
    SECRET_BROKER_REQUESTS_PATH,
    requestBodyLimit(MAX_SECRET_BROKER_REQUEST_BYTES),
    async (c) => {
      const authorization = c.req.header("authorization");
      const supplied = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
      if (!expected || !timingSafeEqual(createHash("sha256").update(supplied).digest(), expected))
        return c.body(null, 401);

      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "Invalid JSON request." }, 400);
      }
      if (
        typeof body !== "object" ||
        body === null ||
        !("handle" in body) ||
        typeof body.handle !== "string"
      )
        return c.json({ error: "Invalid secret request." }, 400);

      try {
        return c.json(await input.broker.redeem(body.handle, body, input.remote));
      } catch {
        // Broker errors can contain vault or transport details; never reflect or log them here.
        return c.json({ error: "Secret request failed." }, 500);
      }
    },
  );
}

/** A dual-stack listener reports IPv4 peers as `::ffff:a.b.c.d`. */
function unmapped(address: string): string {
  return address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}

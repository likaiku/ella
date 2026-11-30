import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { bestEffort } from "@ella/logging";
import { getRequestListener } from "@hono/node-server";
import type Docker from "dockerode";
import type { Context, Hono } from "hono";
import { managedBotContainer } from "./identity.js";

const MAX_FORWARDED_REQUEST_BYTES = 64_000;
const MAX_FORWARDED_RESPONSE_BYTES = 1024 * 1024;
const MAX_BROKER_CONNECTIONS = 32;
const BROKER_REQUEST_TIMEOUT_MS = 10_000;

/** Sandbox processes can reach the Unix socket directly, not only through control.py. */
export function createSecretBrokerServer(app: Hono) {
  const server = createServer(getRequestListener(app.fetch));
  server.maxConnections = MAX_BROKER_CONNECTIONS;
  server.headersTimeout = BROKER_REQUEST_TIMEOUT_MS;
  server.requestTimeout = BROKER_REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = 5_000;
  return server;
}

export function secretBrokerCapability(supervisorToken: string, botId: string): string {
  return createHmac("sha256", supervisorToken)
    .update(`ella-secret-broker:${botId}`)
    .digest("base64url");
}

export function authorizedSecretBroker(
  authorization: string | undefined,
  supervisorToken: string,
  botId: string,
): boolean {
  const value = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expected = secretBrokerCapability(supervisorToken, botId);
  return timingSafeEqual(
    createHmac("sha256", "ella-secret-broker-compare").update(value).digest(),
    createHmac("sha256", "ella-secret-broker-compare").update(expected).digest(),
  );
}

export async function forwardSecretBrokerRequest(
  c: Context,
  input: { supervisorToken: string; apiUrl: string | undefined; apiToken: string | undefined },
): Promise<Response> {
  const botId = c.req.param("botId");
  if (
    !botId ||
    !authorizedSecretBroker(c.req.header("authorization"), input.supervisorToken, botId)
  )
    return c.json({ error: "Not authorized." }, 401);
  if (!input.apiUrl || !input.apiToken)
    return c.json({ error: "Secret broker is unavailable." }, 503);
  let container: Docker.Container | undefined;
  try {
    container = await managedBotContainer(botId);
  } catch {
    return c.json({ error: "Not authorized." }, 404);
  }
  if (!container) return c.json({ error: "Not authorized." }, 404);
  const raw = await readCapped(c.req.raw.body, MAX_FORWARDED_REQUEST_BYTES);
  if (!raw) return c.json({ error: "Request body is too large." }, 413);
  try {
    const response = await fetch(input.apiUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.apiToken}`,
        "content-type": "application/json",
      },
      body: raw,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const bytes = response.body
      ? await readCapped(response.body, MAX_FORWARDED_RESPONSE_BYTES)
      : new Uint8Array();
    if (!bytes) return c.json({ error: "Secret broker response was too large." }, 502);
    return new Response(bytes, {
      status: response.status,
      headers: {
        "cache-control": "no-store",
        "content-type": response.headers.get("content-type") ?? "application/json",
      },
    });
  } catch {
    return c.json({ error: "Secret broker request failed." }, 502);
  }
}

async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return concatChunks(chunks, bytes);
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await bestEffort("stop an oversized secret broker body", reader.cancel());
        return undefined;
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
}

function concatChunks(chunks: readonly Uint8Array[], bytes: number): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Widget visitor tokens are opaque bearer secrets the browser keeps and the server never stores:
 * only `sha256:<hex>` of the token is persisted. A token is scoped to one connection, one origin
 * and an absolute expiry, so a stolen token cannot reach another connection's conversation and a
 * message from another origin is refused even when the token is valid.
 */
export const VISITOR_TOKEN_PREFIX = "wv_";

export type VisitorTokenRefusal = "unknown" | "expired" | "origin_mismatch";

export type VisitorTokenVerdict = { ok: true } | { ok: false; reason: VisitorTokenRefusal };

/** Hash a token or a browser handle for storage. Both are secrets to anyone holding the DB. */
export function hashVisitorSecret(secret: string): string {
  return `sha256:${createHash("sha256").update(secret).digest("hex")}`;
}

/**
 * Compare a presented token with the stored hash without leaking length or content through
 * timing. The stored value is itself a hash, so a mismatch cannot be reversed into the token.
 */
export function visitorTokenMatches(token: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashVisitorSecret(token), "utf8");
  const stored = Buffer.from(storedHash, "utf8");
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}

/**
 * An origin is allowed only by exact scheme+host+port match. Paths, queries and fragments never
 * participate, and a suffix match is never accepted: `https://evil-example.com` must not pass an
 * allowlist containing `https://example.com`.
 */
export function originAllowed(origin: string, allowed: readonly string[]): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return allowed.some((entry) => normalizeOrigin(entry) === normalized);
}

export function normalizeOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  return `${url.protocol}//${url.host}`;
}

/**
 * Decide whether a presented token may act on a session. Order matters: an expired session is
 * reported as expired even when the origin also differs, so the client can tell "start over" from
 * "you are calling from somewhere this visitor never came from".
 */
export function verifyVisitorToken(input: {
  token: string;
  storedHash: string;
  expiresAt: Date;
  sessionOrigin: string;
  requestOrigin: string;
  now: Date;
}): VisitorTokenVerdict {
  if (!visitorTokenMatches(input.token, input.storedHash)) {
    return { ok: false, reason: "unknown" };
  }
  if (input.expiresAt.getTime() <= input.now.getTime()) {
    return { ok: false, reason: "expired" };
  }
  const expected = normalizeOrigin(input.sessionOrigin);
  const actual = normalizeOrigin(input.requestOrigin);
  if (!expected || !actual || expected !== actual) {
    return { ok: false, reason: "origin_mismatch" };
  }
  return { ok: true };
}

/** A visitor session is usable until its absolute expiry; there is no sliding renewal. */
export function visitorSessionExpiresAt(now: Date, ttlMs: number): Date {
  return new Date(now.getTime() + ttlMs);
}

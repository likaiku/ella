import { sanitizeSensitiveText } from "../pi-runtime-errors.js";

const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 100;
const MAX_STRING_LENGTH = 2_000;

const SENSITIVE_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "secrets",
  "token",
  "authorization",
  "auth",
  "cookie",
  "cookies",
  "setcookie",
  "apikey",
  "credential",
  "credentials",
  "privatekey",
  "clientsecret",
  "refreshtoken",
  "idtoken",
  "accesstoken",
  "session",
  "sessionid",
  "sessiontoken",
  "headers",
]);

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isSensitiveKey(key: string): boolean {
  const normalized = normalizedKey(key);
  if (SENSITIVE_KEYS.has(normalized)) return true;
  // accessToken/refreshToken/idToken, but not a numeric maxTokens budget.
  return normalized.endsWith("token") && !normalized.endsWith("tokens");
}

function jsonBytes(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

export interface SanitizedTelemetryPayload {
  value: unknown;
  /** Top-level field names, so a trace stays locatable without its contents. */
  keys: string[];
  /** Serialized size of the original payload, bounded by the caller's own limits. */
  bytes: number;
  /** How many values were replaced with a placeholder. */
  redacted: number;
}

/**
 * Field-level redaction for optional telemetry content. Defaults to removing whole values of
 * credential-shaped keys, bounds depth and size, and never throws on cycles or non-JSON values.
 */
export function sanitizeTelemetryPayload(value: unknown): SanitizedTelemetryPayload {
  const seen = new WeakSet<object>();
  let redacted = 0;

  const walk = (current: unknown, depth: number): unknown => {
    if (typeof current === "string")
      return sanitizeSensitiveText(current).slice(0, MAX_STRING_LENGTH);
    if (current === null || typeof current !== "object") return current;
    if (seen.has(current)) return "[circular]";
    if (depth >= MAX_DEPTH) return "[truncated]";
    seen.add(current);
    if (Array.isArray(current)) {
      return current.slice(0, MAX_ARRAY_ITEMS).map((item) => walk(item, depth + 1) as unknown);
    }
    const entries = Object.entries(current as Record<string, unknown>).slice(0, MAX_OBJECT_KEYS);
    return Object.fromEntries(
      entries.map(([key, item]) => {
        if (isSensitiveKey(key)) {
          redacted += 1;
          return [key, "[redacted]"];
        }
        return [key, walk(item, depth + 1)];
      }),
    );
  };

  const sanitized = walk(value, 0);
  return {
    value: sanitized,
    keys:
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.keys(value as Record<string, unknown>).slice(0, MAX_OBJECT_KEYS)
        : [],
    // A circular payload has no direct size; the sanitized copy is a bounded, useful estimate.
    bytes: jsonBytes(value) || jsonBytes(sanitized),
    redacted,
  };
}

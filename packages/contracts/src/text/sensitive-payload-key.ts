const SENSITIVE_EXACT = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "secrets",
  "token",
  "authorization",
  "cookie",
  "cookies",
  "apikey",
  "credential",
  "credentials",
  "privatekey",
  "clientsecret",
  "refreshtoken",
  "idtoken",
  "accesstoken",
  "sessiontoken",
]);

/** True when a payload key is shaped like a credential. `maxTokens` is a budget, not a secret. */
export function sensitivePayloadKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SENSITIVE_EXACT.has(normalized)) return true;
  return normalized.endsWith("token") && !normalized.endsWith("tokens");
}

/** The first secret-shaped key, as a dotted path, or undefined when the value has none. */
export function findSensitivePayloadKey(value: unknown, path = ""): string | undefined {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findSensitivePayloadKey(value[index], `${path}[${index}]`);
      if (found) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  for (const [key, child] of Object.entries(value)) {
    const next = path ? `${path}.${key}` : key;
    if (sensitivePayloadKey(key)) return next;
    const found = findSensitivePayloadKey(child, next);
    if (found) return found;
  }
  return undefined;
}

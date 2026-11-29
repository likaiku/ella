import type { OAuthMaterial } from "./mcp-oauth.js";

/**
 * An organization credential holds either a JSON material blob (headers, env, a client)
 * or a bare token. A bare token is sent as a bearer credential, like `secret` on a
 * personal server.
 */
export function organizationCredentialMaterial(plaintext: string): OAuthMaterial {
  try {
    const value: unknown = JSON.parse(plaintext);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as OAuthMaterial;
  } catch {
    // Not JSON: a bare token below.
  }
  const token = plaintext.trim();
  return token ? { secret: token } : {};
}

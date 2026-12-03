import * as z from "zod";
import { findSensitivePayloadKey } from "../text/sensitive-payload-key.js";

/**
 * Provider-neutral descriptions of an integration.
 * Persisted accounts stay on Connection and OrganizationIntegrationResource.
 * Secrets stay in the secret broker. Capability entries are declarations, not grants.
 * These objects name no vendor and hold no secret value.
 */

export const IntegrationAuthMethodSchema = z.enum(["none", "bearer", "header", "oauth", "oidc"]);
export type IntegrationAuthMethod = z.infer<typeof IntegrationAuthMethodSchema>;

/** Union of the personal connection statuses and the organization resource statuses. */
export const ConnectionLifecycleSchema = z.enum([
  "pending",
  "connected",
  "disabled",
  "revoked",
  "error",
]);
export type ConnectionLifecycle = z.infer<typeof ConnectionLifecycleSchema>;

export const ConnectionHealthStatusSchema = z.enum([
  "unknown",
  "healthy",
  "degraded",
  "auth_required",
  "rate_limited",
  "unavailable",
  "revoked",
]);
export type ConnectionHealthStatus = z.infer<typeof ConnectionHealthStatusSchema>;

export const IntegrationCapabilityDeclarationSchema = z.strictObject({
  id: z.string().trim().min(1).max(80),
  description: z.string().trim().max(200),
});
export type IntegrationCapabilityDeclaration = z.infer<
  typeof IntegrationCapabilityDeclarationSchema
>;

function rejectSecretKeys(value: unknown, context: z.RefinementCtx): void {
  const found = findSensitivePayloadKey(value);
  if (!found) return;
  context.addIssue({
    code: "custom",
    message: `Secret-shaped key is not allowed: ${found}`,
  });
}

export const IntegrationDescriptorSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    key: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(120),
    authMethod: IntegrationAuthMethodSchema,
    capabilities: z.array(IntegrationCapabilityDeclarationSchema).max(32),
  })
  .superRefine(rejectSecretKeys);
export type IntegrationDescriptor = z.infer<typeof IntegrationDescriptorSchema>;

export const IntegrationHealthSchema = z
  .strictObject({
    status: z.enum(["ok", "degraded", "unavailable", "unknown"]),
    checkedAt: z.iso.datetime().optional(),
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .superRefine(rejectSecretKeys);
export type IntegrationHealth = z.infer<typeof IntegrationHealthSchema>;

export const IntegrationSyncCursorSchema = z
  .strictObject({
    cursor: z.string().max(512),
    updatedAt: z.iso.datetime().optional(),
  })
  .superRefine(rejectSecretKeys);
export type IntegrationSyncCursor = z.infer<typeof IntegrationSyncCursorSchema>;

export const IntegrationWebhookSubscriptionSchema = z
  .strictObject({
    id: z.string().trim().min(1).max(128),
    status: z.enum(["pending", "active", "disabled", "error"]),
    endpointRef: z.string().trim().min(1).max(256),
  })
  .superRefine(rejectSecretKeys);
export type IntegrationWebhookSubscription = z.infer<typeof IntegrationWebhookSubscriptionSchema>;

export const IntegrationOperationSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    effect: z.enum(["read", "write", "unknown"]),
  })
  .superRefine(rejectSecretKeys);
export type IntegrationOperation = z.infer<typeof IntegrationOperationSchema>;

export const IntegrationErrorSchema = z
  .strictObject({
    code: z.string().trim().min(1).max(80),
    message: z.string().trim().min(1).max(400),
    retryable: z.boolean(),
  })
  .superRefine(rejectSecretKeys);
export type IntegrationError = z.infer<typeof IntegrationErrorSchema>;

const PERSONAL_CONNECTION_STATUSES = new Set<ConnectionLifecycle>([
  "pending",
  "connected",
  "revoked",
  "error",
]);
const ORGANIZATION_RESOURCE_STATUSES = new Set<ConnectionLifecycle>([
  "pending",
  "connected",
  "disabled",
  "error",
]);

/**
 * Names the stored status in the shared lifecycle vocabulary.
 * A personal connection cannot become `disabled`, and an organization resource cannot become `revoked`.
 * An unrecognized status is not connected.
 */
export function connectionLifecycle(
  source: "connection" | "organization",
  status: string,
): ConnectionLifecycle | null {
  const allowed =
    source === "connection" ? PERSONAL_CONNECTION_STATUSES : ORGANIZATION_RESOURCE_STATUSES;
  return allowed.has(status as ConnectionLifecycle) ? (status as ConnectionLifecycle) : null;
}

/** A stored lifecycle, not a live probe and not process health. */
export function integrationHealthForLifecycle(lifecycle: ConnectionLifecycle): IntegrationHealth {
  switch (lifecycle) {
    case "connected":
      return { status: "ok" };
    case "pending":
      return { status: "unknown", reason: "The connection is not finished." };
    case "disabled":
      return { status: "unavailable", reason: "The integration is disabled." };
    case "revoked":
      return { status: "unavailable", reason: "The connection was revoked." };
    case "error":
      return { status: "degraded", reason: "The connection is in an error state." };
  }
}

const CATALOG_AUTH_METHODS = new Set<IntegrationAuthMethod>(["none", "bearer", "header", "oauth"]);

/** Catalog auth type only. Header names and secret values stay out of this result. */
export function integrationAuthMethodFromCatalog(
  type: "none" | "bearer" | "header" | "oauth" | null,
): IntegrationAuthMethod {
  if (type !== null && CATALOG_AUTH_METHODS.has(type)) return type;
  return "none";
}

const CONNECTOR_ERROR_TEXT: Record<string, { message: string; retryable: boolean }> = {
  CONNECTOR_AUTH_UNAVAILABLE: {
    message: "This app needs its own sign-in setup to connect.",
    retryable: false,
  },
  MCP_OAUTH_CLIENT_REQUIRED: {
    message: "This server needs a registered client.",
    retryable: false,
  },
  MCP_OAUTH_REDIRECT_MISMATCH: {
    message: "The sign-in redirect does not match.",
    retryable: false,
  },
};

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" && code.length > 0 ? code : undefined;
}

/** Maps a connector failure onto the operation error shape. The upstream message is not copied. */
export function integrationErrorFromConnector(error: unknown): IntegrationError {
  const code = errorCode(error);
  const known = code === undefined ? undefined : CONNECTOR_ERROR_TEXT[code];
  if (code !== undefined && known)
    return { code, message: known.message, retryable: known.retryable };
  return {
    code: "integration_failed",
    message: "The integration request failed.",
    retryable: false,
  };
}

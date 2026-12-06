import * as z from "zod";
import { Id } from "../ids.js";
import { ConnectionHealthStatusSchema, IntegrationHealthSchema } from "./integration-contract.js";

export const ConnectionSchema = z.object({
  id: Id,
  connectorId: z.string(),
  provider: z.string(),
  displayName: z.string(),
  status: z.enum(["pending", "connected", "revoked", "error"]),
  /**
   * Health of the stored lifecycle. Omitted on a connection payload saved
   * before this read; it is not a probe.
   */
  health: IntegrationHealthSchema.optional(),
  capabilities: z.array(z.string()),
  /** The app's tools this account may use; empty means all of them. */
  allowedTools: z.array(z.string()),
  createdAt: z.string(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

/** One explicit probe or the last saved probe for a personal connection. */
export const ConnectionHealthResultSchema = z.object({
  connectionId: Id,
  status: ConnectionHealthStatusSchema,
  /** Stable non-sensitive reason code; null after a successful or unprobed check. */
  reason: z.string().max(80).nullable(),
  checkedAt: z.iso.datetime().nullable(),
  lastSuccessAt: z.iso.datetime().nullable(),
});
export type ConnectionHealthResult = z.infer<typeof ConnectionHealthResultSchema>;

export const ConnectionCatalogItemSchema = z.object({
  connectorId: z.string(),
  slug: z.string(),
  name: z.string(),
  logo: z.string().nullable(),
  connected: z.boolean(),
  noAuth: z.boolean(),
  /** Also a chat app people can message their bots from on this deployment. */
  chatApp: z.boolean().optional(),
});
export type ConnectionCatalogItem = z.infer<typeof ConnectionCatalogItemSchema>;

export const IntegrationCatalogSurfaceSchema = z.object({
  kind: z.enum(["mcp", "openapi", "graphql", "cli"]),
  slug: z.string(),
  source: z.string().nullable(),
  auth: z
    .object({
      /** OAuth is a remote MCP server's own browser sign-in. */
      type: z.enum(["none", "bearer", "header", "oauth"]),
      headerName: z.string().nullable(),
      note: z.string().nullable(),
    })
    .nullable(),
});
export type IntegrationCatalogSurface = z.infer<typeof IntegrationCatalogSurfaceSchema>;

/** The longest query the integration catalog search accepts. */
export const CATALOG_SEARCH_QUERY_MAX_LENGTH = 253;

export const IntegrationCatalogResultSchema = z.object({
  domain: z.string(),
  name: z.string(),
  description: z.string(),
  pageUrl: z.string().nullable(),
  surfaces: z.array(IntegrationCatalogSurfaceSchema),
});
export type IntegrationCatalogResult = z.infer<typeof IntegrationCatalogResultSchema>;

export const CONNECTION_LABEL_MAX_LENGTH = 80;

/** A connection's name as a person types it: trimmed, never blank, short enough to show. */
export const ConnectionLabelSchema = z.string().trim().min(1).max(CONNECTION_LABEL_MAX_LENGTH);

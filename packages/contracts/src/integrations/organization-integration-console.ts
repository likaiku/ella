import * as z from "zod";
import { AuditEventPageSchema } from "../account/audit-events.js";
import { Id } from "../ids.js";
import { ConnectionHealthStatusSchema } from "./integration-contract.js";
import { McpServerHealthSchema } from "./mcp.js";
import { OrganizationIntegrationCredentialSchema } from "./organization-integration-credentials.js";
import { OrganizationIntegrationGrantSchema } from "./organization-integration-grants.js";
import { OrganizationIntegrationMcpServerSchema } from "./organization-integration-mcp-servers.js";
import {
  OrganizationIntegrationKindSchema,
  OrganizationIntegrationResourceSchema,
  OrganizationIntegrationStatusSchema,
} from "./organization-integrations.js";

/** One page of the console: the integration itself plus everything an operator reads about it. */
export const OrganizationIntegrationDetailSchema = z.strictObject({
  integration: OrganizationIntegrationResourceSchema,
  createdByName: z.string().nullable(),
  updatedByName: z.string().nullable(),
  credentials: z.array(OrganizationIntegrationCredentialSchema),
  grants: z.array(OrganizationIntegrationGrantSchema),
  mcpServer: OrganizationIntegrationMcpServerSchema.nullable(),
  /** What the last discovery or probe found; null until one succeeded. */
  toolCount: z.number().int().nonnegative().nullable(),
  /** The most recent tool call attributed to this integration, by the audit log. */
  lastUsedAt: z.iso.datetime().nullable(),
});
export type OrganizationIntegrationDetail = z.infer<typeof OrganizationIntegrationDetailSchema>;

/** Tool calls in a window, the numbers every console page shows for them. */
export const OrganizationIntegrationWindowSchema = z.strictObject({
  hours: z.number().int().positive(),
  calls: z.number().int().nonnegative(),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  denied: z.number().int().nonnegative(),
  /** Null when no call in the window recorded how long it took. */
  p50Ms: z.number().int().nonnegative().nullable(),
  p95Ms: z.number().int().nonnegative().nullable().default(null),
  /** True when the window held more calls than the console reads at once. */
  sampled: z.boolean(),
});
export type OrganizationIntegrationWindow = z.infer<typeof OrganizationIntegrationWindowSchema>;

export const OrganizationIntegrationOverviewSchema = z.strictObject({
  counts: z.strictObject({
    installed: z.number().int().nonnegative(),
    connected: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    disabled: z.number().int().nonnegative(),
    error: z.number().int().nonnegative(),
    /** Agents assigned to at least one organization integration. */
    agents: z.number().int().nonnegative(),
    grants: z.number().int().nonnegative(),
  }),
  window: OrganizationIntegrationWindowSchema,
  attention: z.strictObject({
    /** Active credentials that expire within seven days. */
    expiringCredentials: z.number().int().nonnegative(),
    /** Integrations whose status or last probe says something is wrong. */
    failingIntegrations: z.number().int().nonnegative(),
  }),
  recentRotations: z.array(
    z.strictObject({
      integrationId: Id,
      integrationName: z.string(),
      credentialId: Id,
      version: z.number().int().nonnegative(),
      at: z.iso.datetime(),
    }),
  ),
});
export type OrganizationIntegrationOverview = z.infer<typeof OrganizationIntegrationOverviewSchema>;

export const OrganizationIntegrationHealthSchema = z.strictObject({
  integrationId: Id,
  name: z.string(),
  kind: OrganizationIntegrationKindSchema,
  status: OrganizationIntegrationStatusSchema,
  /** Effective health, including disabled connections and credential lifecycle. */
  condition: ConnectionHealthStatusSchema.optional(),
  credentials: z.array(
    z.strictObject({
      credentialType: z.string(),
      status: z.string(),
      version: z.number().int().nonnegative(),
      expiresAt: z.iso.datetime().nullable(),
    }),
  ),
  /** Null for a kind without a shared server. */
  mcpHealth: McpServerHealthSchema.nullable(),
  /** When the server was last probed, or null when it never was. */
  lastProbeAt: z.iso.datetime().nullable(),
  toolCount: z.number().int().nonnegative().nullable(),
  window: OrganizationIntegrationWindowSchema,
});
export type OrganizationIntegrationHealth = z.infer<typeof OrganizationIntegrationHealthSchema>;

export const OrganizationIntegrationHealthListSchema = z.array(OrganizationIntegrationHealthSchema);

export const OrganizationIntegrationWindowInputSchema = z.strictObject({
  organizationId: Id,
  hours: z.number().int().min(1).max(720).default(24),
});
export type OrganizationIntegrationWindowInput = z.infer<
  typeof OrganizationIntegrationWindowInputSchema
>;

/** One integration's health, read again after an explicit probe. */
export const OrganizationIntegrationHealthInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  hours: z.number().int().min(1).max(720).default(24),
});
export type OrganizationIntegrationHealthInput = z.infer<
  typeof OrganizationIntegrationHealthInputSchema
>;

export const OrganizationIntegrationUsageSchema = z.strictObject({
  hours: z.number().int().positive(),
  sampled: z.boolean(),
  totals: z.strictObject({
    calls: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    denied: z.number().int().nonnegative(),
    /** Calls the audit log could not attribute to an organization integration. */
    unattributed: z.number().int().nonnegative(),
  }),
  byIntegration: z.array(
    z.strictObject({
      integrationId: Id,
      name: z.string().nullable(),
      calls: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      denied: z.number().int().nonnegative(),
    }),
  ),
  byTool: z.array(
    z.strictObject({
      tool: z.string(),
      label: z.string().nullable(),
      calls: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      denied: z.number().int().nonnegative(),
    }),
  ),
  byAgent: z.array(
    z.strictObject({
      botId: Id,
      label: z.string().nullable(),
      calls: z.number().int().nonnegative(),
    }),
  ),
  /** Failure reasons as the tool gate recorded them, never a provider's raw error body. */
  errorCodes: z.array(
    z.strictObject({
      code: z.string(),
      count: z.number().int().nonnegative(),
    }),
  ),
});
export type OrganizationIntegrationUsage = z.infer<typeof OrganizationIntegrationUsageSchema>;

/** The integration's own slice of the organization's audit log. */
export const OrganizationIntegrationAuditInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  cursor: z.string().max(128).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type OrganizationIntegrationAuditInput = z.infer<
  typeof OrganizationIntegrationAuditInputSchema
>;

export const OrganizationIntegrationAuditPageSchema = AuditEventPageSchema;

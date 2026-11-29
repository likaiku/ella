import * as z from "zod";
import { Id } from "../ids.js";
import { McpRemoteEndpointSchema, McpServerHealthSchema } from "./mcp.js";

/** The transports an organization MCP server shares; stdio stays with its host. */
export const OrganizationIntegrationMcpTransportSchema = z.enum(["streamable_http", "sse"]);
export type OrganizationIntegrationMcpTransport = z.infer<
  typeof OrganizationIntegrationMcpTransportSchema
>;

export const OrganizationIntegrationMcpAssignmentSchema = z.strictObject({
  botId: Id,
  spaceId: Id,
  allowAllTools: z.boolean(),
  allowedTools: z.array(z.string()),
});
export type OrganizationIntegrationMcpAssignment = z.infer<
  typeof OrganizationIntegrationMcpAssignmentSchema
>;

export const OrganizationIntegrationMcpServerSchema = z.strictObject({
  id: Id,
  organizationId: Id,
  integrationId: Id,
  name: z.string().min(1).max(120),
  description: z.string(),
  transport: OrganizationIntegrationMcpTransportSchema,
  endpoint: z.string().url(),
  enabled: z.boolean(),
  revision: z.number().int().positive(),
  health: McpServerHealthSchema,
  assignments: z.array(OrganizationIntegrationMcpAssignmentSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OrganizationIntegrationMcpServer = z.infer<
  typeof OrganizationIntegrationMcpServerSchema
>;

export const OrganizationIntegrationMcpReferenceSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
});
export type OrganizationIntegrationMcpReference = z.infer<
  typeof OrganizationIntegrationMcpReferenceSchema
>;

export const ConfigureOrganizationIntegrationMcpServerInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  transport: OrganizationIntegrationMcpTransportSchema.default("streamable_http"),
  endpoint: McpRemoteEndpointSchema,
  enabled: z.boolean().default(true),
});
export type ConfigureOrganizationIntegrationMcpServerInput = z.infer<
  typeof ConfigureOrganizationIntegrationMcpServerInputSchema
>;

export const UpdateOrganizationIntegrationMcpServerInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  endpoint: McpRemoteEndpointSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateOrganizationIntegrationMcpServerInput = z.infer<
  typeof UpdateOrganizationIntegrationMcpServerInputSchema
>;

export const AssignOrganizationIntegrationMcpBotInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  botId: Id,
  allowAllTools: z.boolean().default(true),
  allowedTools: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
});
export type AssignOrganizationIntegrationMcpBotInput = z.infer<
  typeof AssignOrganizationIntegrationMcpBotInputSchema
>;

export const OrganizationIntegrationMcpBotReferenceSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  botId: Id,
});
export type OrganizationIntegrationMcpBotReference = z.infer<
  typeof OrganizationIntegrationMcpBotReferenceSchema
>;

import * as z from "zod";
import { Id } from "../ids.js";

export const OrganizationIntegrationKindSchema = z.enum(["managed", "mcp", "openapi", "graphql"]);
export type OrganizationIntegrationKind = z.infer<typeof OrganizationIntegrationKindSchema>;

export const OrganizationIntegrationStatusSchema = z.enum([
  "pending",
  "connected",
  "disabled",
  "error",
]);
export type OrganizationIntegrationStatus = z.infer<typeof OrganizationIntegrationStatusSchema>;

export const OrganizationIntegrationSafetyConfigSchema = z
  .strictObject({
    allowedHosts: z.array(z.string().trim().min(1).max(253)).max(100),
    allowPrivateEndpoints: z.boolean(),
  })
  .default({ allowedHosts: [], allowPrivateEndpoints: false });
export type OrganizationIntegrationSafetyConfig = z.infer<
  typeof OrganizationIntegrationSafetyConfigSchema
>;

export const OrganizationIntegrationResourceSchema = z.strictObject({
  id: Id,
  organizationId: Id,
  kind: OrganizationIntegrationKindSchema,
  catalogKey: z.string().min(1).max(128),
  providerIdentity: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(120),
  status: OrganizationIntegrationStatusSchema,
  configRevision: z.number().int().positive(),
  safetyConfig: OrganizationIntegrationSafetyConfigSchema,
  createdBy: Id,
  updatedBy: Id,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OrganizationIntegrationResource = z.infer<typeof OrganizationIntegrationResourceSchema>;

export const CreateOrganizationIntegrationInputSchema = z.strictObject({
  organizationId: Id,
  kind: OrganizationIntegrationKindSchema,
  catalogKey: z.string().trim().min(1).max(128),
  providerIdentity: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(120),
  safetyConfig: OrganizationIntegrationSafetyConfigSchema.optional(),
});
export type CreateOrganizationIntegrationInput = z.infer<
  typeof CreateOrganizationIntegrationInputSchema
>;

export const UpdateOrganizationIntegrationInputSchema = z.strictObject({
  organizationId: Id,
  id: Id,
  name: z.string().trim().min(1).max(120).optional(),
  status: z.enum(["pending", "connected", "error"]).optional(),
  safetyConfig: OrganizationIntegrationSafetyConfigSchema.optional(),
});
export type UpdateOrganizationIntegrationInput = z.infer<
  typeof UpdateOrganizationIntegrationInputSchema
>;

export const OrganizationIntegrationReferenceSchema = z.strictObject({
  organizationId: Id,
  id: Id,
});
export type OrganizationIntegrationReference = z.infer<
  typeof OrganizationIntegrationReferenceSchema
>;

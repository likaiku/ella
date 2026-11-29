import * as z from "zod";
import { Id } from "../ids.js";

export const OrganizationIntegrationPrincipalTypeSchema = z.enum([
  "role",
  "department",
  "member",
  "agent",
  "space",
]);
export type OrganizationIntegrationPrincipalType = z.infer<
  typeof OrganizationIntegrationPrincipalTypeSchema
>;

export const OrganizationIntegrationPermissionModeSchema = z.enum(["allow", "deny"]);
export type OrganizationIntegrationPermissionMode = z.infer<
  typeof OrganizationIntegrationPermissionModeSchema
>;

const ToolNameSchema = z.string().trim().min(1).max(200);

export const OrganizationIntegrationGrantSchema = z.strictObject({
  id: Id,
  organizationId: Id,
  integrationId: Id,
  principalType: OrganizationIntegrationPrincipalTypeSchema,
  principalId: Id,
  permissionMode: OrganizationIntegrationPermissionModeSchema,
  allowedTools: z.array(ToolNameSchema),
  deniedTools: z.array(ToolNameSchema),
  expiresAt: z.iso.datetime().nullable(),
  createdByUserId: Id,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OrganizationIntegrationGrant = z.infer<typeof OrganizationIntegrationGrantSchema>;

export const CreateOrganizationIntegrationGrantInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  principalType: OrganizationIntegrationPrincipalTypeSchema,
  principalId: Id,
  permissionMode: OrganizationIntegrationPermissionModeSchema.optional(),
  allowedTools: z.array(ToolNameSchema).max(200).optional(),
  deniedTools: z.array(ToolNameSchema).max(200).optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
});
export type CreateOrganizationIntegrationGrantInput = z.infer<
  typeof CreateOrganizationIntegrationGrantInputSchema
>;

export const UpdateOrganizationIntegrationGrantInputSchema = z
  .strictObject({
    organizationId: Id,
    integrationId: Id,
    grantId: Id,
    permissionMode: OrganizationIntegrationPermissionModeSchema.optional(),
    allowedTools: z.array(ToolNameSchema).max(200).optional(),
    deniedTools: z.array(ToolNameSchema).max(200).optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
  })
  .refine(
    (input) =>
      input.permissionMode !== undefined ||
      input.allowedTools !== undefined ||
      input.deniedTools !== undefined ||
      input.expiresAt !== undefined,
    { message: "A grant update is required" },
  );
export type UpdateOrganizationIntegrationGrantInput = z.infer<
  typeof UpdateOrganizationIntegrationGrantInputSchema
>;

export const OrganizationIntegrationGrantReferenceSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  grantId: Id,
});
export type OrganizationIntegrationGrantReference = z.infer<
  typeof OrganizationIntegrationGrantReferenceSchema
>;

export const OrganizationIntegrationGrantsReferenceSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
});
export type OrganizationIntegrationGrantsReference = z.infer<
  typeof OrganizationIntegrationGrantsReferenceSchema
>;

/** Evaluates the grants as the chosen principal, without changing anything. */
export const SimulateOrganizationIntegrationGrantInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  principalType: OrganizationIntegrationPrincipalTypeSchema,
  principalId: Id,
  toolName: z.string().trim().min(1).max(200).optional(),
});
export type SimulateOrganizationIntegrationGrantInput = z.infer<
  typeof SimulateOrganizationIntegrationGrantInputSchema
>;

export const OrganizationIntegrationGrantDecisionReasonSchema = z.enum([
  "allowed",
  "no_grant",
  "deny_grant",
  "tool_denied",
  "tool_not_allowed",
]);
export type OrganizationIntegrationGrantDecisionReason = z.infer<
  typeof OrganizationIntegrationGrantDecisionReasonSchema
>;

export const OrganizationIntegrationGrantDecisionSchema = z.strictObject({
  allowed: z.boolean(),
  reason: OrganizationIntegrationGrantDecisionReasonSchema,
  grantIds: z.array(Id),
  deniedBy: Id.nullable(),
});
export type OrganizationIntegrationGrantDecision = z.infer<
  typeof OrganizationIntegrationGrantDecisionSchema
>;

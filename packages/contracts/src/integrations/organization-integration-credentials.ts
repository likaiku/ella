import * as z from "zod";
import { Id } from "../ids.js";

export const OrganizationIntegrationCredentialTypeSchema = z.enum(["oauth", "api_key"]);
export type OrganizationIntegrationCredentialType = z.infer<
  typeof OrganizationIntegrationCredentialTypeSchema
>;

export const OrganizationIntegrationCredentialStatusSchema = z.enum([
  "pending",
  "active",
  "expired",
  "revoked",
  "error",
]);
export type OrganizationIntegrationCredentialStatus = z.infer<
  typeof OrganizationIntegrationCredentialStatusSchema
>;

/** Credential metadata only: the secret value never leaves the Secret Store. */
export const OrganizationIntegrationCredentialSchema = z.strictObject({
  id: Id,
  organizationId: Id,
  integrationId: Id,
  credentialType: OrganizationIntegrationCredentialTypeSchema,
  status: OrganizationIntegrationCredentialStatusSchema,
  version: z.number().int().nonnegative(),
  expiresAt: z.iso.datetime().nullable(),
  rotatedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OrganizationIntegrationCredential = z.infer<
  typeof OrganizationIntegrationCredentialSchema
>;

export const BeginOrganizationIntegrationCredentialInputSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  credentialType: OrganizationIntegrationCredentialTypeSchema,
});
export type BeginOrganizationIntegrationCredentialInput = z.infer<
  typeof BeginOrganizationIntegrationCredentialInputSchema
>;

const SecretInputShape = {
  organizationId: Id,
  integrationId: Id,
  credentialId: Id,
  secret: z.string().min(1).max(64_000),
  expiresAt: z.iso.datetime().nullable().optional(),
};

export const CompleteOrganizationIntegrationCredentialInputSchema =
  z.strictObject(SecretInputShape);
export type CompleteOrganizationIntegrationCredentialInput = z.infer<
  typeof CompleteOrganizationIntegrationCredentialInputSchema
>;

export const RotateOrganizationIntegrationCredentialInputSchema = z.strictObject(SecretInputShape);
export type RotateOrganizationIntegrationCredentialInput = z.infer<
  typeof RotateOrganizationIntegrationCredentialInputSchema
>;

export const OrganizationIntegrationCredentialReferenceSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
  credentialId: Id,
});
export type OrganizationIntegrationCredentialReference = z.infer<
  typeof OrganizationIntegrationCredentialReferenceSchema
>;

export const OrganizationIntegrationCredentialsReferenceSchema = z.strictObject({
  organizationId: Id,
  integrationId: Id,
});
export type OrganizationIntegrationCredentialsReference = z.infer<
  typeof OrganizationIntegrationCredentialsReferenceSchema
>;

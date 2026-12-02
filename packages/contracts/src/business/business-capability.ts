import * as z from "zod";
import { findSensitivePayloadKey } from "../text/sensitive-payload-key.js";
import { BusinessRiskLevelSchema } from "./business-risk.js";

export const BusinessCapabilityKindSchema = z.enum([
  "builtin_tool",
  "agent_skill",
  "mcp_server",
  "mcp_tool",
]);
export type BusinessCapabilityKind = z.infer<typeof BusinessCapabilityKindSchema>;

function rejectSecretKeys(value: unknown, context: z.RefinementCtx): void {
  const found = findSensitivePayloadKey(value);
  if (!found) return;
  context.addIssue({
    code: "custom",
    message: `Secret-shaped key is not allowed: ${found}`,
  });
}

/** Space-scoped capability entry derived from existing descriptors, not a registry row. */
export const BusinessCapabilityDescriptorSchema = z
  .strictObject({
    id: z.string().trim().min(1).max(200),
    kind: BusinessCapabilityKindSchema,
    name: z.string().trim().min(1).max(120),
    businessDomain: z.string().trim().max(80).optional(),
    inputSchemaRef: z.string().trim().max(200).optional(),
    outputSchemaRef: z.string().trim().max(200).optional(),
    riskLevel: BusinessRiskLevelSchema,
    requiredPermissions: z.array(z.string().trim().min(1).max(80)).max(16),
    hasSideEffects: z.boolean(),
    approvalRequired: z.boolean(),
    /** Spaces where this capability is available to the query scope. */
    spaceIds: z.array(z.string().trim().min(1).max(80)).max(64),
  })
  .superRefine(rejectSecretKeys);
export type BusinessCapabilityDescriptor = z.infer<typeof BusinessCapabilityDescriptorSchema>;

export const BusinessCapabilityCatalogSchema = z
  .strictObject({
    spaceId: z.string().trim().min(1).max(80),
    capabilities: z.array(BusinessCapabilityDescriptorSchema).max(512),
  })
  .superRefine(rejectSecretKeys);
export type BusinessCapabilityCatalog = z.infer<typeof BusinessCapabilityCatalogSchema>;

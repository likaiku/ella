import * as z from "zod";
import { Id } from "../ids.js";

export const OrganizationOffboardingResourceKindSchema = z.enum([
  "agent",
  "workflow",
  "integration",
  "connection",
]);
export type OrganizationOffboardingResourceKind = z.infer<
  typeof OrganizationOffboardingResourceKindSchema
>;

export const OrganizationOffboardingRelationSchema = z.enum(["owner", "creator"]);
export type OrganizationOffboardingRelation = z.infer<typeof OrganizationOffboardingRelationSchema>;

/**
 * One agent, workflow, organization integration, or connection the member owns or created.
 * Connection fields are the public account label only. No secret, token, or credential material.
 */
export const OrganizationOffboardingResourceSchema = z.strictObject({
  kind: OrganizationOffboardingResourceKindSchema,
  id: Id,
  name: z.string(),
  spaceId: Id.optional(),
  relation: OrganizationOffboardingRelationSchema,
  /**
   * True when this connection's stored status is still a live authorization bound to the member.
   * Other kinds are false: listing them does not transfer them.
   */
  reassignmentRequired: z.boolean(),
  status: z.string().optional(),
  connectorId: z.string().optional(),
  provider: z.string().optional(),
});
export type OrganizationOffboardingResource = z.infer<typeof OrganizationOffboardingResourceSchema>;

export const OrganizationMemberOffboardingInventorySchema = z.strictObject({
  organizationId: Id,
  userId: Id,
  resources: z.array(OrganizationOffboardingResourceSchema),
});
export type OrganizationMemberOffboardingInventory = z.infer<
  typeof OrganizationMemberOffboardingInventorySchema
>;

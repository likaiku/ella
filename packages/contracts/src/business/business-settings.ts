import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "../ids.js";
import { BusinessApprovalModesSchema } from "./business-approval-policy.js";
import { BusinessProfileV1Schema } from "./business-profile.js";

export const BusinessProfileVersionStatusSchema = z.enum(["DRAFT", "PUBLISHED", "RETIRED"]);
export type BusinessProfileVersionStatus = z.infer<typeof BusinessProfileVersionStatusSchema>;

export const BusinessProfileSummarySchema = z.strictObject({
  versionNumber: z.number().int().positive(),
  status: BusinessProfileVersionStatusSchema,
  profile: BusinessProfileV1Schema,
});
export type BusinessProfileSummary = z.infer<typeof BusinessProfileSummarySchema>;

/** What a bot's business settings screen reads. Capabilities arrive as labels, never raw ids. */
export const BusinessBotSettingsSchema = z.strictObject({
  profile: BusinessProfileSummarySchema.nullable(),
  approvalModes: BusinessApprovalModesSchema,
  capabilities: z.array(z.string().trim().min(1).max(80)).max(64),
  unavailableActions: z.array(z.string().trim().min(1).max(80)).max(32),
  canEditProfile: z.boolean(),
  canEditPolicy: z.boolean(),
  canReadMetrics: z.boolean(),
});
export type BusinessBotSettings = z.infer<typeof BusinessBotSettingsSchema>;

const BotInputSchema = z.strictObject({ botId: Id });

export const businessSettingsRpc = {
  settings: {
    get: oc.input(BotInputSchema).output(BusinessBotSettingsSchema),
    saveProfile: oc
      .input(BotInputSchema.extend({ profile: BusinessProfileV1Schema }))
      .output(BusinessBotSettingsSchema),
    saveApprovalModes: oc
      .input(z.strictObject({ approvalModes: BusinessApprovalModesSchema }))
      .output(BusinessApprovalModesSchema),
  },
};

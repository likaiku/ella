import * as z from "zod";
import { findSensitivePayloadKey } from "../text/sensitive-payload-key.js";

export const BUSINESS_PROFILE_LIMITS = {
  maxItems: 20,
  maxText: 280,
  maxName: 120,
  maxPolicyText: 40,
} as const;

const text = z.string().trim().min(1).max(BUSINESS_PROFILE_LIMITS.maxText);
const list = z.array(text).max(BUSINESS_PROFILE_LIMITS.maxItems);

/**
 * A business profile is descriptive configuration. `escalationRules.condition` is text for
 * people to read. Nothing in this schema evaluates it.
 */
export const BusinessProfileV1Schema = z
  .strictObject({
    schemaVersion: z.literal(1),
    businessDomain: z.string().trim().min(1).max(BUSINESS_PROFILE_LIMITS.maxName),
    role: z.string().trim().min(1).max(BUSINESS_PROFILE_LIMITS.maxName),
    objectives: list,
    responsibilities: list,
    constraints: list,
    escalationRules: z
      .array(
        z.strictObject({
          condition: text,
          target: z.enum(["HUMAN", "WORKFLOW", "SUPERVISOR"]),
        }),
      )
      .max(BUSINESS_PROFILE_LIMITS.maxItems),
    responsePolicy: z.strictObject({
      language: z.string().trim().min(1).max(BUSINESS_PROFILE_LIMITS.maxPolicyText).optional(),
      tone: z.string().trim().min(1).max(BUSINESS_PROFILE_LIMITS.maxPolicyText).optional(),
      requireSources: z.boolean().optional(),
    }),
  })
  .superRefine((value, context) => {
    const found = findSensitivePayloadKey(value);
    if (!found) return;
    context.addIssue({
      code: "custom",
      message: `Secret-shaped key is not allowed: ${found}`,
    });
  });

export type BusinessProfileV1 = z.infer<typeof BusinessProfileV1Schema>;
export type BusinessEscalationTarget = BusinessProfileV1["escalationRules"][number]["target"];

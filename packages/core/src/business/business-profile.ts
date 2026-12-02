import type { BusinessProfileV1 } from "@ella/contracts";
import { BusinessProfileV1Schema } from "@ella/contracts";
import { ClientError } from "../primitives/client-error.js";

export class BusinessProfileError extends ClientError {
  constructor(message: string) {
    super("BAD_REQUEST", message, "business_profile_invalid");
    this.name = "BusinessProfileError";
  }
}

/** Parses a business profile. Escalation conditions stay text; this function does not run them. */
export function parseBusinessProfile(input: unknown): BusinessProfileV1 {
  const parsed = BusinessProfileV1Schema.safeParse(input);
  if (!parsed.success) {
    throw new BusinessProfileError(
      parsed.error.issues[0]?.message ?? "Business profile is invalid.",
    );
  }
  return parsed.data;
}

/** The digest input. Optional response-policy fields that were omitted stay omitted. */
export function canonicalBusinessProfile(profile: BusinessProfileV1): BusinessProfileV1 {
  const responsePolicy: BusinessProfileV1["responsePolicy"] = {};
  if (profile.responsePolicy.language !== undefined) {
    responsePolicy.language = profile.responsePolicy.language;
  }
  if (profile.responsePolicy.tone !== undefined) responsePolicy.tone = profile.responsePolicy.tone;
  if (profile.responsePolicy.requireSources !== undefined) {
    responsePolicy.requireSources = profile.responsePolicy.requireSources;
  }
  return {
    schemaVersion: 1,
    businessDomain: profile.businessDomain,
    role: profile.role,
    objectives: [...profile.objectives],
    responsibilities: [...profile.responsibilities],
    constraints: [...profile.constraints],
    escalationRules: profile.escalationRules.map((rule) => ({
      condition: rule.condition,
      target: rule.target,
    })),
    responsePolicy,
  };
}

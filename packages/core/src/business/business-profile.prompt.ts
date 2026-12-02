import type { BusinessProfileV1 } from "@ella/contracts";

/** Stable instructions for one profile. The same profile always renders the same text. */
export function renderBusinessProfilePrompt(profile: BusinessProfileV1): string {
  const lines = [
    `Business domain: ${profile.businessDomain}`,
    `Role: ${profile.role}`,
    "Objectives:",
    ...profile.objectives.map((item) => `- ${item}`),
    "Responsibilities:",
    ...profile.responsibilities.map((item) => `- ${item}`),
    "Constraints:",
    ...profile.constraints.map((item) => `- ${item}`),
    "Escalation:",
    ...profile.escalationRules.map(
      (rule) => `- When ${rule.condition}, escalate to ${rule.target}.`,
    ),
  ];
  if (profile.responsePolicy.language) lines.push(`Language: ${profile.responsePolicy.language}`);
  if (profile.responsePolicy.tone) lines.push(`Tone: ${profile.responsePolicy.tone}`);
  if (profile.responsePolicy.requireSources) lines.push("Cite sources.");
  return lines.join("\n");
}

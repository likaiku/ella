import type { ToolEffect, ToolRisk } from "@ella/adapter-kit";
import type { BusinessRiskLevel } from "@ella/contracts";

const READ_ONLY_EFFECTS = new Set<ToolEffect>(["none", "read", "external_read"]);

const TIERED_WRITE_EFFECTS = new Set<ToolEffect>([
  "state_change",
  "external_write",
  "workspace_write",
  "memory_write",
  "delegation",
  "secret_access",
  "computer_control",
  "system_config",
]);

/**
 * Business risk comes only from the manifest's effect and technical risk.
 * A profile, a prompt, or model output cannot change it. Effects with no row fail closed.
 */
export function businessRiskFor(manifest: {
  effect: ToolEffect;
  risk: ToolRisk;
}): BusinessRiskLevel {
  const { effect, risk } = manifest;
  if (effect === "payment") return "FINANCIAL";
  if (effect === "message_send") return "EXTERNAL_COMMUNICATION";
  if (effect === "unknown") return "HIGH_RISK_WRITE";
  if (READ_ONLY_EFFECTS.has(effect)) return "READ_ONLY";
  if (TIERED_WRITE_EFFECTS.has(effect)) {
    return risk === "L3" || risk === "L4" ? "HIGH_RISK_WRITE" : "LOW_RISK_WRITE";
  }
  return "HIGH_RISK_WRITE";
}

/** Default approval requirement. A later policy table may override this. It does not grant access. */
export function approvalRequiredFor(risk: BusinessRiskLevel): boolean {
  return risk !== "READ_ONLY" && risk !== "LOW_RISK_WRITE";
}

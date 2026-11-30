import { createHash } from "node:crypto";
import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { stableJsonValue } from "./approval-effect-key.js";

export function canonicalAgentConfigJson(config: AgentBehaviorConfigV1): string {
  return stableJsonValue(config);
}

export function agentConfigDigest(config: AgentBehaviorConfigV1): string {
  return createHash("sha256").update(canonicalAgentConfigJson(config)).digest("hex");
}

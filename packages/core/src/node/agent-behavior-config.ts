import { createHash } from "node:crypto";
import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { canonicalizeAgentBehaviorConfig } from "@ella/contracts";
import { stableJsonValue } from "./approval-effect-key.js";

export function agentBehaviorConfigCanonicalJson(config: AgentBehaviorConfigV1): string {
  return stableJsonValue(canonicalizeAgentBehaviorConfig(config));
}

export function agentBehaviorConfigDigest(config: AgentBehaviorConfigV1): string {
  const digest = createHash("sha256")
    .update(agentBehaviorConfigCanonicalJson(config))
    .digest("hex");
  return `sha256:${digest}`;
}

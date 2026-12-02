import { createHash } from "node:crypto";
import type { WorkflowDefinitionV1 } from "@ella/contracts";
import { canonicalizeWorkflowDefinition } from "@ella/contracts";
import { stableJsonValue } from "./approval-effect-key.js";

export function workflowDefinitionCanonicalJson(definition: WorkflowDefinitionV1): string {
  return stableJsonValue(canonicalizeWorkflowDefinition(definition));
}

export function workflowDefinitionDigest(definition: WorkflowDefinitionV1): string {
  const digest = createHash("sha256")
    .update(workflowDefinitionCanonicalJson(definition))
    .digest("hex");
  return `sha256:${digest}`;
}

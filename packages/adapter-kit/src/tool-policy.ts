import type { ActionApprovalRule, ApprovalMode } from "@ella/contracts";
import { z } from "zod";
import type { ToolManifest } from "./tool-manifest.js";

export const RUN_TOOL_POLICY_VERSION = 1;

export const RunToolPolicySnapshotSchema = z.strictObject({
  policyVersion: z.literal(RUN_TOOL_POLICY_VERSION),
  actorUserId: z.string().min(1),
  botId: z.string().min(1),
  approvalMode: z.enum(["never", "auto", "ask"]),
  rules: z.array(
    z.strictObject({
      id: z.string().min(1),
      effect: z.enum(["always_allow", "require_approval", "deny"]),
      matchKind: z.enum(["tool", "connector", "category", "site"]),
      matchValue: z.string().min(1),
      createdAt: z.string().min(1),
    }),
  ),
  capturedAt: z.string().datetime(),
});

export type RunToolPolicySnapshot = z.infer<typeof RunToolPolicySnapshotSchema>;
export type RunToolPolicyApprovalMode = ApprovalMode;
export type RunToolPolicyRule = ActionApprovalRule;

export interface ToolPolicyRequest {
  toolName: string;
  manifestVersion: number;
  provenance: ToolManifest["provenance"];
  risk: ToolManifest["risk"];
  effect: ToolManifest["effect"];
  destinations: ToolManifest["destinations"];
  destinationAlternatives?: ToolManifest["destinationAlternatives"];
  args: Readonly<Record<string, unknown>>;
  route?: {
    connectorId?: string;
    resourceId?: string;
    resourceRevision?: string | number;
    connectionId?: string;
    toolName?: string;
  };
  connectorKind?: string;
  site?: string;
  control?: "ask_user" | "request_takeover" | "find_tool" | "catalog_read";
}

export interface ToolApprovalRequestBinding {
  actorUserId: string;
  botId: string;
  toolName: string;
  manifestVersion: number;
  requestedToolName: string;
  requestedManifestVersion: number;
  requestHash: string;
  destination: string;
}

export interface ToolPolicyDecision {
  decision: "allow" | "ask" | "deny";
  reasonCode:
    | "side_effect_free_control"
    | "risk_allowed"
    | "approval_rule"
    | "risk_requires_approval"
    | "unknown_effect"
    | "destination_missing";
  policyVersion: number;
  destination: string;
}

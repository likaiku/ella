import type { ConnectorTool, ToolEffect, ToolManifest, ToolRisk } from "@ella/adapter-kit";
import { ToolManifestSchema } from "@ella/adapter-kit";
import type { BusinessRiskLevel } from "@ella/contracts";
import { businessRiskFor } from "./business-risk.js";

const CAPABILITY_NAME = /^workflow:([^@\s]+)@([1-9]\d*)$/;
const MAX_TOOL_NAME_LENGTH = 200;

/**
 * Severity order for the trigger. A workflow's risk is the highest TOOL node,
 * computed from that tool's manifest. An unknown tool fails closed.
 */
const RISK_RANK: Record<BusinessRiskLevel, number> = {
  READ_ONLY: 0,
  LOW_RISK_WRITE: 1,
  HIGH_RISK_WRITE: 2,
  EXTERNAL_COMMUNICATION: 3,
  FINANCIAL: 4,
};

const TRIGGER_MANIFEST: Record<BusinessRiskLevel, { effect: ToolEffect; risk: ToolRisk }> = {
  READ_ONLY: { effect: "read", risk: "L0" },
  LOW_RISK_WRITE: { effect: "state_change", risk: "L1" },
  HIGH_RISK_WRITE: { effect: "state_change", risk: "L3" },
  EXTERNAL_COMMUNICATION: { effect: "message_send", risk: "L3" },
  FINANCIAL: { effect: "payment", risk: "L4" },
};

export function businessWorkflowCapabilityId(definitionId: string, versionNumber: number): string {
  return `workflow:${definitionId}@${versionNumber}`;
}

export function parseBusinessWorkflowToolName(
  name: string,
): { definitionId: string; versionNumber: number } | null {
  if (name.length > MAX_TOOL_NAME_LENGTH) return null;
  const match = CAPABILITY_NAME.exec(name);
  if (!match?.[1] || !match[2]) return null;
  const versionNumber = Number(match[2]);
  if (!Number.isSafeInteger(versionNumber)) return null;
  return { definitionId: match[1], versionNumber };
}

export function isBusinessWorkflowToolName(name: string): boolean {
  return parseBusinessWorkflowToolName(name) !== null;
}

type ToolNode = { type: string; config?: { toolName?: unknown } | Record<string, unknown> };

/** Highest business risk among TOOL nodes. No tool node, or an unknown tool, fails closed. */
export function workflowTriggerBusinessRisk(
  definition: { nodes: readonly ToolNode[] },
  manifests: ReadonlyMap<string, { effect: ToolEffect; risk: ToolRisk }>,
): BusinessRiskLevel {
  const toolNodes = definition.nodes.filter((node) => node.type.toLowerCase() === "tool");
  if (toolNodes.length === 0) return "HIGH_RISK_WRITE";
  let highest: BusinessRiskLevel = "READ_ONLY";
  for (const node of toolNodes) {
    const toolName = typeof node.config?.toolName === "string" ? node.config.toolName : "";
    const manifest = manifests.get(toolName);
    const level = manifest ? businessRiskFor(manifest) : "HIGH_RISK_WRITE";
    if (RISK_RANK[level] > RISK_RANK[highest]) highest = level;
  }
  return highest;
}

export function businessWorkflowConnectorTool(input: {
  definitionId: string;
  versionNumber: number;
  versionId: string;
  workflowName: string;
  risk: BusinessRiskLevel;
  inputSchema?: Record<string, unknown>;
}): ConnectorTool {
  const name = businessWorkflowCapabilityId(input.definitionId, input.versionNumber);
  const boundary = TRIGGER_MANIFEST[input.risk];
  const manifest: ToolManifest = ToolManifestSchema.parse({
    manifestVersion: 1,
    provenance: { source: "builtin", id: name },
    effect: boundary.effect,
    risk: boundary.risk,
    destinations: [{ kind: "internal", id: input.versionId }],
    secretRequirements: [],
    sandboxRequirements: [],
  });
  const label = input.workflowName.trim().replace(/\s+/g, " ").slice(0, 80);
  return {
    name,
    description: label
      ? `Start the published workflow ${label}. Arguments are its input.`
      : "Start this published workflow. Arguments are its input.",
    inputSchema: input.inputSchema ?? {
      type: "object",
      additionalProperties: true,
    },
    manifest,
    ...(input.risk === "READ_ONLY" ? { readOnly: true } : {}),
  };
}

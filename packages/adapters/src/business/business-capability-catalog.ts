import type { ToolEffect, ToolManifest } from "@ella/adapter-kit";
import type { BusinessCapabilityCatalog, BusinessCapabilityDescriptor } from "@ella/contracts";
import { BusinessCapabilityCatalogSchema } from "@ella/contracts";
import { approvalRequiredFor, businessRiskFor } from "./business-risk.js";

const readOnlyManifest = { effect: "read", risk: "L0" } as const;

export type BusinessCapabilityCatalogSource = {
  spaceId: string;
  builtinTools: Array<{ id: string; name: string; manifest: ToolManifest }>;
  agentSkills: Array<{
    id: string;
    name: string;
    spaceIds: string[];
    businessDomain?: string;
    permitted: boolean;
  }>;
  mcpServers: Array<{
    id: string;
    name: string;
    spaceIds: string[];
    enabled: boolean;
    permitted: boolean;
    tools: Array<{ id: string; name: string; manifest: ToolManifest }>;
  }>;
};

function hasSideEffects(effect: ToolEffect): boolean {
  return effect !== "none" && effect !== "read" && effect !== "external_read";
}

function descriptorFromManifest(input: {
  id: string;
  kind: BusinessCapabilityDescriptor["kind"];
  name: string;
  manifest: Pick<ToolManifest, "effect" | "risk">;
  spaceIds: string[];
  businessDomain?: string;
  requiredPermissions?: string[];
}): BusinessCapabilityDescriptor {
  const riskLevel = businessRiskFor(input.manifest);
  return {
    id: input.id,
    kind: input.kind,
    name: input.name,
    businessDomain: input.businessDomain,
    inputSchemaRef: undefined,
    outputSchemaRef: undefined,
    riskLevel,
    requiredPermissions: input.requiredPermissions ?? [],
    hasSideEffects: hasSideEffects(input.manifest.effect),
    approvalRequired: approvalRequiredFor(riskLevel),
    spaceIds: input.spaceIds,
  };
}

function inScope(spaceId: string, spaceIds: string[]): boolean {
  return spaceIds.includes(spaceId);
}

export function buildBusinessCapabilityCatalog(
  source: BusinessCapabilityCatalogSource,
): BusinessCapabilityCatalog {
  const capabilities: BusinessCapabilityDescriptor[] = [];

  for (const tool of source.builtinTools) {
    capabilities.push(
      descriptorFromManifest({
        id: tool.id,
        kind: "builtin_tool",
        name: tool.name,
        manifest: tool.manifest,
        spaceIds: [source.spaceId],
      }),
    );
  }

  for (const skill of source.agentSkills) {
    if (!skill.permitted || !inScope(source.spaceId, skill.spaceIds)) continue;
    const manifest = readOnlyManifest;
    capabilities.push(
      descriptorFromManifest({
        id: skill.id,
        kind: "agent_skill",
        name: skill.name,
        manifest,
        spaceIds: skill.spaceIds.filter((id) => id === source.spaceId),
        businessDomain: skill.businessDomain,
        requiredPermissions: ["agent_skills:read"],
      }),
    );
  }

  for (const server of source.mcpServers) {
    if (!server.enabled || !server.permitted || !inScope(source.spaceId, server.spaceIds)) continue;
    const scopedSpaces = server.spaceIds.filter((id) => id === source.spaceId);
    capabilities.push(
      descriptorFromManifest({
        id: server.id,
        kind: "mcp_server",
        name: server.name,
        manifest: readOnlyManifest,
        spaceIds: scopedSpaces,
        requiredPermissions: ["mcp_servers:read"],
      }),
    );
    for (const tool of server.tools) {
      capabilities.push(
        descriptorFromManifest({
          id: tool.id,
          kind: "mcp_tool",
          name: tool.name,
          manifest: tool.manifest,
          spaceIds: scopedSpaces,
          requiredPermissions: ["mcp_servers:use"],
        }),
      );
    }
  }

  capabilities.sort(
    (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
  );

  return BusinessCapabilityCatalogSchema.parse({
    spaceId: source.spaceId,
    capabilities,
  });
}

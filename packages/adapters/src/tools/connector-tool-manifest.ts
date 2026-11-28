import type { ToolManifest } from "@ella/adapter-kit";
import { ToolManifestSchema } from "@ella/adapter-kit";

type Provenance = ToolManifest["provenance"];

function unknownManifest(provenance: Provenance): ToolManifest {
  return ToolManifestSchema.parse({
    manifestVersion: 1,
    provenance,
    risk: "L4",
    effect: "unknown",
    destinations: [],
    secretRequirements: [],
    sandboxRequirements: [],
  });
}

export function mcpToolManifest(
  serverId: string,
  toolName: string,
  annotations: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
  } = {},
): ToolManifest {
  return unknownManifest({ source: "mcp", serverId, toolName, annotations });
}

export function openapiToolManifest(
  connectorId: string,
  operationId: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS",
  path: string,
  declaredReadOnly = false,
): ToolManifest {
  const provenance = { source: "openapi", connectorId, operationId, method, path } as const;
  if (method !== "GET" || !declaredReadOnly) return unknownManifest(provenance);
  return ToolManifestSchema.parse({
    manifestVersion: 1,
    provenance,
    risk: "L2",
    effect: "external_read",
    destinations: [{ kind: "external_service", service: "external-api", id: connectorId }],
    secretRequirements: [{ kind: "connection", name: connectorId }],
    sandboxRequirements: [{ kind: "network", access: "read" }],
  });
}

export function graphqlToolManifest(
  connectorId: string,
  operationName: string,
  operationType: "query" | "mutation",
  declaredReadOnly = false,
): ToolManifest {
  const provenance = { source: "graphql", connectorId, operationName, operationType } as const;
  if (operationType !== "query" || !declaredReadOnly) return unknownManifest(provenance);
  return ToolManifestSchema.parse({
    manifestVersion: 1,
    provenance,
    risk: "L2",
    effect: "external_read",
    destinations: [{ kind: "external_service", service: "external-api", id: connectorId }],
    secretRequirements: [{ kind: "connection", name: connectorId }],
    sandboxRequirements: [{ kind: "network", access: "read" }],
  });
}

export function integrationToolManifest(integrationId: string, toolName: string): ToolManifest {
  return unknownManifest({ source: "integration", integrationId, toolName });
}

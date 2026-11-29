/**
 * An organization MCP server's agent tools are named `mcp__org-<integrationId>__<tool>`: the slug
 * configured with the server, not a value the model can invent. The console reads usage back by
 * the same name, so the pattern lives here instead of in each reader.
 */
export function organizationIntegrationToolSlug(integrationId: string): string {
  return `org-${integrationId}`;
}

export function organizationIntegrationToolPrefix(integrationId: string): string {
  return `mcp__${organizationIntegrationToolSlug(integrationId)}__`;
}

export function organizationIntegrationIdForTool(toolName: string): string | undefined {
  const match = /^mcp__org-([^_]+)__/.exec(toolName);
  return match?.[1];
}

/** The server's own tool name, which is what a grant's allow and deny lists name. */
export function organizationIntegrationToolName(toolName: string): string | undefined {
  return /^mcp__org-[^_]+__(.+)$/.exec(toolName)?.[1];
}

import type { OrganizationIntegrationStatus } from "@ella/contracts";

const allowed: Record<OrganizationIntegrationStatus, OrganizationIntegrationStatus[]> = {
  pending: ["connected", "disabled", "error"],
  connected: ["disabled", "error"],
  disabled: ["pending"],
  error: ["pending", "disabled"],
};

export function canTransitionOrganizationIntegration(
  from: OrganizationIntegrationStatus,
  to: OrganizationIntegrationStatus,
): boolean {
  return from !== to && allowed[from].includes(to);
}

/**
 * Whether a kind of organization integration can run through an agent today. Only a shared MCP
 * server is supported; another kind is refused rather than quietly falling back to a personal
 * connection, and the console will not publish one.
 */
export function organizationIntegrationExecutionSupported(kind: string): boolean {
  return kind === "mcp";
}

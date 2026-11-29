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

import type { OrganizationIntegrationCredentialStatus } from "@ella/contracts";

const allowed: Record<
  OrganizationIntegrationCredentialStatus,
  OrganizationIntegrationCredentialStatus[]
> = {
  pending: ["active", "revoked", "error"],
  active: ["expired", "revoked", "error"],
  expired: ["active", "revoked"],
  error: ["active", "pending", "revoked"],
  revoked: ["pending"],
};

export function canTransitionOrganizationIntegrationCredential(
  from: OrganizationIntegrationCredentialStatus,
  to: OrganizationIntegrationCredentialStatus,
): boolean {
  return from !== to && allowed[from].includes(to);
}

/** An active credential past its expiry reads as expired without a background write. */
export function effectiveOrganizationIntegrationCredentialStatus(
  status: OrganizationIntegrationCredentialStatus,
  expiresAt: Date | null,
  now: Date = new Date(),
): OrganizationIntegrationCredentialStatus {
  return status === "active" && expiresAt !== null && expiresAt.getTime() <= now.getTime()
    ? "expired"
    : status;
}

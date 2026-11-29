import type {
  OrganizationIntegrationCredential,
  OrganizationIntegrationResource,
} from "@ella/contracts";
import { queryOptions } from "@tanstack/react-query";
import { rpc } from "../query/rpc";

/** Every console read is keyed under its organization, after the user. */
export function organizationIntegrationsKey(userId: string | null, organizationId: string) {
  return [`user:${userId ?? ""}`, "organizations", organizationId, "integrations"] as const;
}

export function organizationIntegrationsQuery(userId: string | null, organizationId: string) {
  return queryOptions({
    queryKey: organizationIntegrationsKey(userId, organizationId),
    queryFn: () => rpc.organizations.integrations.list({ organizationId }),
  });
}

export function organizationIntegrationOverviewQuery(
  userId: string | null,
  organizationId: string,
) {
  return queryOptions({
    queryKey: [...organizationIntegrationsKey(userId, organizationId), "overview"],
    queryFn: () => rpc.organizations.integrations.overview({ organizationId, hours: 24 }),
  });
}

export function organizationIntegrationQuery(
  userId: string | null,
  organizationId: string,
  id: string,
) {
  return queryOptions({
    queryKey: [...organizationIntegrationsKey(userId, organizationId), id],
    queryFn: () => rpc.organizations.integrations.get({ organizationId, id }),
  });
}

/** Probing is an action, so the read only refreshes what the last check found. */
export function organizationIntegrationHealthQuery(
  userId: string | null,
  organizationId: string,
  id: string,
) {
  return queryOptions({
    queryKey: [...organizationIntegrationsKey(userId, organizationId), id, "health"],
    queryFn: async () => {
      const health = await rpc.organizations.integrations.health({ organizationId, hours: 24 });
      return health.find((entry) => entry.integrationId === id) ?? null;
    },
  });
}

export function organizationIntegrationUsageQuery(userId: string | null, organizationId: string) {
  return queryOptions({
    queryKey: [...organizationIntegrationsKey(userId, organizationId), "usage"],
    queryFn: () => rpc.organizations.integrations.usage({ organizationId, hours: 24 }),
  });
}

export function organizationIntegrationAuditQuery(
  userId: string | null,
  organizationId: string,
  id: string,
) {
  return queryOptions({
    queryKey: [...organizationIntegrationsKey(userId, organizationId), id, "audit"],
    queryFn: () =>
      rpc.organizations.integrations.audit({ organizationId, integrationId: id, limit: 10 }),
  });
}

/** Whether the console offers Publish: a credential is in place and it is not published yet. */
export function canPublish(
  integration: OrganizationIntegrationResource,
  credentials: OrganizationIntegrationCredential[],
): boolean {
  return (
    integration.status !== "connected" &&
    integration.status !== "disabled" &&
    credentials.some((credential) => credential.status === "active")
  );
}

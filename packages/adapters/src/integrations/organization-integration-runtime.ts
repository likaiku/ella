import type { PrismaClient } from "@ella/db";
import { resolveOrganizationIntegrationGrantForSubject } from "@ella/db";

type OrganizationIntegrationDb = Pick<PrismaClient, "organizationIntegrationResource"> &
  Parameters<typeof resolveOrganizationIntegrationGrantForSubject>[0];

export type OrganizationIntegrationDenial =
  | "integration_unavailable"
  | "integration_grant_denied"
  | "provider_organization_unsupported";

export type OrganizationIntegrationToolDecision =
  | { allowed: true; integrationId?: string }
  | { allowed: false; reasonCode: OrganizationIntegrationDenial; integrationId: string };

/**
 * An organization MCP server's agent tools are named `mcp__org-<integrationId>__<tool>`:
 * the slug configured with the server, not a value the model can invent.
 */
export function organizationIntegrationIdForTool(toolName: string): string | undefined {
  const match = /^mcp__org-([^_]+)__/.exec(toolName);
  return match?.[1];
}

/** The server's own tool name, which is what a grant's allow and deny lists name. */
export function organizationIntegrationToolName(toolName: string): string | undefined {
  return /^mcp__org-[^_]+__(.+)$/.exec(toolName)?.[1];
}

/** Providers that can execute an organization-owned connection today, by integration kind. */
export function organizationSharingForKind(kind: string): "supported" | "refused" {
  return kind === "mcp" ? "supported" : "refused";
}

/**
 * Whether this run's agent may execute an organization integration's tool. A tool that does
 * not name an integration is not this check's business and is allowed here; the caller's own
 * V3 authorization still governs it.
 *
 * The decision is read on every call: a revoked grant, a disabled integration or a credential
 * that is no longer active takes effect on the next tool call, before any effect is claimed.
 */
export async function authorizeOrganizationIntegrationTool(
  prisma: OrganizationIntegrationDb,
  input: {
    toolName: string;
    organizationId: string;
    spaceId: string;
    userId: string;
    botId?: string;
  },
): Promise<OrganizationIntegrationToolDecision> {
  const integrationId = organizationIntegrationIdForTool(input.toolName);
  if (!integrationId) return { allowed: true };
  const integration = await prisma.organizationIntegrationResource.findFirst({
    where: { id: integrationId, organizationId: input.organizationId },
    select: { kind: true, status: true },
  });
  if (!integration) return { allowed: false, reasonCode: "integration_unavailable", integrationId };
  if (integration.status !== "connected")
    return { allowed: false, reasonCode: "integration_unavailable", integrationId };
  if (organizationSharingForKind(integration.kind) === "refused")
    return {
      allowed: false,
      reasonCode: "provider_organization_unsupported",
      integrationId,
    };
  const grant = await resolveOrganizationIntegrationGrantForSubject(prisma, {
    organizationId: input.organizationId,
    integrationId,
    userId: input.userId,
    spaceId: input.spaceId,
    ...(input.botId ? { agentId: input.botId } : {}),
    // A grant names the server's own tool, which is what the model-facing name carries after its slug.
    toolName: organizationIntegrationToolName(input.toolName) ?? input.toolName,
  });
  return grant.allowed
    ? { allowed: true, integrationId }
    : { allowed: false, reasonCode: "integration_grant_denied", integrationId };
}

import type { OrganizationIntegrationRelease } from "@ella/core";
import {
  organizationIntegrationExecutionSupported,
  organizationIntegrationIdForTool,
  organizationIntegrationModeFor,
  organizationIntegrationToolName,
} from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { resolveOrganizationIntegrationGrantForSubject } from "@ella/db";
import { getLogger } from "@ella/logging";

type OrganizationIntegrationDb = Pick<PrismaClient, "organizationIntegrationResource"> &
  Parameters<typeof resolveOrganizationIntegrationGrantForSubject>[0];

export type OrganizationIntegrationDenial =
  | "integration_hub_off"
  | "integration_unavailable"
  | "integration_grant_denied"
  | "provider_organization_unsupported";

export type OrganizationIntegrationToolDecision =
  | { allowed: true; integrationId?: string }
  | { allowed: false; reasonCode: OrganizationIntegrationDenial; integrationId: string };

/** Providers that can execute an organization-owned connection today, by integration kind. */
export function organizationSharingForKind(kind: string): "supported" | "refused" {
  return organizationIntegrationExecutionSupported(kind) ? "supported" : "refused";
}

/**
 * Whether one tool call may use an organization integration. The tool name is the only thing
 * that says so; a tool that names no integration is left to V3 and never reads this data.
 *
 * V3 authorization still governs it.
 *
 * The decision is read on every call: a revoked grant, a disabled integration or a credential
 * that is no longer active takes effect on the next tool call, before any effect is claimed.
 * The deployment's switch decides first: `off` refuses without reading anything, `gray` does
 * so for organizations it does not name, and `shadow` records what enforcement would decide
 * and lets V3 govern as it did before the hub.
 */
export async function authorizeOrganizationIntegrationTool(
  prisma: OrganizationIntegrationDb,
  input: {
    toolName: string;
    organizationId: string;
    spaceId: string;
    userId: string;
    botId?: string;
    release?: OrganizationIntegrationRelease;
  },
): Promise<OrganizationIntegrationToolDecision> {
  const integrationId = organizationIntegrationIdForTool(input.toolName);
  if (!integrationId) return { allowed: true };
  const mode = organizationIntegrationModeFor(input.release, input.organizationId);
  if (mode === "off") return { allowed: false, reasonCode: "integration_hub_off", integrationId };
  const decision = await decide(prisma, input, integrationId);
  if (mode !== "shadow") return decision;
  // Shadow is read-only: the answer is kept for the operator and never becomes the outcome.
  getLogger().info("organization integration shadow decision", {
    organizationId: input.organizationId,
    spaceId: input.spaceId,
    integrationId,
    toolName: input.toolName,
    wouldAllow: decision.allowed,
    reasonCode: decision.allowed ? null : decision.reasonCode,
  });
  return { allowed: true, integrationId };
}

async function decide(
  prisma: OrganizationIntegrationDb,
  input: {
    toolName: string;
    organizationId: string;
    spaceId: string;
    userId: string;
    botId?: string;
  },
  integrationId: string,
): Promise<OrganizationIntegrationToolDecision> {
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

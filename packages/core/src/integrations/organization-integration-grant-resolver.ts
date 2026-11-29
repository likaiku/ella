import type {
  OrganizationIntegrationGrantDecision,
  OrganizationIntegrationPermissionMode,
  OrganizationIntegrationPrincipalType,
} from "@ella/contracts";

export interface OrganizationIntegrationGrantCandidate {
  id: string;
  organizationId: string;
  integrationId: string;
  principalType: OrganizationIntegrationPrincipalType;
  principalId: string;
  permissionMode: OrganizationIntegrationPermissionMode;
  allowedTools: readonly string[];
  deniedTools: readonly string[];
  expiresAt: Date | string | null;
}

export interface OrganizationIntegrationGrantSubject {
  userId: string;
  organizationId: string;
  spaceId: string;
  roleIds: readonly string[];
  departmentIds: readonly string[];
}

type Principal = Pick<OrganizationIntegrationGrantCandidate, "principalType" | "principalId">;

/** A deny grant with no tool list refuses the integration itself. */
function deniesEverything(deniedTools: readonly string[]): boolean {
  return deniedTools.length === 0;
}

function deniesTool(deniedTools: readonly string[], toolName: string): boolean {
  return deniedTools.includes("*") || deniedTools.includes(toolName);
}

function allowsTool(allowedTools: readonly string[], toolName: string): boolean {
  return allowedTools.length === 0 || allowedTools.includes("*") || allowedTools.includes(toolName);
}

function matchesPrincipal(
  principal: Principal,
  subject: OrganizationIntegrationGrantSubject,
  agentId: string | null | undefined,
): boolean {
  switch (principal.principalType) {
    case "role":
      return subject.roleIds.includes(principal.principalId);
    case "department":
      return subject.departmentIds.includes(principal.principalId);
    case "member":
      return subject.userId === principal.principalId;
    case "agent":
      return Boolean(agentId) && agentId === principal.principalId;
    case "space":
      return subject.spaceId === principal.principalId;
  }
}

function expired(expiresAt: Date | string | null, now: Date): boolean {
  return expiresAt !== null && new Date(expiresAt).getTime() <= now.getTime();
}

/**
 * Allow grants combine; an explicit deny wins over any allow. Grants belonging to another
 * organization never match, and an expired grant is treated as absent.
 */
export function resolveOrganizationIntegrationGrant(input: {
  subject: OrganizationIntegrationGrantSubject;
  integrationId: string;
  grants: readonly OrganizationIntegrationGrantCandidate[];
  agentId?: string | null;
  toolName?: string;
  now?: Date;
}): OrganizationIntegrationGrantDecision {
  const now = input.now ?? new Date();
  const matched = input.grants.filter(
    (grant) =>
      grant.organizationId === input.subject.organizationId &&
      grant.integrationId === input.integrationId &&
      !expired(grant.expiresAt, now) &&
      matchesPrincipal(grant, input.subject, input.agentId),
  );
  const grantIds = matched.map((grant) => grant.id);
  const deny = matched.filter((grant) => grant.permissionMode === "deny");
  const allow = matched.filter((grant) => grant.permissionMode === "allow");
  if (!matched.length) return { allowed: false, reason: "no_grant", grantIds, deniedBy: null };

  if (input.toolName === undefined) {
    const refusal = deny.find((grant) => deniesEverything(grant.deniedTools));
    if (refusal) return { allowed: false, reason: "deny_grant", grantIds, deniedBy: refusal.id };
    if (allow.length) return { allowed: true, reason: "allowed", grantIds, deniedBy: null };
    return { allowed: false, reason: "no_grant", grantIds, deniedBy: null };
  }

  const refusal = deny.find(
    (grant) =>
      deniesEverything(grant.deniedTools) || deniesTool(grant.deniedTools, input.toolName!),
  );
  if (refusal)
    return {
      allowed: false,
      reason: deniesEverything(refusal.deniedTools) ? "deny_grant" : "tool_denied",
      grantIds,
      deniedBy: refusal.id,
    };
  if (allow.some((grant) => allowsTool(grant.allowedTools, input.toolName!)))
    return { allowed: true, reason: "allowed", grantIds, deniedBy: null };
  return { allowed: false, reason: "tool_not_allowed", grantIds, deniedBy: null };
}

/** The subject a principal stands for when grants are simulated. */
export function organizationIntegrationGrantSubject(input: {
  organizationId: string;
  principalType: OrganizationIntegrationPrincipalType;
  principalId: string;
  spaceId?: string;
}): OrganizationIntegrationGrantSubject & { agentId: string | null } {
  const { principalType, principalId } = input;
  return {
    userId: principalType === "member" ? principalId : "",
    organizationId: input.organizationId,
    spaceId: principalType === "space" ? principalId : (input.spaceId ?? ""),
    roleIds: principalType === "role" ? [principalId] : [],
    departmentIds: principalType === "department" ? [principalId] : [],
    agentId: principalType === "agent" ? principalId : null,
  };
}

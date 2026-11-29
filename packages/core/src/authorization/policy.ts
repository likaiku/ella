import type {
  AuthorizationDecision,
  AuthorizationRequest,
  AuthorizationScope,
  AuthorizationSubject,
} from "@ella/contracts";

const OWNER_ONLY_ACTIONS = new Set(["organization:delete"]);

export function evaluateAuthorization(
  subject: AuthorizationSubject,
  request: AuthorizationRequest,
): AuthorizationDecision {
  const context = {
    policyVersion: subject.policyVersion,
    roleIds: subject.roleIds,
    departmentIds: subject.departmentIds,
  };
  if (
    request.resource.organizationId !== subject.organizationId ||
    (request.resource.spaceId !== undefined && request.resource.spaceId !== subject.spaceId)
  ) {
    return decision(false, "resource_mismatch", context);
  }
  if (OWNER_ONLY_ACTIONS.has(request.action) && subject.organizationRole !== "owner") {
    return decision(false, "owner_required", context);
  }
  const matching = subject.permissions.filter((permission) => permission.key === request.action);
  if (!matching.length) return decision(false, "permission_missing", context);
  const allowed = matching.some((permission) => matchesScope(permission.scope, subject, request));
  return decision(allowed, allowed ? "allowed" : "scope_mismatch", context);
}

function decision(
  allowed: boolean,
  reasonCode: AuthorizationDecision["reasonCode"],
  context: Pick<AuthorizationDecision, "policyVersion" | "roleIds" | "departmentIds">,
): AuthorizationDecision {
  return { allowed, reasonCode, ...context };
}

function matchesScope(
  scope: AuthorizationScope,
  subject: AuthorizationSubject,
  request: AuthorizationRequest,
): boolean {
  const resource = request.resource;
  switch (scope) {
    case "own":
      return resource.ownerUserId === subject.userId;
    case "space":
      return resource.spaceId === subject.spaceId;
    case "organization":
      return resource.organizationId === subject.organizationId;
    case "department":
      return Boolean(
        resource.departmentIds?.some((departmentId) =>
          subject.departmentIds.includes(departmentId),
        ) ||
          (resource.departmentId !== undefined &&
            subject.departmentIds.includes(resource.departmentId)),
      );
    case "any":
      return false;
  }
}

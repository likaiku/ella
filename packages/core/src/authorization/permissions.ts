import type { AuthorizationPermission, AuthorizationScope } from "@ella/contracts";

export function mergeAuthorizationPermissions(
  permissions: AuthorizationPermission[],
): AuthorizationPermission[] {
  const seen = new Set<string>();
  return permissions.filter((permission) => {
    const key = grantKey(permission);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function intersectAuthorizationPermissions(
  current: AuthorizationPermission[],
  ceiling: AuthorizationPermission[],
): AuthorizationPermission[] {
  const result: AuthorizationPermission[] = [];
  for (const permission of current) {
    const matches = ceiling.filter(
      (candidate) =>
        candidate.key === permission.key &&
        (candidate.scope === permission.scope ||
          scopeContains(candidate.scope, permission.scope) ||
          scopeContains(permission.scope, candidate.scope)),
    );
    if (!matches.length) continue;
    const narrowest = matches.reduce((left, right) =>
      scopeContains(left.scope, right.scope) ? right : left,
    );
    result.push(
      scopeContains(permission.scope, narrowest.scope)
        ? { key: permission.key, scope: narrowest.scope }
        : permission,
    );
  }
  return mergeAuthorizationPermissions(result);
}

function grantKey(permission: AuthorizationPermission): string {
  return `${permission.key}\u0000${permission.scope}`;
}

function scopeContains(outer: AuthorizationScope, inner: AuthorizationScope): boolean {
  if (outer === inner) return true;
  if (outer === "any") return true;
  if (outer === "organization") return inner !== "any";
  if (outer === "space") return inner === "own" || inner === "department";
  return false;
}

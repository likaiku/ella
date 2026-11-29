import type { AuthorizationPermissionKey, AuthorizationScope } from "@ella/contracts";
import { useLingui } from "@lingui/react/macro";

export function useAuthorizationLabels() {
  const { t } = useLingui();
  const permissions: Record<AuthorizationPermissionKey, string> = {
    "organization:read": t`Read organization`,
    "organization:manage": t`Manage organization`,
    "organization:delete": t`Delete organization`,
    "organization:members:manage": t`Manage members`,
    "space:read": t`Read spaces`,
    "space:manage": t`Manage spaces`,
    "space:members:manage": t`Manage space members`,
    "bot:create": t`Create bots`,
    "bot:manage": t`Manage bots`,
    "bot:delete": t`Delete bots`,
    "bot:run": t`Run bots`,
    "routine:manage": t`Manage routines`,
    "routine:run": t`Run routines`,
    "connection:manage": t`Manage connections`,
    "connection:use": t`Use connections`,
    "computer:manage": t`Manage computers`,
    "computer:use": t`Use computers`,
    "tool:use": t`Use tools`,
    "tool:execute": t`Execute tools`,
    "tool:approve": t`Approve tools`,
    "approval:decide": t`Decide approvals`,
    "audit:read": t`Read audit log`,
  };
  const scopes: Record<AuthorizationScope, string> = {
    own: t`Own`,
    space: t`Space`,
    organization: t`Organization`,
    department: t`Department`,
    any: t`All`,
  };
  return { permissions, scopes };
}

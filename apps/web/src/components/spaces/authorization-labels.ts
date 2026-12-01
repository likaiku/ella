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
    "conversation:read": t`Read conversations`,
    "conversation:takeover": t`Take over conversations`,
    "conversation:transfer": t`Transfer conversations`,
    "conversation:release": t`Release conversations`,
    "conversation:manage": t`Manage conversation hand-over`,
    "computer:manage": t`Manage computers`,
    "computer:use": t`Use computers`,
    "tool:use": t`Use tools`,
    "tool:execute": t`Execute tools`,
    "tool:approve": t`Approve tools`,
    "approval:decide": t`Decide approvals`,
    "audit:read": t`Read audit log`,
    "integration:read": t`Read integrations`,
    "integration:discover": t`Discover integration tools`,
    "integration:use": t`Use integrations`,
    "integration:manage": t`Manage integrations`,
    "integration:share": t`Share integrations`,
    "integration:rotate": t`Rotate integration credentials`,
    "integration:revoke": t`Revoke integration credentials`,
    "integration_tool:discover": t`Discover integration tools`,
    "integration_tool:execute": t`Run integration tools`,
    "integration_tool:execute_write": t`Run integration tools that write`,
    "integration_tool:execute_external_send": t`Run integration tools that send externally`,
    "integration_tool:execute_destructive": t`Run destructive integration tools`,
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

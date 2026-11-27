import type { AdminAccess, AdminPermission } from "@ella/contracts";
import { Button, SectionHeading } from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";
import { Link } from "react-router-dom";

type AdminAccessContextValue = {
  access: AdminAccess;
  can: (permission: AdminPermission) => boolean;
};

const AdminAccessContext = createContext<AdminAccessContextValue | null>(null);

/** The layout's single access read, shared by navigation, route guards and page controls. */
export function AdminAccessProvider({
  access,
  children,
}: {
  access: AdminAccess;
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const permissions = new Set(access.permissions);
    return {
      access,
      can: (permission: AdminPermission) =>
        access.role === "super_admin" || permissions.has(permission),
    };
  }, [access]);
  return <AdminAccessContext.Provider value={value}>{children}</AdminAccessContext.Provider>;
}

export function useAdminAccess(): AdminAccessContextValue {
  const value = useContext(AdminAccessContext);
  if (!value) throw new Error("Admin access must be read inside AdminAccessProvider");
  return value;
}

export function AdminAccessState() {
  const { t } = useLingui();
  return (
    <div className="mx-auto max-w-xl py-16 text-center" role="status">
      <SectionHeading as="h2" variant="heading">
        {t`Access required`}
      </SectionHeading>
      <p className="mt-2 text-body text-muted-foreground">
        {t`You do not have permission to view this page.`}
      </p>
      <Button className="mt-5" render={<Link to="/app" />}>
        {t`Back to app`}
      </Button>
    </div>
  );
}

export function AdminPermissionGuard({
  permission,
  children,
}: {
  permission: AdminPermission;
  children: ReactNode;
}) {
  const { can } = useAdminAccess();
  return can(permission) ? children : <AdminAccessState />;
}

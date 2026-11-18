import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { Link, Navigate, NavLink, Outlet } from "react-router-dom";
import { PageLoading } from "../../components/PageLoading";
import { useSpaceQueries } from "../../lib/query";
import { WindowChrome } from "../WindowChrome";

function navClass({ isActive }: { isActive: boolean }) {
  return `rounded-lg px-3 py-2 text-body-sm transition-colors ${
    isActive
      ? "bg-accent font-medium text-foreground"
      : "text-muted-foreground hover:bg-accent hover:text-foreground"
  }`;
}

/** The deployment's admin console: plugin moderation, the deployment's own plugins, and grants. */
export function AdminLayout() {
  const me = useQuery(useSpaceQueries().me.queryOptions());
  if (me.isPending) return <PageLoading />;
  if (!me.data?.isAdmin) return <Navigate to="/app" replace />;
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <WindowChrome />
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="shrink-0 border-b px-3 py-3 md:w-52 md:border-r md:border-b-0">
          <h1 className="mb-3 px-2 text-body font-medium">
            <Trans>Admin</Trans>
          </h1>
          <nav className="flex gap-1 overflow-x-auto md:flex-col">
            <NavLink to="/admin" end className={navClass}>
              <Trans>Overview</Trans>
            </NavLink>
            <NavLink to="/admin/plugins" className={navClass}>
              <Trans>Plugins</Trans>
            </NavLink>
            {me.data.billingEnabled ? (
              <NavLink to="/admin/access" className={navClass}>
                <Trans>Free access</Trans>
              </NavLink>
            ) : null}
          </nav>
          <Link
            to="/app"
            className="mt-4 hidden items-center gap-1 px-2 text-body-sm text-muted-foreground hover:text-foreground md:flex"
          >
            <ChevronLeft className="size-4" />
            <Trans>Back to app</Trans>
          </Link>
        </aside>
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

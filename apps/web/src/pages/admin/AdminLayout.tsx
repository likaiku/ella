import { cn } from "@ella/ui-web";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, CircleDollarSign, LayoutDashboard, Package, ShieldCheck } from "lucide-react";
import { Link, Navigate, NavLink, Outlet } from "react-router-dom";
import { PageLoading } from "../../components/PageLoading";
import { WindowChrome } from "../../components/WindowChrome";
import { useSpaceQueries } from "../../lib/query/query";

function navClass({ isActive }: { isActive: boolean }) {
  return cn(
    "flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-body-sm transition-colors",
    isActive
      ? "bg-accent font-medium text-foreground"
      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
  );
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
        <aside className="shrink-0 border-b bg-muted/30 px-3 py-4 md:w-60 md:border-r md:border-b-0">
          <div className="mb-5 flex items-center gap-2 px-2">
            <span className="grid size-7 place-items-center rounded-md bg-foreground text-background">
              <ShieldCheck className="size-4" />
            </span>
            <h1 className="text-body font-medium">
              <Trans>Admin</Trans>
            </h1>
          </div>
          <nav className="flex gap-1 overflow-x-auto md:flex-col">
            <NavLink to="/admin" end className={navClass}>
              <LayoutDashboard className="size-4 shrink-0" />
              <Trans>Overview</Trans>
            </NavLink>
            <NavLink to="/admin/plugins" className={navClass}>
              <Package className="size-4 shrink-0" />
              <Trans>Plugins</Trans>
            </NavLink>
            {me.data.billingEnabled ? (
              <NavLink to="/admin/access" className={navClass}>
                <CircleDollarSign className="size-4 shrink-0" />
                <Trans>Free access</Trans>
              </NavLink>
            ) : null}
          </nav>
          <Link
            to="/app"
            className="mt-6 hidden items-center gap-1 px-2 text-body-sm text-muted-foreground hover:text-foreground md:flex"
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

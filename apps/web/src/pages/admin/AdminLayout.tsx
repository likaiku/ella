import type { AdminPermission } from "@ella/contracts";
import {
  Badge,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  Bot,
  CircleDollarSign,
  Cpu,
  LayoutDashboard,
  MonitorSmartphone,
  Package,
  ScrollText,
  ShieldCheck,
  UserCog,
  Users,
} from "lucide-react";
import { Link, Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import { PageLoading } from "../../components/PageLoading";
import { WindowChrome } from "../../components/WindowChrome";
import { useSpaceQueries } from "../../lib/query/query";
import { AdminAccessProvider, useAdminAccess } from "./admin-access";

type NavItem = {
  to: string;
  label: string;
  permission: AdminPermission;
  icon: typeof LayoutDashboard;
  end?: boolean;
};

export function AdminLayout() {
  const queries = useSpaceQueries();
  const access = useQuery(queries.admin.access.queryOptions());

  if (access.isPending) return <PageLoading />;
  if (access.isError || !access.data) return <Navigate to="/app" replace />;

  return (
    <AdminAccessProvider access={access.data}>
      <AdminShell />
    </AdminAccessProvider>
  );
}

function AdminShell() {
  const { t } = useLingui();
  const { access, can } = useAdminAccess();
  const location = useLocation();
  const navigation: Array<{ label: string; items: NavItem[] }> = [
    {
      label: t`Workspace`,
      items: [
        {
          to: "/admin",
          label: t`Overview`,
          permission: "admin.dashboard.read",
          icon: LayoutDashboard,
          end: true,
        },
      ],
    },
    {
      label: t`Resources`,
      items: [
        {
          to: "/admin/users",
          label: t`Users & organizations`,
          permission: "admin.users.read",
          icon: Users,
        },
        {
          to: "/admin/devices",
          label: t`Devices & clients`,
          permission: "admin.devices.read",
          icon: MonitorSmartphone,
        },
        {
          to: "/admin/runs",
          label: t`Agents & runs`,
          permission: "admin.runs.read",
          icon: Bot,
        },
        {
          to: "/admin/models",
          label: t`Models & AI`,
          permission: "admin.models.read",
          icon: Cpu,
        },
        {
          to: "/admin/access",
          label: t`Billing & access`,
          permission: "admin.settings.manage",
          icon: CircleDollarSign,
        },
      ],
    },
    {
      label: t`Content & ecosystem`,
      items: [
        {
          to: "/admin/plugins",
          label: t`Plugins`,
          permission: "admin.plugins.manage",
          icon: Package,
        },
      ],
    },
    {
      label: t`Governance`,
      items: [
        {
          to: "/admin/audit",
          label: t`Security & audit`,
          permission: "admin.audit.read",
          icon: ScrollText,
        },
        {
          to: "/admin/admins",
          label: t`Administrators`,
          permission: "admin.settings.manage",
          icon: UserCog,
        },
      ],
    },
  ];

  return (
    <div className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <WindowChrome />
      <SidebarProvider className="min-h-0 flex-1">
        <Sidebar collapsible="icon">
          <SidebarHeader>
            <div className="flex items-center gap-2 px-2 py-1.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
                <ShieldCheck className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 group-data-[collapsible=icon]/sidebar-wrapper:hidden">
                <div className="flex items-center gap-2">
                  <span className="text-body-lg font-semibold tracking-tight">Ella</span>
                  <Badge variant="secondary">{t`Admin`}</Badge>
                </div>
                <p className="truncate text-label text-muted-foreground">{t`Control plane`}</p>
              </div>
            </div>
          </SidebarHeader>
          <SidebarContent>
            {navigation.map((group) => {
              const items = group.items.filter((item) => can(item.permission));
              if (items.length === 0) return null;
              return (
                <SidebarGroup key={group.label}>
                  <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {items.map((item) => (
                        <SidebarMenuItem key={item.to}>
                          <SidebarMenuButton
                            render={<NavLink to={item.to} end={item.end} />}
                            isActive={
                              item.end
                                ? location.pathname === item.to
                                : location.pathname.startsWith(item.to)
                            }
                            tooltip={item.label}
                          >
                            <item.icon aria-hidden="true" />
                            {item.label}
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              );
            })}
          </SidebarContent>
          <SidebarFooter>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton render={<Link to="/app" />} tooltip={t`Back to app`}>
                  <ArrowLeft aria-hidden="true" />
                  {t`Back to app`}
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </Sidebar>

        <SidebarInset className="min-w-0 overflow-hidden">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4 sm:px-6">
            <SidebarTrigger />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
              <span className="truncate text-body-sm font-medium">{t`Platform administration`}</span>
            </div>
            <Badge variant="outline" className="capitalize">
              {access.role.replaceAll("_", " ")}
            </Badge>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}

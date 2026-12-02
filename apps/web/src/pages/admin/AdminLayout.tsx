import type { AdminPermission } from "@ella/contracts";
import { APP_LOCALE_LABELS, textDirectionForLocale } from "@ella/core";
import {
  OptionSelect,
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
  Building2,
  ChevronRight,
  Cpu,
  LayoutDashboard,
  LockKeyhole,
  MonitorSmartphone,
  Package,
  ScrollText,
  UserCog,
  Users,
} from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import { PageLoading } from "../../components/PageLoading";
import { WindowChrome } from "../../components/WindowChrome";
import { setUiLocale } from "../../lib/locale/i18n";
import { normalizeUiLocale, UI_LOCALES } from "../../lib/locale/ui-locale";
import { getUiAppearancePreference, setUiAppearance } from "../../lib/preferences/ui-appearance";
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
  const { t, i18n } = useLingui();
  const direction = textDirectionForLocale(i18n.locale);
  const [appearance, setAppearance] = useState(getUiAppearancePreference);
  const { access, can } = useAdminAccess();
  const location = useLocation();
  const navigation: Array<{ label: string; items: NavItem[] }> = [
    {
      label: t`Platform`,
      items: [
        {
          to: "/admin",
          label: t`Overview`,
          permission: "admin.dashboard.read",
          icon: LayoutDashboard,
          end: true,
        },
        { to: "/admin/users", label: t`Users`, permission: "admin.users.read", icon: Users },
        {
          to: "/admin/organizations",
          label: t`Organizations`,
          permission: "admin.organizations.read",
          icon: Building2,
        },
        {
          to: "/admin/devices",
          label: t`Devices`,
          permission: "admin.devices.read",
          icon: MonitorSmartphone,
        },
      ],
    },
    {
      label: t`Operations`,
      items: [
        { to: "/admin/runs", label: t`Runs`, permission: "admin.runs.read", icon: Activity },
        { to: "/admin/models", label: t`Model usage`, permission: "admin.models.read", icon: Cpu },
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
          label: t`Audit log`,
          permission: "admin.audit.read",
          icon: ScrollText,
        },
        {
          to: "/admin/admins",
          label: t`Administrators`,
          permission: "admin.settings.manage",
          icon: UserCog,
        },
        {
          to: "/admin/access",
          label: t`Access policy`,
          permission: "admin.settings.manage",
          icon: LockKeyhole,
        },
      ],
    },
  ];
  const page = navigation
    .flatMap((group) => group.items)
    .find((item) => item.to === location.pathname && can(item.permission));

  return (
    <div className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <WindowChrome />
      <SidebarProvider
        className="min-h-0 flex-1"
        style={{ "--sidebar-width": "14rem" } as CSSProperties}
      >
        <Sidebar collapsible="icon" dir={direction} side={direction === "rtl" ? "right" : "left"}>
          <SidebarHeader>
            <div className="flex items-center gap-2 px-2 py-1.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
                <span aria-hidden="true" className="font-serif text-heading2 font-semibold">
                  E
                </span>
              </span>
              <div className="min-w-0 group-data-[collapsible=icon]/sidebar-wrapper:hidden">
                <div className="flex items-center gap-2">
                  <span className="text-heading3 font-semibold tracking-tight">Ella</span>
                </div>
                <p className="truncate text-label text-muted-foreground">{t`Platform administration`}</p>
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
                            className="justify-start data-active:bg-sidebar-accent"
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
            <p className="truncate px-2 text-label text-muted-foreground group-data-[collapsible=icon]/sidebar-wrapper:hidden">
              {access.role === "super_admin" ? t`Super administrator` : t`Administrator`}
            </p>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  className="justify-start"
                  render={<Link to="/app" />}
                  tooltip={t`Back to app`}
                >
                  <ArrowLeft className="rtl:rotate-180" aria-hidden="true" />
                  {t`Back to app`}
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </Sidebar>

        <SidebarInset className="min-w-0 overflow-hidden bg-muted/30">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-background px-4 sm:px-6 lg:px-8">
            <SidebarTrigger />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="hidden truncate text-body-sm text-muted-foreground sm:inline">{t`Platform administration`}</span>
              {page ? (
                <>
                  <ChevronRight
                    className="hidden size-3 shrink-0 text-muted-foreground sm:block rtl:rotate-180"
                    aria-hidden="true"
                  />
                  <span className="truncate text-body-sm font-medium">{page.label}</span>
                </>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <OptionSelect
                size="sm"
                className="w-auto"
                aria-label={t`Appearance`}
                value={appearance}
                options={[
                  { value: "system", label: t`System` },
                  { value: "light", label: t`Light` },
                  { value: "dark", label: t`Dark` },
                ]}
                onValueChange={(next) => {
                  setUiAppearance(next);
                  setAppearance(next);
                }}
              />
              <OptionSelect
                size="sm"
                className="w-auto"
                aria-label={t`Language`}
                value={normalizeUiLocale(i18n.locale)}
                options={UI_LOCALES.map((locale) => ({
                  value: locale,
                  label: APP_LOCALE_LABELS[locale],
                }))}
                onValueChange={(locale) => void setUiLocale(locale)}
              />
            </div>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}

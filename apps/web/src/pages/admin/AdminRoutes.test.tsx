// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ access: vi.fn() }));

vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/query")>()),
  useSpaceQueries: () => ({
    admin: {
      access: {
        queryOptions: () => ({
          queryKey: ["admin-access"],
          queryFn: () => api.access(),
        }),
      },
    },
  }),
}));
vi.mock("../../lib/query/user-error", () => ({
  errorText: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n,
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@ella/ui-web", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Button = ({ children, ...props }: ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  );
  return {
    OptionSelect: Pass,
    Sidebar: Pass,
    SidebarContent: Pass,
    SidebarFooter: Pass,
    SidebarGroup: Pass,
    SidebarGroupContent: Pass,
    SidebarGroupLabel: Pass,
    SidebarHeader: Pass,
    SidebarInset: Pass,
    SidebarMenu: Pass,
    SidebarMenuButton: ({
      children,
      isActive,
      tooltip,
      render: _render,
      ...props
    }: ComponentProps<"button"> & { isActive?: boolean; tooltip?: string; render?: unknown }) => (
      <button type="button" title={tooltip} aria-current={isActive ? "page" : undefined} {...props}>
        {children}
      </button>
    ),
    SidebarMenuItem: Pass,
    SidebarProvider: Pass,
    SidebarTrigger: Button,
    Badge: Pass,
    Button,
    Link: ({ children, ...props }: ComponentProps<"a">) => <a {...props}>{children}</a>,
    SectionHeading: Pass,
    Spinner: () => <span role="status">Loading</span>,
    toast: { error: vi.fn() },
  };
});
vi.mock("./AdminDashboardPage", () => ({ AdminDashboardPage: () => <div>Dashboard page</div> }));
vi.mock("./AdminUsersPage", () => ({ AdminUsersPage: () => <div>Users page</div> }));
vi.mock("./AdminOrganizationsPage", () => ({
  AdminOrganizationsPage: () => <div>Organizations page</div>,
}));
vi.mock("./AdminDevicesPage", () => ({ AdminDevicesPage: () => <div>Devices page</div> }));
vi.mock("./AdminRunsPage", () => ({ AdminRunsPage: () => <div>Runs page</div> }));
vi.mock("./AdminModelsPage", () => ({ AdminModelsPage: () => <div>Models page</div> }));
vi.mock("./AdminAuditPage", () => ({ AdminAuditPage: () => <div>Audit page</div> }));
vi.mock("./AdminAdminsPage", () => ({ AdminAdminsPage: () => <div>Admins page</div> }));
vi.mock("../AdminPluginsPage", () => ({ AdminPluginsPage: () => <div>Plugins page</div> }));
vi.mock("../AdminAccessPage", () => ({ AdminAccessPage: () => <div>Access page</div> }));

import { AdminRoutes } from "./AdminRoutes";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

const routes = [
  ["/admin", "Dashboard page"],
  ["/admin/users", "Users page"],
  ["/admin/organizations", "Organizations page"],
  ["/admin/devices", "Devices page"],
  ["/admin/runs", "Runs page"],
  ["/admin/models", "Models page"],
  ["/admin/audit", "Audit page"],
  ["/admin/admins", "Admins page"],
  ["/admin/plugins", "Plugins page"],
  ["/admin/access", "Access page"],
] as const;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  api.access.mockReset().mockResolvedValue({
    role: "super_admin",
    source: "environment",
    permissions: [],
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function render(
  path: string,
  access?: { role: "admin"; permissions: string[] },
  signedIn = true,
) {
  if (access) {
    api.access.mockResolvedValue({ ...access, source: "grant" });
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider i18n={i18n}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/admin/*" element={<AdminRoutes signedIn={signedIn} />} />
            </Routes>
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
  if (signedIn) {
    await act(async () => {
      await vi.waitFor(() => expect(container.textContent).toContain("Platform administration"));
    });
  }
}

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Current location">{location.pathname + location.search}</output>;
}

it("redirects signed-out visitors from the nested admin route to sign in", async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider i18n={i18n}>
          <MemoryRouter initialEntries={["/admin"]}>
            <LocationProbe />
            <Routes>
              <Route path="/admin/*" element={<AdminRoutes signedIn={false} />} />
              <Route path="/sign-in" element={<div>Sign in page</div>} />
            </Routes>
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
  expect(container.textContent).toContain("Sign in page");
  expect(container.querySelector('[aria-label="Current location"]')?.textContent).toBe(
    "/sign-in?next=/admin",
  );
});

it.each(routes)(
  "routes %s to its control-plane page for a super administrator",
  async (path, page) => {
    await render(path);
    expect(container.textContent).toContain(page);
    expect(container.textContent).not.toContain("Access required");
    expect(api.access).toHaveBeenCalledTimes(1);
  },
);

it.each(routes)("fails closed at %s when the required permission is absent", async (path, page) => {
  await render(path, { role: "admin", permissions: [] });
  expect(container.textContent).toContain("Access required");
  expect(container.textContent).toContain("You do not have permission to view this page.");
  expect(container.textContent).not.toContain(page);
  expect(api.access).toHaveBeenCalledTimes(1);
});

it("keeps the child outlet available to the real layout", async () => {
  await render("/admin");
  expect(container.querySelector("header")?.textContent).toContain("Platform administration");
  expect(container.textContent).toContain("Dashboard page");
});

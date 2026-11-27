// @vitest-environment jsdom

import { createHash } from "node:crypto";
import { ADMIN_PERMISSION_VALUES } from "@ella/contracts";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ access: vi.fn() }));

function messageId(message: string) {
  return createHash("sha256").update(`${message}\u001f`).digest("base64url").slice(0, 6);
}

vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/query")>()),
  useSpaceQueries: () => ({
    admin: {
      access: {
        key: () => ["admin-access"],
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
vi.mock("@ella/ui-web", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Button = ({ children, ...props }: ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  );
  const Link = ({ children, ...props }: ComponentProps<"a">) => <a {...props}>{children}</a>;
  return {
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
      <button
        type="button"
        aria-current={isActive ? "page" : undefined}
        data-tooltip={tooltip}
        {...props}
      >
        {children}
      </button>
    ),
    SidebarMenuItem: Pass,
    SidebarProvider: Pass,
    SidebarTrigger: Button,
    Badge: Pass,
    Button,
    Link,
    Spinner: () => <span role="status">Loading</span>,
    toast: { error: vi.fn() },
  };
});

import { AdminLayout } from "./AdminLayout";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider i18n={i18n}>
          <MemoryRouter initialEntries={["/admin"]}>
            <Routes>
              <Route path="/admin" element={<AdminLayout />}>
                <Route index element={<div>Admin home</div>} />
              </Route>
              <Route path="/app" element={<div>Product home</div>} />
            </Routes>
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
}

async function waitFor(assertion: () => void) {
  await act(async () => vi.waitFor(assertion));
  await act(async () => undefined);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  api.access.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("redirects a signed-in user without platform access to the product", async () => {
  api.access.mockRejectedValue(new Error("Forbidden"));
  await render();
  await act(async () => vi.waitFor(() => expect(container.textContent).toBe("")));
  await act(async () => undefined);
  expect(container.textContent).toContain("Product home");
});

it("shows the complete control-plane navigation to a platform administrator", async () => {
  api.access.mockResolvedValue({
    role: "super_admin",
    source: "environment",
    permissions: [...ADMIN_PERMISSION_VALUES],
  });
  await render();
  await waitFor(() => expect(container.textContent).toContain("Admin home"));
  for (const label of [
    "Overview",
    "Users & organizations",
    "Devices & clients",
    "Agents & runs",
    "Models & AI",
    "Billing & access",
    "Content & ecosystem",
    "Security & audit",
    "Plugins",
    "Administrators",
  ]) {
    expect(container.textContent).toContain(label);
  }
});

it("translates navigation labels and their collapsed tooltips at runtime", async () => {
  i18n.load("en-XA", {
    [messageId("Resources")]: "Resources translated",
    [messageId("Overview")]: "Overview translated",
    [messageId("Platform administration")]: "Administration translated",
  });
  i18n.activate("en-XA");
  api.access.mockResolvedValue({
    role: "super_admin",
    source: "environment",
    permissions: [...ADMIN_PERMISSION_VALUES],
  });
  await render();
  await waitFor(() => expect(container.textContent).toContain("Admin home"));
  expect(container.textContent).toContain("Resources translated");
  expect(container.textContent).toContain("Overview translated");
  expect(container.textContent).toContain("Administration translated");
  expect(container.querySelector('button[data-tooltip="Overview translated"]')).not.toBeNull();
  expect(container.querySelector('button[data-tooltip="Overview"]')).toBeNull();
});

it("hides sections an administrator cannot read", async () => {
  api.access.mockResolvedValue({
    role: "admin",
    source: "grant",
    permissions: ["admin.dashboard.read", "admin.users.read"],
  });
  await render();
  await waitFor(() => expect(container.textContent).toContain("Admin home"));
  expect(container.textContent).toContain("Users & organizations");
  expect(container.textContent).not.toContain("Security & audit");
  expect(container.textContent).not.toContain("Administrators");
});

// @vitest-environment jsdom
import type { AdminAccess, AdminPermission } from "@ella/contracts";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./PluginSubmissionsPanel", () => ({
  PluginSubmissionsPanel: () => <div>Submission review</div>,
}));
vi.mock("./admin/AdminOverviewPage", () => ({
  AdminOverviewPage: () => <div>Deployment plugin management</div>,
}));

import { AdminPluginsPage } from "./AdminPluginsPage";
import { AdminAccessProvider } from "./admin/admin-access";

const fullAccess: AdminAccess = { role: "super_admin", source: "environment", permissions: [] };

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(path = "/admin/plugins", access: AdminAccess = fullAccess) {
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]}>
          <AdminAccessProvider access={access}>
            <AdminPluginsPage />
          </AdminAccessProvider>
        </MemoryRouter>
      </I18nProvider>,
    );
  });
}

it("keeps submission review as the default plugin view", async () => {
  await render();
  expect(container.textContent).toContain("Submission review");
  expect(container.textContent).not.toContain("Deployment plugin management");
});

it("keeps submission moderators out of deployment settings", async () => {
  const permissions: AdminPermission[] = ["admin.plugins.manage"];
  await render("/admin/plugins?view=deployment", { role: "admin", source: "grant", permissions });
  expect(container.textContent).toContain("Submission review");
  expect(container.textContent).not.toContain("Deployment plugin management");
  expect(
    [...container.querySelectorAll('[role="tab"]')].some((node) =>
      node.textContent?.includes("Deployment plugins"),
    ),
  ).toBe(false);
});

it("opens deployment plugins when both management permissions are present", async () => {
  const permissions: AdminPermission[] = ["admin.plugins.manage", "admin.settings.manage"];
  await render("/admin/plugins", { role: "admin", source: "grant", permissions });
  const tab = [...container.querySelectorAll('[role="tab"]')].find((node) =>
    node.textContent?.includes("Deployment plugins"),
  );
  if (!tab) throw new Error("Missing deployment tab");
  await act(async () => (tab as HTMLElement).click());
  expect(container.textContent).toContain("Deployment plugin management");
});

it("opens deployment plugins from the plugin section", async () => {
  await render();
  const tab = [...container.querySelectorAll('[role="tab"]')].find((node) =>
    node.textContent?.includes("Deployment plugins"),
  );
  if (!tab) throw new Error("Missing deployment tab");
  await act(async () => (tab as HTMLElement).click());
  expect(container.textContent).toContain("Deployment plugin management");
  expect(container.textContent).not.toContain("Submission review");
});

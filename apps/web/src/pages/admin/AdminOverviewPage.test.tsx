// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lingui/react/macro")>()),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../lib/query/rpc", () => ({
  selectedSpaceId: () => null,
  rpc: {
    admin: {
      settings: { update: vi.fn() },
      plugins: { create: vi.fn(), update: vi.fn(), remove: vi.fn() },
    },
  },
}));
vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/query")>()),
  useSpaceQueries: () => ({
    admin: {
      overview: {
        key: () => ["admin-overview"],
        queryOptions: () => ({
          queryKey: ["admin-overview"],
          queryFn: async () => ({
            pendingSubmissions: 1,
            approvedSubmissions: 2,
            deploymentPlugins: 1,
            enabledDeploymentPlugins: 1,
            settings: { marketplaceEnabled: true, githubInstallEnabled: true },
          }),
        }),
      },
      settings: {
        get: {
          key: () => ["admin-settings"],
          queryOptions: () => ({
            queryKey: ["admin-settings"],
            queryFn: async () => ({ marketplaceEnabled: true, githubInstallEnabled: true }),
          }),
        },
      },
      plugins: {
        list: {
          key: () => ["admin-plugins"],
          queryOptions: () => ({
            queryKey: ["admin-plugins"],
            queryFn: async () => [
              {
                id: "plugin-1",
                name: "example-plugin",
                displayName: "Example Plugin",
                description: "An example deployment plugin",
                source: "https://github.com/example/plugin",
                logo: null,
                homepage: null,
                category: null,
                enabled: true,
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-01T00:00:00.000Z",
              },
            ],
          }),
        },
      },
    },
    me: { key: () => ["me"] },
    marketplace: { catalog: { key: () => ["marketplace"] } },
  }),
}));

import { AdminOverviewPage } from "./AdminOverviewPage";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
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

it("names each deployment plugin switch with its plugin", async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider i18n={i18n}>
          <MemoryRouter>
            <AdminOverviewPage />
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(container.textContent).toContain("Example Plugin"));
  });
  expect(
    container.querySelector('[role="switch"][aria-label="Example Plugin enabled"]'),
  ).not.toBeNull();
});

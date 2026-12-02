// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ dashboard: vi.fn() }));

vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/query")>()),
  useSpaceQueries: () => ({
    admin: {
      dashboard: {
        key: () => ["admin-dashboard"],
        queryOptions: () => ({
          queryKey: ["admin-dashboard"],
          queryFn: () => api.dashboard(),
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
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
}));

import { AdminDashboardPage } from "./AdminDashboardPage";
import { AdminAccessProvider } from "./admin-access";

const dashboard = {
  generatedAt: "2026-11-27T12:00:00.000Z",
  range: { from: "2026-10-28T12:00:00.000Z", to: "2026-11-27T12:00:00.000Z" },
  metrics: {
    users: 1284,
    newUsers: 46,
    organizations: 87,
    onlineDevices: 63,
    totalDevices: 210,
    activeRuns: 12,
    runsStarted: 340,
    runsSucceeded: 322,
    runsFailed: 10,
    runSuccessRate: 0.947,
    costUsd: 84.32,
  },
  newUserTrend: [
    { at: "2026-11-26T12:00:00.000Z", count: 3 },
    { at: "2026-11-27T12:00:00.000Z", count: 5 },
  ],
  attention: { failedRuns: 10, pendingSubmissions: 2 },
  recentActivity: [],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function waitFor(assertion: () => void) {
  await act(async () => {
    await vi.waitFor(assertion);
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  api.dashboard.mockReset().mockResolvedValue(dashboard);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider i18n={i18n}>
          <MemoryRouter>
            <AdminAccessProvider
              access={{ role: "super_admin", source: "environment", permissions: [] }}
            >
              <AdminDashboardPage />
            </AdminAccessProvider>
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
  await waitFor(() => expect(container.textContent).toContain("1,284"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows measured platform metrics and the range they describe", () => {
  expect(api.dashboard).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Total users");
  expect(container.textContent).toContain("Online devices");
  expect(container.textContent).toContain("Active runs");
  expect(container.textContent).toContain("$84.32");
  expect(container.textContent).toContain("94.7%");
  expect(container.textContent).toContain("Last 30 days");
});

it("keeps overview sections free of repeated reporting copy", () => {
  expect(container.textContent).not.toContain("Accounts created in the last 30 days");
  expect(container.textContent).not.toContain("Counts from the current reporting window");
});

it("links attention counts to the records that need review", () => {
  const links = [...container.querySelectorAll("a")].map((link) => ({
    text: link.textContent,
    href: link.getAttribute("href"),
  }));
  expect(links).toContainEqual({
    text: expect.stringContaining("Failed runs10"),
    href: "/admin/runs?status=failed",
  });
  expect(links).toContainEqual({
    text: expect.stringContaining("Plugin submissions2"),
    href: "/admin/plugins",
  });
});

it("exposes the user trend as data, not only a decorative chart", () => {
  const chart = container.querySelector('svg[role="img"]');
  expect(chart?.getAttribute("aria-label")).toContain("New users over time");
  expect(
    [...container.querySelectorAll('svg[role="img"] [data-point]')].map((point) =>
      point.getAttribute("data-point"),
    ),
  ).toEqual(["3", "5"]);
});

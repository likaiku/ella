// @vitest-environment jsdom
import type { AdminAccess } from "@ella/contracts";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  forwarding: vi.fn(),
  testForwarding: vi.fn(),
}));
const forwardingKey = ["admin-audit-forwarding"];

vi.mock("../../lib/query/rpc", () => {
  const rpc = { admin: { audit: { testForwarding: api.testForwarding } } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/query")>()),
  useSpaceQueries: () => ({
    admin: {
      audit: {
        forwarding: {
          key: () => forwardingKey,
          queryOptions: () => ({ queryKey: forwardingKey, queryFn: () => api.forwarding() }),
        },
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
vi.mock("@ella/ui-web", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Button = ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  );
  return {
    Button,
    Card: Pass,
    CardContent: Pass,
    SectionHeading: ({ children, ...props }: ComponentProps<"h2">) => (
      <h2 {...props}>{children}</h2>
    ),
    Spinner: () => <span role="status">Loading</span>,
  };
});

import { AdminAuditForwarding } from "./AdminAuditForwarding";
import { AdminAccessProvider } from "./admin-access";

const fullAccess: AdminAccess = { role: "super_admin", source: "environment", permissions: [] };

const configured = {
  configured: true,
  // The console is given the host only, never the URL the deployment posts to.
  destinationHost: "siem.example.test",
  authorizationConfigured: true,
  retentionDays: 365,
  lastForwardedAt: "2026-11-27T12:00:00.000Z",
  lastEventId: "event-2",
  failures: 0,
  nextAttemptAt: null,
  pending: 3,
  recent: [
    {
      id: "event-2",
      createdAt: "2026-11-27T12:00:00.000Z",
      action: "authorization.member.role_assigned",
      outcome: "success",
      actorLabel: "Example admin",
    },
  ],
};

const off = {
  ...configured,
  configured: false,
  destinationHost: null,
  authorizationConfigured: false,
  lastForwardedAt: null,
  lastEventId: null,
  pending: 0,
  recent: [],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(access: AdminAccess = fullAccess) {
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <I18nProvider i18n={i18n}>
          <AdminAccessProvider access={access}>
            <AdminAuditForwarding />
          </AdminAccessProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
}

async function waitFor(assertion: () => void) {
  await act(async () => {
    await vi.waitFor(assertion);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  api.forwarding.mockReset().mockResolvedValue(configured);
  api.testForwarding.mockReset().mockResolvedValue({ ok: true, status: null, error: null });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows where forwarding stands without the receiver's address", async () => {
  await render();
  await waitFor(() => expect(container.textContent).toContain("siem.example.test"));
  expect(container.textContent).toContain("365 days");
  expect(container.textContent).toContain("Waiting to send3");
  expect(container.textContent).toContain("authorization.member.role_assigned");
  expect(container.textContent).toContain("Example admin");
  // The path a webhook can carry a token in is never rendered.
  expect(container.textContent).not.toContain("https://");
});

it("explains how forwarding is turned on when the server sets no receiver", async () => {
  api.forwarding.mockResolvedValue(off);
  await render();
  await waitFor(() => expect(container.textContent).toContain("AUDIT_LOG_WEBHOOK_URL"));
  expect(
    [...container.querySelectorAll("button")].some(
      (node) => node.textContent?.trim() === "Send test event",
    ),
  ).toBe(false);
});

it("sends one test event and reports that the receiver accepted it", async () => {
  await render();
  await waitFor(() => expect(container.textContent).toContain("siem.example.test"));
  const send = [...container.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === "Send test event",
  );
  if (!send) throw new Error("Missing test button");
  await act(async () => {
    send.click();
    send.click();
  });
  expect(api.testForwarding).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(container.textContent).toContain("The receiver accepted the test event."),
  );
});

it("shows the receiver's refusal", async () => {
  api.testForwarding.mockResolvedValue({ ok: false, status: 503, error: "status 503" });
  await render();
  await waitFor(() => expect(container.textContent).toContain("siem.example.test"));
  const send = [...container.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === "Send test event",
  );
  if (!send) throw new Error("Missing test button");
  await act(async () => send.click());
  await waitFor(() =>
    expect(container.textContent).toContain("The receiver refused the test event: status 503."),
  );
});

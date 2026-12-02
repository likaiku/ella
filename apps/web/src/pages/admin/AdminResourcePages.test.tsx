// @vitest-environment jsdom
import type { AdminAccess, AdminPermission } from "@ella/contracts";
import { ADMIN_PERMISSION_VALUES } from "@ella/contracts";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  users: vi.fn(),
  user: vi.fn(),
  organizations: vi.fn(),
  organization: vi.fn(),
  runs: vi.fn(),
  cancel: vi.fn(),
  models: vi.fn(),
  audit: vi.fn(),
  admins: vi.fn(),
  grant: vi.fn(),
  revokeAdmin: vi.fn(),
}));

vi.mock("../../lib/query/rpc", () => {
  const rpc = {
    admin: {
      runs: { cancel: api.cancel },
      admins: { grant: api.grant, revoke: api.revokeAdmin },
    },
  };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/query", async (importOriginal) => {
  const read = (key: string, fn: (input: Record<string, unknown>) => unknown) => ({
    key: () => [key],
    queryOptions: ({ input }: { input?: Record<string, unknown> } = {}) => ({
      queryKey: [key, input],
      queryFn: () => fn(input ?? {}),
    }),
  });
  return {
    ...(await importOriginal<typeof import("../../lib/query/query")>()),
    useSpaceQueries: () => ({
      admin: {
        users: { list: read("users", api.users), get: read("user", api.user) },
        organizations: {
          list: read("organizations", api.organizations),
          get: read("organization", api.organization),
        },
        runs: { list: read("runs", api.runs) },
        models: { list: read("models", api.models) },
        audit: {
          list: read("audit", api.audit),
          forwarding: read("audit-forwarding", () => ({ enabled: false })),
        },
        admins: { list: read("admins", api.admins) },
      },
    }),
  };
});
vi.mock("../../lib/query/user-error", () => ({
  errorText: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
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
  const Select = ({
    value,
    options,
    onValueChange,
    "aria-label": label,
  }: {
    value: string;
    options: Array<{ value: string; label: string }>;
    onValueChange: (value: string) => void;
    "aria-label": string;
  }) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogAction: Button,
    AlertDialogCancel: Button,
    AlertDialogContent: Pass,
    AlertDialogDescription: Pass,
    AlertDialogFooter: Pass,
    AlertDialogHeader: Pass,
    AlertDialogTitle: Pass,
    Badge: Pass,
    Button,
    Card: Pass,
    CardContent: Pass,
    CardHeader: Pass,
    CardTitle: Pass,
    Checkbox: ({
      onCheckedChange,
      ...props
    }: ComponentProps<"input"> & { onCheckedChange?: (checked: boolean) => void }) => (
      <input
        type="checkbox"
        {...props}
        onChange={(event) => onCheckedChange?.(event.target.checked)}
      />
    ),
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    DialogContent: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    Empty: Pass,
    EmptyDescription: Pass,
    EmptyHeader: Pass,
    EmptyMedia: Pass,
    EmptyTitle: Pass,
    Field: Pass,
    FieldError: ({ errors }: { errors?: Array<{ message?: string } | undefined> }) => (
      <div role="alert">{errors?.[0]?.message}</div>
    ),
    FieldGroup: Pass,
    FieldLabel: ({ children, htmlFor }: ComponentProps<"label">) => (
      <label htmlFor={htmlFor ?? "test-field"}>{children}</label>
    ),
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    ListSearchInput: ({
      query,
      setQuery,
      label,
    }: {
      query: string;
      setQuery: (value: string) => void;
      label: string;
    }) => (
      <input aria-label={label} value={query} onChange={(event) => setQuery(event.target.value)} />
    ),
    OptionSelect: Select,
    SectionHeading: Pass,
    Sheet: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    SheetContent: Pass,
    SheetDescription: Pass,
    SheetHeader: Pass,
    SheetTitle: Pass,
    Spinner: () => <span role="status">Loading</span>,
    Table: Pass,
    TableBody: Pass,
    TableCell: Pass,
    TableHead: Pass,
    TableHeader: Pass,
    TableRow: Pass,
    Tabs: Pass,
    TabsContent: Pass,
    TabsList: Pass,
    TabsTrigger: Button,
    Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  };
});

import { AdminAdminsPage } from "./AdminAdminsPage";
import { AdminAuditPage } from "./AdminAuditPage";
import { AdminModelsPage } from "./AdminModelsPage";
import { AdminOrganizationsPage } from "./AdminOrganizationsPage";
import { AdminRunsPage } from "./AdminRunsPage";
import { AdminUsersPage } from "./AdminUsersPage";
import { AdminAccessProvider } from "./admin-access";

const fullAccess: AdminAccess = {
  role: "super_admin",
  source: "environment",
  permissions: [...ADMIN_PERMISSION_VALUES],
};

const user = {
  id: "user-1",
  name: "Example User",
  email: "user@example.test",
  emailVerified: true,
  createdAt: "2026-11-01T00:00:00.000Z",
  lastSeenAt: "2026-11-27T00:00:00.000Z",
  deactivatedAt: null,
  organizationCount: 1,
  activeSessionCount: 2,
};
const organization = {
  id: "org-1",
  name: "Example Org",
  slug: "example-org",
  createdAt: "2026-11-01T00:00:00.000Z",
  memberCount: 1,
  spaceCount: 1,
  billingStatus: "active",
};
const run = {
  id: "run-1",
  spaceId: "space-1",
  spaceName: "Example Space",
  botId: "bot-1",
  botName: "Example Bot",
  userId: "user-1",
  status: "running",
  trigger: "manual",
  modelProvider: "example-provider",
  modelId: "example-model",
  createdAt: "2026-11-27T00:00:00.000Z",
  startedAt: "2026-11-27T00:00:00.000Z",
  completedAt: null,
  durationMs: null,
};
const event = {
  id: "event-1",
  createdAt: "2026-11-27T00:00:00.000Z",
  organizationId: null,
  scope: "platform",
  spaceId: null,
  spaceName: null,
  actorType: "user",
  actorId: "admin-1",
  actorLabel: "Example Admin",
  action: "platform.settings.updated",
  targetType: "settings",
  targetId: null,
  targetLabel: "Plugin settings",
  outcome: "success",
  runId: null,
  threadId: null,
  ip: null,
  userAgent: null,
  metadata: {},
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

async function waitFor(assertion: () => void) {
  await act(async () => {
    await vi.waitFor(assertion);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  api.users.mockReset().mockResolvedValue({ items: [user], nextCursor: null });
  api.user.mockReset().mockResolvedValue({
    ...user,
    organizations: [{ id: "org-1", name: "Example Org", role: "owner" }],
  });
  api.organizations.mockReset().mockResolvedValue({ items: [organization], nextCursor: null });
  api.organization.mockReset().mockResolvedValue({
    ...organization,
    members: [
      {
        id: "member-1",
        userId: "user-1",
        name: "Example User",
        email: "user@example.test",
        role: "owner",
        createdAt: "2026-11-01T00:00:00.000Z",
      },
    ],
    spaces: [{ id: "space-1", name: "Example Space", createdAt: "2026-11-01T00:00:00.000Z" }],
  });
  api.runs.mockReset().mockResolvedValue({ items: [run], nextCursor: null });
  api.cancel.mockReset().mockResolvedValue({ ok: true });
  api.models.mockReset().mockResolvedValue({
    items: [
      {
        provider: "example-provider",
        connections: 3,
        users: 2,
        runs: 8,
        costUsd: 4.25,
        lastUsedAt: "2026-11-27T00:00:00.000Z",
      },
    ],
  });
  api.audit.mockReset().mockResolvedValue({ events: [event], nextCursor: null });
  api.admins.mockReset().mockResolvedValue({
    items: [
      {
        ...user,
        userId: "user-1",
        role: "admin",
        permissions: ["admin.users.read"],
        expiresAt: null,
        createdAt: "2026-11-01T00:00:00.000Z",
        source: "grant",
      },
    ],
  });
  api.grant.mockReset().mockResolvedValue({});
  api.revokeAdmin.mockReset().mockResolvedValue({ ok: true });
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

async function render(node: ReactNode, path = "/admin", access: AdminAccess = fullAccess) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider i18n={i18n}>
          <MemoryRouter initialEntries={[path]}>
            <AdminAccessProvider access={access}>{node}</AdminAccessProvider>
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    ),
  );
}

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Current location">{location.pathname + location.search}</output>;
}

function button(name: string, scope: ParentNode = container) {
  const found = [...scope.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === name,
  );
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

async function fill(label: string, value: string, scope: ParentNode = container) {
  const field = scope.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `#${label}, [name="${label}"], [aria-label="${label}"]`,
  );
  if (!field) throw new Error(`Missing field ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype,
      "value",
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("opens a user's organization memberships", async () => {
  await render(<AdminUsersPage />);
  await waitFor(() => expect(container.textContent).toContain("Example User"));
  await act(async () => button("View").click());
  await waitFor(() =>
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Example Org"),
  );
  expect(api.user).toHaveBeenCalledWith({ id: "user-1" });
});

it("opens organization members and spaces", async () => {
  await render(<AdminOrganizationsPage />);
  await waitFor(() => expect(container.textContent).toContain("Example Org"));
  await act(async () => button("View").click());
  await waitFor(() =>
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Example Space"),
  );
});

it("offers a direct organizations link only with organization read access", async () => {
  const permissions: AdminPermission[] = ["admin.users.read", "admin.organizations.read"];
  await render(<AdminUsersPage />, "/admin/users", { role: "admin", source: "grant", permissions });
  await waitFor(() => expect(container.textContent).toContain("Example User"));
  const link = [...container.querySelectorAll("a")].find(
    (node) => node.textContent?.trim() === "Organizations",
  );
  expect(link?.getAttribute("href")).toBe("/admin/organizations");
});

it("does not offer the organizations link without organization read access", async () => {
  const permissions: AdminPermission[] = ["admin.users.read"];
  await render(<AdminUsersPage />, "/admin/users", { role: "admin", source: "grant", permissions });
  await waitFor(() => expect(container.textContent).toContain("Example User"));
  expect(
    [...container.querySelectorAll("a")].some(
      (node) => node.getAttribute("href") === "/admin/organizations",
    ),
  ).toBe(false);
});

it("wraps the organization search row on narrow screens", async () => {
  await render(<AdminOrganizationsPage />, "/admin/organizations");
  await waitFor(() => expect(container.textContent).toContain("Example Org"));
  expect(container.querySelector("form")?.className).toContain("flex-wrap");
});

it("formats run duration in the active locale in the list and details", async () => {
  i18n.load("fr", {});
  i18n.activate("fr");
  api.runs.mockResolvedValue({ items: [{ ...run, durationMs: 1500 }], nextCursor: null });
  await render(<AdminRunsPage />, "/admin/runs");
  await waitFor(() => expect(container.textContent).toContain("1,5"));
  await act(async () => button("View details").click());
  expect(container.textContent?.match(/1,5/g)).toHaveLength(2);
});

it("hides run cancellation without the cancel permission", async () => {
  const permissions: AdminPermission[] = ["admin.runs.read"];
  await render(<AdminRunsPage />, "/admin/runs", { role: "admin", source: "grant", permissions });
  await waitFor(() => expect(container.textContent).toContain("Example Bot"));
  expect(
    [...container.querySelectorAll("button")].some((node) => node.textContent === "Cancel run"),
  ).toBe(false);
});

it("never combines a changed user filter with the previous page cursor", async () => {
  await render(<AdminUsersPage />, "/admin/users?cursor=old-users");
  await waitFor(() =>
    expect(api.users).toHaveBeenCalledWith(expect.objectContaining({ cursor: "old-users" })),
  );
  const status = container.querySelector<HTMLSelectElement>('select[aria-label="User status"]');
  if (!status) throw new Error("Missing user status filter");
  await act(async () => {
    status.value = "active";
    status.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitFor(() =>
    expect(api.users).toHaveBeenCalledWith(
      expect.objectContaining({ status: "active", cursor: undefined }),
    ),
  );
  const changedFilterCalls = api.users.mock.calls
    .map(([input]) => input as { status?: string; cursor?: string })
    .filter((input) => input.status === "active");
  expect(changedFilterCalls.length).toBeGreaterThan(0);
  expect(changedFilterCalls.every((input) => input.cursor === undefined)).toBe(true);
});

it("keeps cursor history in the URL and returns through previous pages", async () => {
  api.users.mockImplementation(async (input: { cursor?: string }) => ({
    items: [user],
    nextCursor: input.cursor === "users-page-2" ? "users-page-3" : "users-page-2",
  }));
  await render(
    <>
      <LocationProbe />
      <AdminUsersPage />
    </>,
    "/admin/users",
  );
  await waitFor(() => expect(container.textContent).toContain("Next page"));
  await act(async () => button("Next page").click());
  await waitFor(() =>
    expect(api.users).toHaveBeenCalledWith(expect.objectContaining({ cursor: "users-page-2" })),
  );
  await waitFor(() => expect(container.textContent).toContain("Next page"));
  await act(async () => button("Next page").click());
  await waitFor(() =>
    expect(api.users).toHaveBeenCalledWith(expect.objectContaining({ cursor: "users-page-3" })),
  );
  expect(container.querySelector('[aria-label="Current location"]')?.textContent).toContain(
    "cursor=users-page-3",
  );
  await act(async () => button("Previous page").click());
  await waitFor(() =>
    expect(api.users).toHaveBeenCalledWith(expect.objectContaining({ cursor: "users-page-2" })),
  );
  await act(async () => button("Previous page").click());
  await waitFor(() =>
    expect(container.querySelector('[aria-label="Current location"]')?.textContent).toBe(
      "/admin/users",
    ),
  );
  expect(container.textContent).not.toContain("Previous page");
});

it("requires a reason and cancels an active run", async () => {
  await render(<AdminRunsPage />, "/admin/runs");
  await waitFor(() => expect(container.textContent).toContain("Example Bot"));
  await act(async () => button("View details").click());
  await act(async () => button("Cancel run").click());
  const dialog = container.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Missing confirmation");
  expect(button("Confirm cancellation", dialog).disabled).toBe(true);
  await fill("cancel-reason", "Operator request", dialog);
  await act(async () => button("Confirm cancellation", dialog).click());
  await waitFor(() =>
    expect(api.cancel).toHaveBeenCalledWith({ id: "run-1", reason: "Operator request" }),
  );
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
});

it("shows provider-neutral model usage without connection details", async () => {
  await render(<AdminModelsPage />);
  await waitFor(() => expect(container.textContent).toContain("example-provider"));
  expect(container.textContent).toContain("$4.25");
  expect(container.textContent).not.toContain("apiKey");
});

it("filters platform audit events without exposing private payloads", async () => {
  await render(<AdminAuditPage />, "/admin/audit?scope=platform");
  await waitFor(() => expect(container.textContent).toContain("platform.settings.updated"));
  expect(container.textContent).toContain("Example Admin");
  expect(api.audit).toHaveBeenCalledWith(expect.objectContaining({ scope: "platform" }));
});

it("shows administrator grants read-only without super administrator access", async () => {
  await render(<AdminAdminsPage />, "/admin/admins", {
    role: "admin",
    source: "grant",
    permissions: ["admin.settings.manage"],
  });
  await waitFor(() => expect(container.textContent).toContain("Example User"));
  expect(container.textContent).not.toContain("Grant access");
  expect(container.textContent).not.toContain("Revoke access");
});

it("keeps the administrator grant form behind its action", async () => {
  await render(<AdminAdminsPage />);
  await waitFor(() => expect(container.textContent).toContain("user@example.test"));
  expect(container.textContent).toContain("Grant access");
  expect(container.querySelector("#admin-email")).toBeNull();
});

it("grants only the selected administrator permissions", async () => {
  await render(<AdminAdminsPage />);
  await waitFor(() => expect(container.textContent).toContain("user@example.test"));
  await act(async () => button("Grant access").click());
  await fill("admin-email", "new-admin@example.test");
  const permission = container.querySelector<HTMLInputElement>('input[value="admin.users.read"]');
  if (!permission) throw new Error("Missing permission control");
  await act(async () => permission.click());
  await act(async () =>
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  await waitFor(() =>
    expect(api.grant).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "new-admin@example.test",
        role: "admin",
        permissions: ["admin.users.read"],
      }),
    ),
  );
});

it("revokes an explicit administrator grant", async () => {
  await render(<AdminAdminsPage />);
  await waitFor(() => expect(container.textContent).toContain("user@example.test"));
  await act(async () => button("Revoke access").click());
  const dialog = container.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Missing administrator confirmation");
  await act(async () => button("Confirm revoke", dialog).click());
  await waitFor(() => expect(api.revokeAdmin).toHaveBeenCalledWith({ userId: "user-1" }));
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
});

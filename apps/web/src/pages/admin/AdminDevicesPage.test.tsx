// @vitest-environment jsdom
import type { AdminAccess, AdminPermission } from "@ella/contracts";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ devices: vi.fn(), revoke: vi.fn(), toastError: vi.fn() }));
const listKey = ["admin-devices"];

vi.mock("../../lib/query/rpc", () => {
  const rpc = { admin: { devices: { revoke: api.revoke } } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/query")>()),
  useSpaceQueries: () => ({
    admin: {
      devices: {
        list: {
          key: () => listKey,
          queryOptions: ({ input }: { input: Record<string, unknown> }) => ({
            queryKey: [...listKey, input],
            queryFn: () => api.devices(input),
          }),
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
    FieldLabel: ({ children, ...props }: ComponentProps<"label">) => (
      <label htmlFor="device-revoke-reason" {...props}>
        {children}
      </label>
    ),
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
    OptionSelect: ({
      value,
      options,
      onValueChange,
      "aria-label": label,
    }: {
      value: string | null;
      options: Array<{ value: string; label: string }>;
      onValueChange: (value: string) => void;
      "aria-label": string;
    }) => (
      <select
        aria-label={label}
        value={value ?? ""}
        onChange={(event) => onValueChange(event.target.value)}
      >
        <option value="">All</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    ),
    SectionHeading: ({ children, ...props }: ComponentProps<"h2">) => (
      <h2 {...props}>{children}</h2>
    ),
    Spinner: () => <span role="status">Loading</span>,
    Table: Pass,
    TableBody: Pass,
    TableCell: Pass,
    TableHead: Pass,
    TableHeader: Pass,
    TableRow: Pass,
    Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
    toast: { error: api.toastError },
  };
});

import { AdminDevicesPage } from "./AdminDevicesPage";
import { AdminAccessProvider } from "./admin-access";

const fullAccess: AdminAccess = { role: "super_admin", source: "environment", permissions: [] };

const device = {
  id: "device-1",
  name: "Work laptop",
  platform: "web",
  userId: "user-1",
  userName: "Example user",
  userEmail: "user@example.test",
  lastSeenAt: "2026-11-27T11:59:00.000Z",
  createdAt: "2026-10-01T00:00:00.000Z",
  revokedAt: null,
  online: true,
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  access: AdminAccess = fullAccess,
) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nProvider i18n={i18n}>
          <MemoryRouter>
            <AdminAccessProvider access={access}>
              <AdminDevicesPage />
            </AdminAccessProvider>
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
  await waitFor(() => expect(container.textContent).toContain("Work laptop"));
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
  api.devices.mockReset().mockResolvedValue({ items: [device], nextCursor: null });
  api.revoke.mockReset().mockResolvedValue({ ok: true });
  api.toastError.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(name: string, scope: ParentNode = container) {
  const found = [...scope.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === name,
  );
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

it("lists device identity and liveness without connection addresses or tokens", async () => {
  await render();
  expect(api.devices).toHaveBeenCalledWith({ limit: 50 });
  expect(container.textContent).toContain("user@example.test");
  expect(container.textContent).toContain("Online");
  expect(container.textContent).not.toContain("tokenHash");
  expect(container.textContent).not.toContain("address");
});

it("hides device revocation without the revoke permission", async () => {
  const permissions: AdminPermission[] = ["admin.devices.read"];
  await render(undefined, { role: "admin", source: "grant", permissions });
  expect(container.textContent).toContain("Work laptop");
  expect(
    [...container.querySelectorAll("button")].some((node) => node.textContent === "Revoke"),
  ).toBe(false);
});

it("requires a reason before revoking a device", async () => {
  await render();
  await act(async () => button("Revoke").click());
  const dialog = container.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Missing confirmation");
  const submit = button("Revoke device", dialog);
  expect(submit.disabled).toBe(true);
  await act(async () => submit.click());
  expect(api.revoke).not.toHaveBeenCalled();
});

it("revokes once with the reason and reloads the device list", async () => {
  await render();
  await act(async () => button("Revoke").click());
  const dialog = container.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Missing confirmation");
  const field = dialog.querySelector("textarea");
  if (!field) throw new Error("Missing reason");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      field,
      "Lost laptop",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = button("Revoke device", dialog);
  await act(async () => {
    submit.click();
    submit.click();
  });
  expect(api.revoke).toHaveBeenCalledTimes(1);
  expect(api.revoke).toHaveBeenCalledWith({ id: "device-1", reason: "Lost laptop" });
  await waitFor(() => expect(api.devices).toHaveBeenCalledTimes(2));
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
});

it("shows the server refusal and keeps the confirmation open", async () => {
  api.revoke.mockRejectedValueOnce(new Error("This device is already revoked"));
  await render();
  await act(async () => button("Revoke").click());
  const dialog = container.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Missing confirmation");
  const field = dialog.querySelector("textarea");
  if (!field) throw new Error("Missing reason");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      field,
      "Lost laptop",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    button("Revoke device", dialog).click();
  });
  await waitFor(() => expect(dialog.textContent).toContain("This device is already revoked"));
  expect(button("Revoke device", dialog).disabled).toBe(false);
});

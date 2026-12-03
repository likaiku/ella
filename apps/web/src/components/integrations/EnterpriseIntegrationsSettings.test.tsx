// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  integrations: {
    list: vi.fn(),
    get: vi.fn(),
    overview: vi.fn(),
    health: vi.fn(),
    probe: vi.fn(),
    usage: vi.fn(),
    audit: vi.fn(),
    publish: vi.fn(),
    update: vi.fn(),
    disable: vi.fn(),
    remove: vi.fn(),
    credentials: { begin: vi.fn(), complete: vi.fn(), rotate: vi.fn(), revoke: vi.fn() },
    grants: { create: vi.fn(), remove: vi.fn() },
    mcpServers: { configure: vi.fn(), update: vi.fn(), assign: vi.fn(), unassign: vi.fn() },
  },
  authorization: {
    roles: { list: vi.fn() },
    departments: { list: vi.fn() },
    members: { list: vi.fn() },
  },
  spaces: { list: vi.fn() },
  bots: { list: vi.fn() },
}));
vi.mock("../../lib/query/rpc", async (original) => {
  const clientFor = () => ({
    organizations: api,
    spaces: api.spaces,
    bots: api.bots,
  });
  return {
    ...((await original()) as object),
    rpc: clientFor(),
    createSpaceRpc: clientFor,
    rpcForSpace: clientFor,
    selectedSpaceId: () => "space-work",
  };
});
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return {
    useLingui: () => ({ t, i18n: { locale: "en" } }),
    Trans: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("@ella/ui-web", async () => {
  const { cloneElement, createContext, useContext, useState } = await import("react");
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const MenuContext = createContext<{ open: boolean; setOpen: (open: boolean) => void } | null>(
    null,
  );
  return {
    Card: Box,
    Button: ({ render, ...props }: ComponentProps<"button"> & { render?: ReactNode }) =>
      render ? cloneElement(render as ReactElement, props) : <button type="button" {...props} />,
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Checkbox: ({
      checked,
      onCheckedChange,
      ...props
    }: ComponentProps<"input"> & {
      checked?: boolean;
      onCheckedChange?: (checked: boolean) => void;
    }) => (
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onCheckedChange?.(event.target.checked)}
        {...props}
      />
    ),
    OptionSelect: ({
      value,
      options,
      onValueChange,
      "aria-label": label,
    }: {
      value: string | null;
      options: { value: string; label: string }[];
      onValueChange: (value: string) => void;
      "aria-label"?: string;
    }) => (
      <select
        aria-label={label}
        value={value ?? ""}
        onChange={(event) => onValueChange(event.target.value)}
      >
        <option value="" />
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    ),
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div>{children}</div> : null,
    DialogContent: Box,
    DialogFooter: Box,
    DialogHeader: Box,
    DialogTitle: Box,
    DropdownMenu: ({ children }: { children?: ReactNode }) => {
      const [open, setOpen] = useState(false);
      return <MenuContext.Provider value={{ open, setOpen }}>{children}</MenuContext.Provider>;
    },
    DropdownMenuTrigger: ({ children, "aria-label": label }: ComponentProps<"button">) => {
      const menu = useContext(MenuContext)!;
      return (
        <button
          type="button"
          aria-label={label}
          aria-expanded={menu.open}
          onClick={() => menu.setOpen(!menu.open)}
        >
          {children}
        </button>
      );
    },
    DropdownMenuContent: ({ children }: { children?: ReactNode }) => {
      const menu = useContext(MenuContext)!;
      return menu.open ? <div>{children}</div> : null;
    },
    DropdownMenuItem: ({ children, onClick }: ComponentProps<"button">) => {
      const menu = useContext(MenuContext)!;
      return (
        <button
          type="button"
          onClick={(event) => {
            onClick?.(event);
            menu.setOpen(false);
          }}
        >
          {children}
        </button>
      );
    },
    Field: Box,
    FieldGroup: Box,
    FieldLabel: ({ children, htmlFor }: ComponentProps<"label">) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    AlertDialog: Box,
    AlertDialogAction: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogCancel: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogContent: Box,
    AlertDialogDescription: Box,
    AlertDialogFooter: Box,
    AlertDialogHeader: Box,
    AlertDialogTitle: Box,
  };
});
vi.mock("../../lib/auth/auth", () => ({ authClient: { $store: { notify: vi.fn() } } }));

import { QueryClientProvider } from "@tanstack/react-query";
import { QueryUserProvider, queryClient } from "../../lib/query/query";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { EnterpriseIntegrationDetail } from "./EnterpriseIntegrationDetail";
import { EnterpriseIntegrationsSettings } from "./EnterpriseIntegrationsSettings";

const organization = {
  id: "org-work",
  name: "Work",
  kind: "enterprise" as const,
  defaultSpaceId: "space-work",
  spaceIds: ["space-work"],
  canManage: true,
  role: "owner" as const,
  memberCount: 2,
};

const integration = {
  id: "integration-1",
  organizationId: "org-work",
  kind: "mcp" as const,
  catalogKey: "remote-mcp",
  providerIdentity: "mcp.example.test",
  name: "Shared MCP",
  status: "pending" as const,
  configRevision: 1,
  safetyConfig: {},
  createdBy: "user-a",
  updatedBy: "user-a",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const credential = {
  id: "credential-1",
  organizationId: "org-work",
  integrationId: "integration-1",
  credentialType: "api_key" as const,
  status: "active" as const,
  version: 1,
  expiresAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  rotatedAt: null,
  lastUsedAt: null,
};
const server = {
  id: "server-1",
  organizationId: "org-work",
  integrationId: "integration-1",
  name: "Shared MCP",
  description: "",
  transport: "streamable_http" as const,
  endpoint: "https://mcp.example.test/mcp",
  enabled: true,
  revision: 1,
  health: {
    status: "unknown" as const,
    message: null,
    code: null,
    toolCount: null,
    checkedAt: null,
  },
  assignments: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const health = {
  integrationId: "integration-1",
  name: "Shared MCP",
  kind: "mcp" as const,
  status: "pending" as const,
  credentials: [{ credentialType: "api_key", status: "active", version: 1, expiresAt: null }],
  mcpHealth: server.health,
  lastProbeAt: null,
  toolCount: null,
  window: {
    hours: 24,
    calls: 2,
    succeeded: 1,
    failed: 1,
    denied: 0,
    p50Ms: 40,
    p95Ms: 120,
    sampled: false,
  },
};
const detail = {
  integration,
  createdByName: "Ada",
  updatedByName: "Ada",
  credentials: [credential],
  grants: [],
  mcpServer: server,
  toolCount: null,
  lastUsedAt: null,
};
const event = {
  id: "event-1",
  organizationId: "org-work",
  spaceId: "space-work",
  actorType: "user",
  actorId: "user-a",
  action: "organization.integration.created",
  targetType: "organization_integration",
  targetId: "integration-1",
  targetLabel: "Shared MCP",
  outcome: "success",
  metadata: {},
  createdAt: "2026-01-01T00:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  vi.clearAllMocks();
  api.integrations.list.mockResolvedValue([integration]);
  api.integrations.get.mockResolvedValue(detail);
  api.integrations.overview.mockResolvedValue({
    counts: {
      installed: 1,
      connected: 0,
      pending: 1,
      disabled: 0,
      error: 0,
      agents: 0,
      grants: 0,
    },
    window: health.window,
    attention: { expiringCredentials: 0, failingIntegrations: 0 },
    recentRotations: [],
  });
  api.integrations.health.mockResolvedValue([health]);
  api.integrations.probe.mockResolvedValue(health);
  api.integrations.audit.mockResolvedValue({ events: [event], nextCursor: null });
  api.integrations.publish.mockResolvedValue({ ...integration, status: "connected" });
  api.integrations.disable.mockResolvedValue({ ...integration, status: "disabled" });
  api.integrations.update.mockResolvedValue(integration);
  api.integrations.remove.mockResolvedValue({ id: integration.id });
  api.integrations.grants.create.mockResolvedValue({ id: "grant-1" });
  api.integrations.grants.remove.mockResolvedValue({ id: "grant-1" });
  api.integrations.mcpServers.assign.mockResolvedValue(server);
  api.integrations.mcpServers.unassign.mockResolvedValue({ ok: true });
  api.integrations.mcpServers.update.mockResolvedValue(server);
  api.integrations.credentials.begin.mockResolvedValue(credential);
  api.integrations.credentials.complete.mockResolvedValue(credential);
  api.integrations.credentials.rotate.mockResolvedValue(credential);
  api.integrations.credentials.revoke.mockResolvedValue(credential);
  api.authorization.roles.list.mockResolvedValue([]);
  api.authorization.departments.list.mockResolvedValue([]);
  api.authorization.members.list.mockResolvedValue([
    {
      memberId: "member-ada",
      userId: "user-ada",
      name: "Ada Lovelace",
      email: "ada@example.test",
      roleIds: [],
      departmentIds: [],
    },
  ]);
  api.spaces.list.mockResolvedValue({ activeSpaceId: "space-work", spaces: [] });
  api.bots.list.mockResolvedValue([]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function renderPage(children: ReactNode) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <QueryUserProvider value="user-a">
          <SpaceRpcProvider spaceId="space-work">{children}</SpaceRpcProvider>
        </QueryUserProvider>
      </QueryClientProvider>,
    ),
  );
  await act(flush);
}
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === label);
const namedButton = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

describe("enterprise integration console", () => {
  it("lists integrations with their status and opens one", async () => {
    await renderPage(
      <EnterpriseIntegrationsSettings organization={organization} onBack={() => {}} />,
    );
    expect(container.textContent).toContain("Shared MCP");
    expect(container.textContent).toContain("MCP server");
    expect(container.textContent).toContain("Not published");
    await act(async () => namedButton("Open Shared MCP")?.click());
    await act(flush);
    expect(api.integrations.get).toHaveBeenCalledWith({
      organizationId: "org-work",
      id: "integration-1",
    });
    expect(container.textContent).toContain("https://mcp.example.test/mcp");
  });

  it("publishes only once a credential is active, and says so", async () => {
    await renderPage(
      <EnterpriseIntegrationDetail
        organization={organization}
        integrationId="integration-1"
        onBack={() => {}}
      />,
    );
    expect(container.textContent).toContain("Ready");
    const publish = button("Publish to agents");
    expect(publish).toBeTruthy();
    await act(async () => publish?.click());
    await act(flush);
    expect(api.integrations.publish).toHaveBeenCalledWith({
      organizationId: "org-work",
      id: "integration-1",
    });
  });

  it("hides publish when the credential is revoked", async () => {
    api.integrations.get.mockResolvedValue({
      ...detail,
      credentials: [{ ...credential, status: "revoked" }],
    });
    await renderPage(
      <EnterpriseIntegrationDetail
        organization={organization}
        integrationId="integration-1"
        onBack={() => {}}
      />,
    );
    expect(button("Publish to agents")).toBeFalsy();
    expect(container.textContent).toContain("Not added");
  });

  it("shows revoked access even when the last probe succeeded", async () => {
    const at = "2026-10-30T00:00:00.000Z";
    api.integrations.health.mockResolvedValue([
      {
        ...health,
        condition: "revoked",
        mcpHealth: { ...health.mcpHealth, status: "ok", condition: "healthy", lastSuccessAt: at },
      },
    ]);
    await renderPage(
      <EnterpriseIntegrationDetail
        organization={organization}
        integrationId="integration-1"
        onBack={() => {}}
      />,
    );
    const summary = container.querySelector('[data-testid="integration-health"]');
    expect(summary?.textContent).toContain("Access revoked");
    expect(summary?.textContent).toContain("Last successful check");
    expect(summary?.querySelector("time")?.getAttribute("datetime")).toBe(at);
  });

  it("adds a grant for the chosen member and mode", async () => {
    await renderPage(
      <EnterpriseIntegrationDetail
        organization={organization}
        integrationId="integration-1"
        onBack={() => {}}
      />,
    );
    const add = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Add",
    );
    expect(add).toBeTruthy();
    await act(async () => add?.click());
    await act(flush);
    const who = container.querySelector<HTMLSelectElement>('select[aria-label="Who"]')!;
    await act(async () => {
      who.value = "member";
      who.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const name = container.querySelector<HTMLSelectElement>('select[aria-label="Name"]')!;
    await act(async () => {
      name.value = "user-ada";
      name.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const submit = container.querySelector<HTMLButtonElement>('form button[type="submit"]');
    await act(async () => submit?.click());
    await act(flush);
    expect(api.integrations.grants.create).toHaveBeenCalledWith({
      organizationId: "org-work",
      integrationId: "integration-1",
      principalType: "member",
      principalId: "user-ada",
      permissionMode: "allow",
      allowedTools: [],
    });
  });
});

// @vitest-environment jsdom

import type { BotMcpServerEntry, McpServer } from "@ella/contracts";
import { flush } from "@ella/core/test-async";
import type * as UiWeb from "@ella/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  mcp: {
    servers: { forBot: vi.fn() },
    assignments: { approve: vi.fn(), remove: vi.fn(), replace: vi.fn() },
  },
}));

const connect = vi.hoisted(() => ({
  connectMcpEndpoint: vi.fn(),
  connectMcpOauth: vi.fn(),
}));

vi.mock("../../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("../../../lib/integrations/mcp-connect", () => connect);
vi.mock("../../../components/integrations/McpServerHealthLine", () => ({
  McpServerHealthLine: () => null,
}));
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@ella/ui-web", async (importOriginal) => ({
  SectionHeading: ({ variant, ...props }: ComponentProps<"h3"> & { variant?: string }) => (
    <h3 data-variant={variant} {...props} />
  ),
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Spinner: (await importOriginal<typeof UiWeb>()).Spinner,
}));

import { BotMcpServers } from "./bot-mcp-servers";

function server(id: string, name: string, overrides: Partial<McpServer> = {}): McpServer {
  return {
    id,
    spaceId: "space-1",
    slug: id,
    name,
    description: "",
    transport: "streamable_http",
    endpoint: `https://${id}.example.test/mcp`,
    command: null,
    hasArgs: false,
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
    hasSecret: false,
    oauthStatus: "none",
    oauthClientId: null,
    health: { status: "ok", message: null, toolCount: 2, checkedAt: null },
    enabled: true,
    verbatimResults: false,
    revision: 1,
    allBots: false,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

const entries: BotMcpServerEntry[] = [
  { server: server("assigned", "Assigned"), access: "bot" },
  { server: server("shared", "Shared"), access: "all_bots" },
  { server: server("org", "Org"), access: "organization" },
  { server: server("free", "Free"), access: "available" },
];

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.mcp.servers.forBot.mockResolvedValue({ servers: entries });
  api.mcp.assignments.approve.mockResolvedValue({});
  api.mcp.assignments.remove.mockResolvedValue({ ok: true });
  api.mcp.assignments.replace.mockResolvedValue([]);
  connect.connectMcpEndpoint.mockResolvedValue("connected");
  connect.connectMcpOauth.mockResolvedValue("connected");
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.clearAllMocks();
});

async function render() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BotMcpServers botId="bot-1" />
      </QueryClientProvider>,
    );
  });
  await act(flush);
}

function setField(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("BotMcpServers", () => {
  it("lists the servers the bot reaches, with how it reaches them", async () => {
    await render();
    const rows = [...container.querySelectorAll('[data-testid="bot-mcp-server"]')];
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Assigned"),
      expect.stringContaining("All bots"),
      expect.stringContaining("Organization"),
    ]);
    expect(api.mcp.servers.forBot).toHaveBeenCalledWith({ botId: "bot-1" }, expect.anything());
  });

  it("adds an existing server to this bot", async () => {
    await render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Add MCP server"]')?.click();
    });
    const add = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Add",
    );
    expect(add).toBeDefined();
    await act(async () => add?.click());
    expect(api.mcp.assignments.approve).toHaveBeenCalledWith({ botId: "bot-1", serverId: "free" });
  });

  it("stops using a server without dropping the others", async () => {
    await render();
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[aria-label="Stop using Assigned in this bot"]')
        ?.click();
    });
    expect(api.mcp.assignments.remove).toHaveBeenCalledWith({
      botId: "bot-1",
      serverId: "assigned",
    });
    expect(api.mcp.assignments.replace).not.toHaveBeenCalled();
  });

  it("connects a new server to this bot only", async () => {
    await render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Add MCP server"]')?.click();
    });
    const endpoint = container.querySelector<HTMLInputElement>('[aria-label="Server URL"]');
    expect(endpoint).not.toBeNull();
    await act(async () => setField(endpoint!, "https://docs.example.test/mcp"));
    const form = container.querySelector("form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(connect.connectMcpEndpoint).toHaveBeenCalledWith({
      name: "docs.example.test",
      endpoint: "https://docs.example.test/mcp",
      botId: "bot-1",
      botOnly: true,
    });
  });
});

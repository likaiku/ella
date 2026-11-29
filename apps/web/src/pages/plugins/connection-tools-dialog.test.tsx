// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ setAllowedTools: vi.fn(), tools: vi.fn() }));
const toolsKey = ["connections-tools"];

vi.mock("../../lib/query/rpc", () => {
  const rpc = { connections: { setAllowedTools: api.setAllowedTools } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/query")>()),
  useSpaceQueries: () => ({
    connections: {
      list: { key: () => ["connections"] },
      tools: {
        queryOptions: () => ({ queryKey: toolsKey, queryFn: () => api.tools() }),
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
vi.mock("@ella/core", () => ({ appToolLabel: (name: string) => name }));
vi.mock("@ella/ui-web", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Button = ({ size: _size, ...props }: ComponentProps<"button"> & { size?: string }) => (
    <button type="button" {...props} />
  );
  const Checkbox = ({
    checked,
    onCheckedChange,
  }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
  }) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(event) => onCheckedChange(event.target.checked)}
    />
  );
  return {
    Button,
    Checkbox,
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div>{children}</div> : null,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
    Spinner: () => <span role="status">Loading</span>,
  };
});

import { ConnectionToolsDialog } from "./connection-tools-dialog";

const item = {
  connectorId: "composio",
  slug: "gmail",
  name: "Gmail",
  logo: null,
  connected: true,
  noAuth: false,
};
const connection = {
  id: "connection-1",
  connectorId: "composio",
  provider: "gmail",
  displayName: "Work mail",
  status: "connected" as const,
  capabilities: [],
  allowedTools: [],
  createdAt: "2026-11-01T00:00:00.000Z",
};
const tools = [
  { name: "send_email", description: "Send a message", allowed: true },
  { name: "read_email", description: "Read a message", allowed: true },
];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider i18n={i18n}>
          <ConnectionToolsDialog
            item={item}
            connection={connection}
            open
            onClose={() => undefined}
            onSaved={() => undefined}
          />
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(container.querySelectorAll("input").length).toBe(2));
  });
}

function checkbox(index: number) {
  const box = container.querySelectorAll("input")[index];
  if (!box) throw new Error(`Missing checkbox ${index}`);
  return box as HTMLInputElement;
}

function saveButton() {
  const button = [...container.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === "Save",
  );
  if (!button) throw new Error("Missing save button");
  return button;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  api.tools.mockReset().mockResolvedValue(tools);
  api.setAllowedTools.mockReset().mockResolvedValue({ allowedTools: ["send_email"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("starts with every tool allowed and stores only the tools left unchecked", async () => {
  await render();
  expect([...container.querySelectorAll("input")].every((box) => box.checked)).toBe(true);

  await act(async () => {
    checkbox(1).click();
  });
  await act(async () => saveButton().click());

  expect(api.setAllowedTools).toHaveBeenCalledWith({
    connectionId: "connection-1",
    tools: ["send_email"],
  });
});

it("clears the restriction when every tool stays allowed", async () => {
  await render();
  await act(async () => saveButton().click());

  expect(api.setAllowedTools).toHaveBeenCalledWith({ connectionId: "connection-1", tools: [] });
});

it("refuses to save an account no tool at all", async () => {
  await render();
  await act(async () => {
    checkbox(0).click();
  });
  await act(async () => {
    checkbox(1).click();
  });

  expect(container.textContent).toContain("Choose at least one tool.");
  expect(saveButton().disabled).toBe(true);
});

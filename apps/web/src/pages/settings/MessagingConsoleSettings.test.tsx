// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const messaging = vi.hoisted(() => ({
  installations: {
    list: vi.fn(async () => ({
      available: true,
      installations: [
        {
          id: "installation-1",
          provider: "slack",
          workspaceName: "Acme",
          botId: "bot-1",
          botName: "Chief",
          status: "active",
          healthStatus: "healthy",
          healthCheckedAt: null,
        },
      ],
    })),
    setStatus: vi.fn(async () => ({})),
    checkHealth: vi.fn(async () => ({})),
  },
  routing: {
    list: vi.fn(async () => [
      {
        id: "policy-1",
        connectionId: null,
        priority: 5,
        enabled: true,
        version: 2,
        rules: [{ kind: "default_agent", botId: "bot-1", enabled: true }],
      },
    ]),
    save: vi.fn(async () => ({})),
  },
  conversations: {
    list: vi.fn(async () => ({
      conversations: [
        {
          id: "conversation-1",
          provider: "slack",
          name: "Support",
          botId: "bot-1",
          botName: "Chief",
          takeoverStatus: "waiting_human",
          takeoverExpiresAt: null,
          lastMessageAt: null,
        },
      ],
    })),
    takeover: vi.fn(async () => ({})),
    release: vi.fn(async () => ({})),
  },
  stats: vi.fn(async () => ({
    windowDays: 7,
    inbound: 12,
    outbound: 8,
    averageResponseSeconds: 42,
  })),
}));

const api = vi.hoisted(() => ({
  messaging,
  bots: { list: vi.fn(async () => [{ id: "bot-1", name: "Chief" }]) },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce(
      (text, part, index) => `${text}${index > 0 ? String(values[index - 1]) : ""}${part}`,
      "",
    );
  return {
    useLingui: () => ({ t }),
    Trans: ({ children }: { children?: ReactNode }) => children,
  };
});
vi.mock("@ella/ui-web", async (importOriginal) => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ...(await importOriginal<typeof import("@ella/ui-web")>()),
    Button: ({ children, onClick, disabled }: ComponentProps<"button">) => (
      <button type="button" disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
    Card: Pass,
  };
});

import { MessagingConsoleSettings } from "./MessagingConsoleSettings";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MessagingConsoleSettings />
      </QueryClientProvider>,
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(0));
}

function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  );
  if (!button) throw new Error(`no ${label} button`);
  return button;
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("opens the console with channels, routing, conversations and the week's stats", async () => {
  await render();

  const text = container.textContent ?? "";
  expect(text).toContain("Channels");
  expect(text).toContain("Acme");
  expect(text).toContain("Healthy");
  expect(text).toContain("Routing");
  expect(text).toContain("Route to Chief");
  expect(text).toContain("Conversations");
  expect(text).toContain("Waiting for a person");
  expect(text).toContain("12 received, 8 replies");
  expect(text).toContain("average reply 42s");
});

it("takes a conversation over from the workbench", async () => {
  await render();
  await act(async () => click("Take over").click());
  expect(messaging.conversations.takeover).toHaveBeenCalledWith({
    conversationId: "conversation-1",
  });
});

it("asks for a channel health check", async () => {
  await render();
  await act(async () => click("Check health").click());
  expect(messaging.installations.checkHealth).toHaveBeenCalledWith({ id: "installation-1" });
});

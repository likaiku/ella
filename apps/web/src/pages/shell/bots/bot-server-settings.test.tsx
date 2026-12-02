// @vitest-environment jsdom

import type { BotServerConnectInput, EllaDesktop } from "@ella/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BotServerSettings } from "./bot-server-settings";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

vi.mock("./bot-settings-sections", () => ({
  PanelSection: ({ label, children }: { label: ReactNode; children?: ReactNode }) => (
    <section>
      <h2>{label}</h2>
      {children}
    </section>
  ),
}));

vi.mock("@ella/ui-web", () => ({
  Button: ({ children, ...props }: ComponentProps<"button">) => (
    <button {...props}>{children}</button>
  ),
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  OptionSelect: ({
    options,
    value,
    onValueChange,
    ...props
  }: {
    options: ReadonlyArray<{ value: string; label: string }>;
    value: string;
    onValueChange: (value: string) => void;
  } & ComponentProps<"select">) => (
    <select {...props} value={value} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const FINGERPRINT = "SHA256:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const NOTHING = { config: null, metrics: null, error: null };
const config = {
  host: "web-1.example",
  port: 22,
  username: "deploy",
  authMethod: "password" as const,
  fingerprint: FINGERPRINT,
  savedAt: "2026-01-02T03:04:05.000Z",
};
const metrics = {
  checkedAt: "2026-01-02T03:04:05.000Z",
  host: "web-1",
  os: "Ubuntu 24.04.1 LTS",
  kernel: "Linux 6.8.0",
  cpuCores: 8,
  cpuPercent: 12,
  memoryUsedBytes: 2_000_000_000,
  memoryTotalBytes: 8_000_000_000,
  diskUsedBytes: 10_000_000_000,
  diskTotalBytes: 100_000_000_000,
  loadAverage: [0.1, 0.2, 0.3] as [number, number, number],
  uptimeSeconds: 7_200,
};

let root: Root;
let container: HTMLElement;

function bridge(overrides: Partial<NonNullable<EllaDesktop["botServers"]>> = {}) {
  return {
    state: vi.fn(async () => ({ config, metrics, error: null })),
    connect: vi.fn(async () => ({ status: "failed" as const, message: "unused" })),
    refresh: vi.fn(async () => ({ config, metrics, error: null })),
    disconnect: vi.fn(async () => undefined),
    ...overrides,
  };
}

async function render(botServers?: NonNullable<EllaDesktop["botServers"]>) {
  window.ellaDesktop = (botServers ? { botServers } : {}) as unknown as EllaDesktop;
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <BotServerSettings botId="bot-a" />
      </QueryClientProvider>,
    ),
  );
  return container;
}

async function typeInto(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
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

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function text() {
  return container.textContent ?? "";
}

function button(label: string) {
  return [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete window.ellaDesktop;
  vi.unstubAllGlobals();
});

it("renders nothing where the app provides no bridge", async () => {
  await render();
  expect(text()).toBe("");
});

it("shows the server and what it reports", async () => {
  await render(bridge());
  expect(text()).toContain("deploy@web-1.example");
  expect(text()).toContain("12%");
  expect(text()).toContain("8");
  expect(text()).toContain("1.9 GB / 7.5 GB");
  expect(text()).toContain("9.3 GB / 93.1 GB");
  expect(text()).toContain("0.10 0.20 0.30");
  expect(text()).toContain("2h 0m");
});

it("asks for the address, then approves the server's key before saving", async () => {
  const connect = vi.fn(async (_botId: string, input: BotServerConnectInput) =>
    input.fingerprint === undefined
      ? { status: "unverified" as const, fingerprint: FINGERPRINT, known: null }
      : { status: "connected" as const, state: { config, metrics, error: null } },
  );
  await render(bridge({ state: vi.fn(async () => NOTHING), connect }));

  await typeInto(
    container.querySelector('input[id$="-host"]') as HTMLInputElement,
    "web-1.example",
  );
  await typeInto(container.querySelector('input[id$="-username"]') as HTMLInputElement, "deploy");
  await choose(container.querySelector('select[id$="-auth"]') as HTMLSelectElement, "password");
  await typeInto(container.querySelector('input[id$="-password"]') as HTMLInputElement, "hunter2");
  const form = container.querySelector("form") as HTMLFormElement;
  await act(async () => {
    form.requestSubmit();
  });

  expect(text()).toContain(FINGERPRINT);
  expect(connect.mock.calls[0]?.[1]).toMatchObject({
    host: "web-1.example",
    port: 22,
    username: "deploy",
    authMethod: "password",
    password: "hunter2",
  });

  await act(async () => button("Trust and connect")?.click());

  expect(connect.mock.calls[1]?.[1]).toMatchObject({ fingerprint: FINGERPRINT });
  expect(text()).toContain("deploy@web-1.example");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("reports what stopped a connection", async () => {
  await render(
    bridge({
      state: vi.fn(async () => NOTHING),
      connect: vi.fn(async () => ({
        status: "failed" as const,
        message: "Nothing is listening on that port.",
      })),
    }),
  );
  await typeInto(
    container.querySelector('input[id$="-host"]') as HTMLInputElement,
    "web-1.example",
  );
  await typeInto(container.querySelector('input[id$="-username"]') as HTMLInputElement, "deploy");
  await typeInto(
    container.querySelector('textarea[id$="-key"]') as HTMLTextAreaElement,
    "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
  );
  await act(async () => {
    (container.querySelector("form") as HTMLFormElement).requestSubmit();
  });

  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Nothing is listening on that port.",
  );
});

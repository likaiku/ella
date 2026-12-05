// @vitest-environment jsdom

import type { BusinessBotSettings } from "@ella/contracts";
import { flush } from "@ella/core/test-async";
import type * as UiWeb from "@ella/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  business: {
    settings: { get: vi.fn(), saveProfile: vi.fn(), saveApprovalModes: vi.fn() },
    metrics: vi.fn(),
  },
}));

vi.mock("../../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@ella/ui-web", async (importOriginal) => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  OptionSelect: ({
    value,
    onValueChange,
    options,
    ...rest
  }: {
    value: string;
    onValueChange: (value: string) => void;
    options: ReadonlyArray<{ value: string; label: string }>;
  } & { "aria-label"?: string }) => (
    <select {...rest} value={value} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
  SectionHeading: (await importOriginal<typeof UiWeb>()).SectionHeading,
}));

import { BotBusinessSettings } from "./bot-business-settings";

const settings: BusinessBotSettings = {
  profile: {
    versionNumber: 2,
    status: "DRAFT",
    profile: {
      schemaVersion: 1,
      businessDomain: "customer_support",
      role: "Support agent",
      objectives: ["Answer product questions"],
      responsibilities: ["Read mock orders"],
      constraints: ["Never refund"],
      escalationRules: [{ condition: "Asks for a refund", target: "HUMAN" }],
      responsePolicy: { requireSources: true },
    },
  },
  approvalModes: {
    READ_ONLY: "AUTO",
    LOW_RISK_WRITE: "AUTO",
    HIGH_RISK_WRITE: "SINGLE",
    FINANCIAL: "DUAL",
    EXTERNAL_COMMUNICATION: "SINGLE",
  },
  capabilities: ["FAQ", "Order lookup", "Create tickets"],
  unavailableActions: ["Refunds", "Charges"],
  canEditProfile: true,
  canEditPolicy: true,
  canReadMetrics: true,
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.business.settings.get.mockResolvedValue(settings);
  api.business.settings.saveProfile.mockResolvedValue(settings);
  api.business.settings.saveApprovalModes.mockResolvedValue(settings.approvalModes);
  api.business.metrics.mockResolvedValue({
    spaceId: "space-1",
    generatedAt: "2026-12-05T00:00:00.000Z",
    callVolume: { source: "run", availability: "available", value: 12 },
    taskCompletionRate: { source: "ticket", availability: "available", value: 0.75 },
    humanTakeoverRate: { source: "ticket", availability: "unavailable", reason: "no_observations" },
    averageHandlingMs: {
      source: "ticket",
      availability: "unavailable",
      reason: "no_observations",
    },
    firstResponseMs: { source: "run", availability: "unavailable", reason: "no_observations" },
    failureRate: { source: "run", availability: "unavailable", reason: "no_observations" },
    toolSuccessRate: { source: "effect", availability: "unavailable", reason: "no_observations" },
    approvalWaitMs: { source: "effect", availability: "unavailable", reason: "no_observations" },
    costPerTask: { source: "usage", availability: "unavailable", reason: "no_observations" },
    satisfaction: { source: "rating", availability: "available", value: 4.5 },
  });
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
        <BotBusinessSettings botId="bot-1" />
      </QueryClientProvider>,
    );
  });
  await act(flush);
}

function button(label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent === label,
  );
}

describe("BotBusinessSettings", () => {
  it("shows the profile, capabilities, approvals, and this Space's numbers", async () => {
    await render();
    const text = container.textContent ?? "";
    expect(text).toContain("Support agent");
    expect(text).toContain("Draft");
    expect(text).toContain("Answer product questions");
    expect(text).toContain("Asks for a refund");
    expect(text).toContain("Order lookup");
    expect(text).toContain("Refunds");
    await vi.waitFor(() => expect(container.textContent).toContain("12"));
    await vi.waitFor(() => expect(container.textContent).toContain("75%"));
    await vi.waitFor(() => expect(container.textContent).toContain("4.5"));
    expect(container.textContent).not.toContain("mock_order_query");
  });

  it("saves an edited profile as a draft through the client", async () => {
    await render();
    await act(async () => button("Edit")?.click());
    const role = container.querySelector<HTMLInputElement>("#bot-1-business-role");
    expect(role).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(role!, "Senior support agent");
      role!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save")?.click());
    await act(flush);
    expect(api.business.settings.saveProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: "bot-1",
        profile: expect.objectContaining({
          role: "Senior support agent",
          businessDomain: "customer_support",
        }),
      }),
    );
  });

  it("saves a changed approval mode for the Space", async () => {
    await render();
    const selects = [...container.querySelectorAll<HTMLSelectElement>("select")];
    const highRisk = selects.find(
      (select) => select.getAttribute("aria-label") === "High-risk changes",
    );
    await act(async () => {
      highRisk!.value = "DUAL";
      highRisk!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(api.business.settings.saveApprovalModes).toHaveBeenCalledWith({
      approvalModes: { ...settings.approvalModes, HIGH_RISK_WRITE: "DUAL" },
    });
  });

  it("hides when the bot has no business profile or capabilities", async () => {
    api.business.settings.get.mockResolvedValue({
      ...settings,
      profile: null,
      capabilities: [],
      unavailableActions: [],
    });
    await render();
    expect(container.textContent).toBe("");
  });
});

// @vitest-environment jsdom

import type { Bot } from "@ella/contracts";
import { flush } from "@ella/core/test-async";
import type * as UiWeb from "@ella/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../lib/query/rpc", () => {
  const rpc = {
    // No earlier versions of the computer's files to restore.
    computer: { homeVersions: vi.fn(async () => []) },
    bots: {
      update: vi.fn(),
      // This server receives no email, so the panel offers no address.
      emailAddress: vi.fn(async () => null),
    },
    // The bot reaches no MCP server in these tests.
    mcp: { servers: { forBot: vi.fn(async () => ({ servers: [] })) } },
  };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
  };
});
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@ella/ui-web", async (importOriginal) => {
  const {
    BeuiCollapsibleIndicator,
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
    OptionSelect,
  } = await importOriginal<typeof UiWeb>();
  const { createContext, useContext } = await import("react");
  const PopoverOpen = createContext<(open: boolean) => void>(() => undefined);
  return {
    BeuiCollapsibleIndicator,
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
    useCopyText: () => [false, () => {}],
    SectionHeading: ({
      variant: _variant,
      ...props
    }: ComponentProps<"h3"> & { variant?: string }) => <h3 {...props} />,
    Button: ({
      variant: _variant,
      size: _size,
      ...props
    }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
      <button type="button" {...props} />
    ),
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
    Spinner: (props: ComponentProps<"span">) => <span {...props} />,
    OptionSelect,
    Switch: ({
      onCheckedChange,
      checked,
      ...props
    }: ComponentProps<"button"> & {
      checked?: boolean;
      onCheckedChange?: (checked: boolean) => void;
    }) => (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onCheckedChange?.(!checked)}
        {...props}
      />
    ),
    DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
      <button type="button">{children}</button>
    ),
    DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    DropdownMenuItem: ({
      variant: _variant,
      ...props
    }: ComponentProps<"button"> & { variant?: string }) => <button type="button" {...props} />,
    Popover: ({
      onOpenChange,
      children,
    }: {
      onOpenChange: (open: boolean) => void;
      children: ReactNode;
    }) => <PopoverOpen.Provider value={onOpenChange}>{children}</PopoverOpen.Provider>,
    PopoverTrigger: (props: ComponentProps<"button">) => {
      const setOpen = useContext(PopoverOpen);
      return <button type="button" {...props} onClick={() => setOpen(true)} />;
    },
    PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    Command: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    CommandList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    CommandEmpty: () => null,
    CommandGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    CommandItem: ({
      value,
      onSelect,
      ...props
    }: Omit<ComponentProps<"button">, "onSelect"> & { value: string; onSelect: () => void }) => (
      <button type="button" role="option" data-value={value} onClick={onSelect} {...props} />
    ),
    ListSearchInput: () => null,
  };
});
vi.mock("../../../components/pages/PagesList", () => ({ PagesList: () => null }));
vi.mock("./avatar-studio-popover", () => ({
  AvatarStudioPopover: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (value: string) => void;
  }) => (
    <button
      type="button"
      aria-label="Avatar color"
      data-color={value}
      onClick={() => onChange(value === "blue" ? "ink" : "blue")}
    />
  ),
}));
vi.mock("../../space/ScratchpadSection", () => ({ ScratchpadSection: () => <h3>Open work</h3> }));
vi.mock("../../space/KnowledgeSection", () => ({
  KnowledgeSection: () => <h3>Memory and skills</h3>,
}));

import { rpc } from "../../../lib/query/rpc";
import { stubIntersectionObserver } from "../test-intersection-observer";
import { BotSettings } from "./bot-panel";

const longInstructions = "I".repeat(4_000);

function bot(description = "Billing", overrides: Partial<Bot> = {}): Bot {
  return {
    id: "bot-1",
    spaceId: "space-1",
    name: "Ada",
    title: "Helper",
    description,
    instructions: longInstructions,
    color: "ink",
    notifyOnFinish: true,
    pinned: false,
    sectionId: null,
    archivedAt: null,
    unread: false,
    parentBotId: null,
    memoryScope: null,
    threadId: "thread-1",
    preview: "",
    status: "idle",
    runErrorId: null,
    computerMode: "team",
    updatedAt: "2026-09-01T00:00:00.000Z",
    createdAt: "2026-09-01T00:00:00.000Z",
    voiceId: null,
    autoSpeak: false,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    teamChatAmbientEnabled: false,
    teamChatRules: "",
    fleetManagement: true,
    replyMode: "chat",
    disabledBuiltinTools: [],
    webhookConfigured: false,
    spawnKey: null,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
const onSave = vi.fn(
  async (_patch: Parameters<ComponentProps<typeof BotSettings>["onSave"]>[0]) => undefined,
);
const onExport = vi.fn(async () => undefined);

async function render(description = "Billing", overrides: Partial<Bot> = {}) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <BotSettings
            bot={bot(description, overrides)}
            onSave={onSave}
            onExport={onExport}
            onClear={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await act(flush);
}

function descriptionField(): HTMLTextAreaElement {
  const textarea =
    container.querySelector<HTMLTextAreaElement>('textarea[id$="-description"]') ??
    container.querySelector("textarea");
  if (!textarea) throw new Error("Missing description field");
  return textarea;
}

async function setDescription(value: string) {
  const textarea = descriptionField();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      textarea,
      value,
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Leaves the description field, which saves the whole profile at once. */
async function saveProfile() {
  await act(async () => {
    descriptionField().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await act(flush);
}

async function openSettings() {
  await act(async () => settingsButton().click());
}

function settingsButton() {
  return container.querySelector<HTMLButtonElement>(
    '[data-testid="bot-settings-advanced"] button',
  )!;
}

beforeEach(() => {
  stubIntersectionObserver();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onSave.mockReset().mockResolvedValue(undefined);
  onExport.mockReset().mockResolvedValue(undefined);
  vi.mocked(rpc.bots.update).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the profile and folds the settings away", async () => {
  await render("Billing");
  expect(container.querySelector('[data-testid="bot-profile-header"]')?.textContent).toContain(
    "Ada",
  );
  expect(container.querySelector('input[aria-label="Name"]')).toBeNull();
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(
    [...container.querySelectorAll("button")].some((button) => button.textContent === "Save"),
  ).toBe(false);
  const settings = container.querySelector<HTMLElement>(
    '[data-testid="bot-settings-advanced"] [data-slot="collapsible-content"]',
  )!;
  expect(settingsButton().getAttribute("aria-expanded")).toBe("false");
  expect(settings.hidden).toBe(true);
  await openSettings();
  expect(settingsButton().getAttribute("aria-expanded")).toBe("true");
  expect(settingsButton().getAttribute("aria-controls")).toBe(settings.id);
  expect(settings.hidden).toBe(false);
  expect(settings.querySelector('textarea[id$="-instructions"]')).toBeNull();
  expect(settings.querySelector('[data-testid="bot-settings-tools"]')).toBeNull();
  expect(settings.querySelector('a[href$="/builder"]')?.textContent).toContain(
    "Agent configuration",
  );
  const cards = [...settings.querySelectorAll("label")].map((node) => node.textContent?.trim());
  expect(cards).toEqual(["Own computer"]);
});

describe("BotSettings email address", () => {
  it("offers an email address under the name until the bot has one", async () => {
    vi.mocked(rpc.bots.emailAddress).mockResolvedValueOnce({ domain: "bots.test", address: null });
    await render();
    const offer = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Get an email address",
    );
    expect(document.querySelector('[data-testid="bot-email"]')).toBeNull();
    await act(async () => offer?.click());
    expect(document.querySelector<HTMLInputElement>('[data-testid="bot-email"] input')?.value).toBe(
      "ada",
    );

    vi.mocked(rpc.bots.emailAddress).mockResolvedValueOnce({
      domain: "bots.test",
      address: "scout@bots.test",
    });
    queryClient.clear();
    await render();
    expect(document.querySelector('[data-testid="bot-email"]')?.textContent).toContain(
      "scout@bots.test",
    );
  });
});

describe("BotSettings bot management saves", () => {
  it("cannot restore a stale enabled value when another session disables it", async () => {
    await render("Billing", { fleetManagement: true });
    await render("Billing", { fleetManagement: false });
    await saveProfile();
    expect(onSave.mock.lastCall?.[0]).not.toHaveProperty("fleetManagement");
  });

  it("restores the toggle when the immediate save fails", async () => {
    await render("Billing", { fleetManagement: false });
    onSave.mockRejectedValueOnce(new Error("offline"));
    const toggle = container.querySelector<HTMLButtonElement>('button[id$="-fleet-management"]');
    if (!toggle) throw new Error("Missing switch");
    await act(async () => {
      toggle.click();
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("shows a failed export instead of leaving it unhandled", async () => {
    await render();
    onExport.mockRejectedValueOnce(Object.assign(new Error("Bad Gateway"), { status: 502 }));
    const exportButton = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Export",
    );
    if (!exportButton) throw new Error("Missing export");
    await act(async () => {
      exportButton.click();
    });
    expect(container.textContent).toContain("Could not reach the server");
  });

  it("saves only the bot management toggle, both ways", async () => {
    await render("Billing", { fleetManagement: false });
    const toggle = container.querySelector<HTMLButtonElement>('button[id$="-fleet-management"]');
    if (!toggle) throw new Error("Missing switch");
    await act(async () => toggle.click());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ fleetManagement: true });
    await act(async () => toggle.click());
    expect(onSave).toHaveBeenLastCalledWith({ fleetManagement: false });
    await saveProfile();
    expect(onSave.mock.lastCall?.[0]).not.toHaveProperty("fleetManagement");
  });
});

describe("BotSettings description saves", () => {
  it("leaves instructions off a save that does not edit the description", async () => {
    await render();
    await saveProfile();
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("description");
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("instructions");
  });

  it("does not resend instructions when the bot prop stays on the old description", async () => {
    await render();
    await setDescription("Invoices");
    await saveProfile();
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      description: "Invoices",
    });
    expect(onSave.mock.lastCall?.[0]).not.toHaveProperty("instructions");

    // The parent still passes the description from when the panel opened.
    await render();
    await saveProfile();
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1]?.[0]).not.toHaveProperty("description");
    expect(onSave.mock.calls[1]?.[0]).not.toHaveProperty("instructions");
  });

  it("still saves a description edited back to the stale prop value", async () => {
    await render();
    await setDescription("Invoices");
    await saveProfile();
    await render();
    await setDescription("Billing");
    await saveProfile();
    expect(onSave.mock.calls[1]?.[0]).toMatchObject({
      description: "Billing",
    });
    expect(onSave.mock.lastCall?.[0]).not.toHaveProperty("instructions");
  });

  it("keeps the previous description as the baseline when a save fails", async () => {
    onSave.mockRejectedValueOnce(new Error("offline"));
    await render();
    await setDescription("Invoices");
    await saveProfile();
    await saveProfile();
    expect(onSave.mock.calls[1]?.[0]).toMatchObject({
      description: "Invoices",
    });
    expect(onSave.mock.lastCall?.[0]).not.toHaveProperty("instructions");
  });
});

it("cancels an inline name edit", async () => {
  await render();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Edit name"]')!.click(),
  );
  const input = container.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
  expect(input.value).toBe("Ada");
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(container.querySelector('[aria-label="Name"]')).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
});

it("saves inline name edits on blur and on Enter", async () => {
  await render();
  for (const [value, event] of [
    ["Atlas", new FocusEvent("focusout", { bubbles: true })],
    ["Ada", new KeyboardEvent("keydown", { key: "Enter", bubbles: true })],
  ] as const) {
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Edit name"]')!.click(),
    );
    const input = container.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(event));
    expect(onSave.mock.lastCall?.[0]).toHaveProperty("name", value);
  }
});

it.each([{ isComposing: true }, { keyCode: 229 }])(
  "keeps an inline name edit open on IME Enter and Escape (%o)",
  async (composition) => {
    await render();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Edit name"]')!.click(),
    );
    const input = container.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Atlas",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const windowKeys: string[] = [];
    const onWindowKey = (event: KeyboardEvent) => windowKeys.push(event.key);
    window.addEventListener("keydown", onWindowKey);
    for (const key of ["Enter", "Escape"]) {
      await act(async () =>
        input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...composition })),
      );
    }
    window.removeEventListener("keydown", onWindowKey);
    expect(container.querySelector('[aria-label="Name"]')).toBe(input);
    // A composing Escape must not reach page-level Escape listeners such as the reply chip.
    expect(windowKeys).not.toContain("Escape");
    expect(onSave).not.toHaveBeenCalled();
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(onSave.mock.lastCall?.[0]).toHaveProperty("name", "Atlas");
  },
);

it("restores the last accepted color after an automatic save fails", async () => {
  await render();
  const control = () => container.querySelector<HTMLButtonElement>('[aria-label="Avatar color"]')!;
  await act(async () => control().click());
  expect(control().getAttribute("data-color")).toBe("blue");
  onSave.mockRejectedValueOnce(new Error("offline"));
  await act(async () => control().click());
  expect(control().getAttribute("data-color")).toBe("blue");
  expect(container.textContent).toContain("offline");
  expect(
    [...container.querySelectorAll("button")].some((node) => node.textContent === "Save"),
  ).toBe(false);
});

describe("BotSettings computer saves", () => {
  it("saves Own computer as soon as it changes and puts back a refused change", async () => {
    await render("Billing", { computerMode: "team" });
    const toggle = () => container.querySelector<HTMLButtonElement>('button[id$="-own-computer"]')!;
    await act(async () => toggle().click());
    await act(flush);
    expect(onSave).toHaveBeenLastCalledWith({ computerMode: "dedicated" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");

    onSave.mockRejectedValueOnce(new Error("offline"));
    await act(async () => toggle().click());
    await act(flush);
    expect(onSave).toHaveBeenLastCalledWith({ computerMode: "team" });
    // The server still holds "dedicated", so the refused change goes back to it.
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("offline");
  });
});

it("saves a color change back to the initial value after a successful automatic save", async () => {
  await render();
  const control = () => container.querySelector<HTMLButtonElement>('[aria-label="Avatar color"]')!;
  await act(async () => control().click());
  await act(async () => control().click());
  expect(onSave.mock.lastCall?.[0]).toHaveProperty("color", "ink");
});

describe("BotSettings cached data", () => {
  it("follows a newer bot in fields not edited and keeps the ones that were", async () => {
    await render("Billing", { computerMode: "team" });
    await setDescription("Invoices");
    await render("Remote edit", {
      name: "Grace",
      computerMode: "dedicated",
      updatedAt: "2026-09-02T00:00:00.000Z",
    });
    expect(container.querySelector('[aria-label="Edit name"]')?.textContent).toBe("Grace");
    expect(descriptionField().value).toBe("Invoices");
    await saveProfile();
    const patch = onSave.mock.lastCall?.[0];
    expect(patch).toMatchObject({ description: "Invoices", computerMode: "dedicated" });
    expect(patch).not.toHaveProperty("name");
  });
});

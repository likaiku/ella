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
    me: vi.fn(async () => ({})),
    // This server receives no email, so the panel offers no address.
    bots: { emailAddress: vi.fn(async () => null) },
    // The bot reaches no MCP server yet.
    mcp: {
      servers: { forBot: vi.fn(async () => ({ servers: [] })) },
    },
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
vi.mock("@ella/ui-web", async (importOriginal) => ({
  BeuiCollapsibleIndicator: (await importOriginal<typeof UiWeb>()).BeuiCollapsibleIndicator,
  Collapsible: (await importOriginal<typeof UiWeb>()).Collapsible,
  CollapsibleContent: (await importOriginal<typeof UiWeb>()).CollapsibleContent,
  CollapsibleTrigger: (await importOriginal<typeof UiWeb>()).CollapsibleTrigger,
  OptionSelect: (await importOriginal<typeof UiWeb>()).OptionSelect,
  SectionHeading: ({ variant, ...props }: ComponentProps<"h3"> & { variant?: string }) => (
    <h3 data-variant={variant} {...props} />
  ),
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  Spinner: (props: ComponentProps<"span">) => <span {...props} />,
  Switch: ({
    checked,
    onCheckedChange,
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
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: (props: ComponentProps<"button">) => <button type="button" {...props} />,
  PopoverContent: () => null,
  ListSearchInput: () => null,
}));
vi.mock("../../space/ScratchpadSection", () => ({ ScratchpadSection: () => null }));
vi.mock("../../space/KnowledgeSection", () => ({ KnowledgeSection: () => null }));
vi.mock("./avatar-studio-popover", () => ({ AvatarStudioPopover: () => null }));
vi.mock("../../../components/pages/PagesList", () => ({ PagesList: () => null }));

import { stubIntersectionObserver } from "../test-intersection-observer";
import { BotSettings } from "./bot-panel";

const bot = {
  id: "bot-1",
  spaceId: "space-1",
  name: "Ada",
  title: "Helper",
  description: "Helps",
  instructions: "Helps",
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
  computerMode: "dedicated",
  fleetManagement: true,
  updatedAt: "2026-09-01T00:00:00.000Z",
  createdAt: "2026-09-01T00:00:00.000Z",
  voiceId: null,
  autoSpeak: false,
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  teamChatAmbientEnabled: false,
  teamChatRules: "",
  disabledBuiltinTools: ["remember"],
  webhookConfigured: false,
  spawnKey: null,
} as Bot;

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  stubIntersectionObserver();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

type SavePatch = {
  name?: string;
  fleetManagement?: boolean;
  dailyCheckIns?: boolean;
  crossSpaceCommunication?: boolean;
};

function setField(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderSettings(onSave: (patch: SavePatch) => Promise<void>, currentBot = bot) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <BotSettings
            bot={currentBot}
            onSave={onSave}
            onExport={async () => undefined}
            onClear={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await act(flush);
}

describe("BotSettings rarely changed settings", () => {
  const rows = ["-daily-check-ins", "-cross-space", "-fleet-management"];

  it("hides them while the bot keeps the defaults", async () => {
    await renderSettings(
      vi.fn(async () => undefined),
      { ...bot, disabledBuiltinTools: [] },
    );
    for (const row of rows) expect(container.querySelector(`[id$="${row}"]`)).toBeNull();
    expect(container.querySelector('[data-testid="bot-settings-tools"]')).toBeNull();
  });

  it("shows each one the bot has changed, and keeps it after it is put back", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave, {
      ...bot,
      dailyCheckIns: false,
      crossSpaceCommunication: false,
      fleetManagement: false,
    });
    expect(container.querySelector('label[for$="-daily-check-ins"]')?.textContent?.trim()).toBe(
      "Daily check-ins on unfinished work",
    );
    for (const [row, patch] of [
      ["-fleet-management", { fleetManagement: true }],
      ["-cross-space", { crossSpaceCommunication: true }],
      ["-daily-check-ins", { dailyCheckIns: true }],
    ] as const) {
      const toggle = container.querySelector<HTMLButtonElement>(`[id$="${row}"]`)!;
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      await act(async () => toggle.click());
      await flush();
      expect(onSave).toHaveBeenLastCalledWith(patch);
      expect(container.querySelector(`[id$="${row}"]`)?.getAttribute("aria-checked")).toBe("true");
    }
  });
});

it("omits projected identity values on unrelated saves but commits explicit inline edits", async () => {
  const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
  await renderSettings(onSave, { ...bot, name: "Бот" });
  await act(async () => {
    container
      .querySelector<HTMLTextAreaElement>("textarea")!
      .dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await act(flush);
  expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("name");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Edit name"]')!.click(),
  );
  const input = container.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
  await act(async () => setField(input, "SupportBot2026"));
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(onSave.mock.calls[1]?.[0]).toMatchObject({ name: "SupportBot2026" });
});

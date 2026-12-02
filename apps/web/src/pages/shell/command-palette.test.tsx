// @vitest-environment jsdom

import type { Bot, PageSummary } from "@ella/contracts";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandPalette } from "./command-palette";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerType = "mouse";
    },
  );
  Element.prototype.scrollIntoView = () => {};
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("names the search input so a screen reader announces it", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () =>
      root.render(
        <I18nProvider i18n={i18n}>
          <CommandPalette
            open
            onOpenChange={() => {}}
            bots={[]}
            onSelectBot={() => {}}
            actions={[]}
          />
        </I18nProvider>,
      ),
    );
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]');
    // aria-label wins the name computation; without it the name comes from a visible label.
    const name =
      input?.getAttribute("aria-label") ||
      [...(input?.labels ?? [])].map((label) => label.textContent).join(" ");
    expect(name?.trim()).toBe("Search");
  } finally {
    await act(async () => root.unmount());
  }
});

function bot(id: string, name: string): Bot {
  return {
    id,
    spaceId: "space-1",
    name,
    title: "",
    description: "",
    instructions: "",
    color: "ink",
    notifyOnFinish: false,
    pinned: false,
    sectionId: null,
    archivedAt: null,
    unread: false,
    parentBotId: null,
    memoryScope: null,
    threadId: `thread-${id}`,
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
    avatarSet: undefined,
    thinkingLevel: null,
    teamChatAmbientEnabled: false,
    teamChatRules: "",
    fleetManagement: true,
    replyMode: "chat",
    disabledBuiltinTools: [],
    webhookConfigured: false,
    spawnKey: null,
  };
}

async function renderPalette(overrides: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <CommandPalette
          open
          onOpenChange={() => {}}
          bots={[bot("one", "Ada")]}
          onSelectBot={() => {}}
          actions={[]}
          {...overrides}
        />
      </I18nProvider>,
    ),
  );
  return root;
}

it("selects a rich bot row with Enter and ignores composition", async () => {
  const onSelectBot = vi.fn();
  const root = await renderPalette({ onSelectBot });
  try {
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    const row = document.querySelector<HTMLElement>('[data-testid="command-palette-bot-one"]')!;
    expect(row.textContent).toContain("Ada");
    expect(row.querySelector("[data-beui-command-active]")).not.toBeNull();
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
    });
    expect(onSelectBot).not.toHaveBeenCalled();
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSelectBot).toHaveBeenCalledWith("one");
  } finally {
    await act(async () => root.unmount());
  }
});

it("preserves page ordering, bot shortcuts and query notifications", async () => {
  const onSelectBot = vi.fn();
  const onSearchChange = vi.fn();
  const pages = Array.from(
    { length: 7 },
    (_, index): PageSummary => ({
      id: `page-${index}`,
      title: index === 6 ? "Needle page" : `Page ${index}`,
      botId: null,
      groupId: null,
      visibility: "private",
      currentVersion: 1,
      pinned: false,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: `2026-09-0${index + 1}T00:00:00.000Z`,
    }),
  );
  const root = await renderPalette({
    bots: [bot("one", "Ada"), bot("two", "Grace")],
    onSelectBot,
    onSearchChange,
    pages,
    onSelectPage: vi.fn(),
  });
  try {
    expect(document.querySelectorAll('[data-testid^="command-palette-bot-"]')).toHaveLength(2);
    expect(document.querySelectorAll('[data-testid^="command-palette-page-"]')).toHaveLength(5);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "2", ctrlKey: true, bubbles: true }),
      );
    });
    expect(onSelectBot).toHaveBeenCalledWith("two");
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "needle",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onSearchChange).toHaveBeenLastCalledWith("needle");
    expect(document.querySelector('[data-testid^="command-palette-page-"]')?.textContent).toContain(
      "Needle page",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

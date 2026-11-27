// @vitest-environment jsdom
import type { Routine } from "@ella/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProvidersSection } from "./model-settings/providers-section";
import { RoutineList } from "./routines/RoutineList";
import { SpaceSearchResults } from "./space/SpaceSearch";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function expectSharedButton(button: HTMLElement) {
  expect(button.dataset.beui).toBe("button");
  expect(button.dataset.slot).toBe("button");
  expect(button.getAttribute("role")).toBe(button instanceof HTMLButtonElement ? null : "button");
  if (button instanceof HTMLButtonElement) expect(button.type).toBe("button");
}

it("uses the shared button contract for routine creation and row navigation", async () => {
  const onCreate = vi.fn();
  const onEdit = vi.fn();
  const routine = {
    id: "routine-1",
    botId: "bot-1",
    name: "Daily brief",
    prompt: "",
    crons: ["0 9 * * *"],
    timezone: "UTC",
    active: true,
    notify: true,
    inChat: false,
    webhookEnabled: false,
    githubEnabled: false,
    messageProvider: null,
    emailSenders: null,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    watch: null,
    watchState: null,
    lastRunAt: null,
    nextRunAt: null,
    createdAt: "2026-10-01T00:00:00.000Z",
  } as Routine;
  await act(async () => {
    root.render(
      <RoutineList
        routines={[]}
        loaded
        preview
        onCreate={onCreate}
        onEdit={onEdit}
        onStop={() => {}}
        onToggle={() => {}}
      />,
    );
  });
  const create = host.querySelector<HTMLButtonElement>('[data-testid="routine-create-button"]')!;
  expectSharedButton(create);
  await act(async () => create.click());
  expect(onCreate).toHaveBeenCalledOnce();

  await act(async () => {
    root.render(
      <RoutineList
        routines={[routine]}
        loaded
        onCreate={onCreate}
        onEdit={onEdit}
        onStop={() => {}}
        onToggle={() => {}}
      />,
    );
  });
  const row = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Daily brief"),
  )!;
  expectSharedButton(row);
  await act(async () => row.click());
  expect(onEdit).toHaveBeenCalledExactlyOnceWith(routine);
});

it("keeps search result selection accessible through the shared button", async () => {
  const onSelect = vi.fn();
  await act(async () => {
    root.render(
      <SpaceSearchResults
        hits={[
          {
            kind: "file",
            botId: "bot-1",
            botName: "Scout",
            title: "Brief.md",
            snippet: "text/markdown",
            messageId: "message-1",
            seq: 1,
            artifactId: "artifact-1",
          },
        ]}
        loading={false}
        error={null}
        onRetry={() => {}}
        onSelect={onSelect}
      />,
    );
  });
  const result = host.querySelector("button")!;
  expectSharedButton(result);
  expect(result.textContent).toContain("Brief.md");
  await act(async () => result.click());
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ artifactId: "artifact-1" }));
});

it("preserves disabled provider navigation through the shared button", async () => {
  const onOpen = vi.fn();
  await act(async () => {
    root.render(
      <ProvidersSection
        credentials={[
          {
            id: "credential-1",
            provider: "fixture",
            label: "Fixture connection",
            isDefault: true,
            hasKey: true,
            modelId: "model-1",
          },
        ]}
        providers={[]}
        name={(credential) => credential.label}
        disabled
        onAdd={() => {}}
        onOpen={onOpen}
      />,
    );
  });
  const row = [...host.querySelectorAll<HTMLElement>('[role="button"]')].find((button) =>
    button.textContent?.includes("Fixture connection"),
  )!;
  expectSharedButton(row);
  expect(row.hasAttribute("data-disabled")).toBe(true);
  await act(async () => row.click());
  expect(onOpen).not.toHaveBeenCalled();
});

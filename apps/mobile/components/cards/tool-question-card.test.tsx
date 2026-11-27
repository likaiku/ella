// @vitest-environment jsdom

import type { MessageBlock } from "@ella/contracts";
import type { Deferred } from "@ella/core/test-async";
import { deferred } from "@ella/core/test-async";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { ToolQuestionCard } from "./ToolQuestionCard";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("../../lib/api/api", () => ({
  rpc,
  currentApiBase: () => "http://api.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async () => ({
    apiBase: "http://api.test",
    sessionGeneration: 1,
    headers: { "x-ella-space-id": "space-1" },
  }),
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/native/native", () => ({ native: {}, useMobileTokens: () => ({}) }));
vi.mock("react-native", () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => (
    <span data-role={accessibilityRole}>{children}</span>
  ),
}));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
      {label}
    </button>
  ),
}));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../ui/beui/components/switch/switch", () => ({
  Switch: ({
    checked,
    onCheckedChange,
    disabled,
    accessibilityLabel,
  }: {
    checked: boolean;
    onCheckedChange: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel: string;
  }) => (
    <input
      type="checkbox"
      aria-label={accessibilityLabel}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onCheckedChange(event.currentTarget.checked)}
    />
  ),
}));
vi.mock("../ui/beui/ella-input", () => ({
  EllaInput: ({
    accessibilityLabel,
    value,
    disabled,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    disabled?: boolean;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../ui/beui/ella-card", () => ({
  EllaCard: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../ui/beui/ella-button", () => ({
  EllaButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
      {label}
    </button>
  ),
}));
vi.mock("../ui/beui/components/select/select", () => ({
  Select: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
  SelectContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ label }: { label: string }) => <span>{label}</span>,
}));

const block = {
  kind: "tool_question",
  status: "pending",
  question: { source: "Calendar", message: "Add this event?", fields: [] },
} as unknown as Extract<MessageBlock, { kind: "tool_question" }>;
const target: MobileArtifactTarget = { botId: "bot-1" };

let root: Root;
let container: HTMLDivElement;
let answer: Deferred<unknown>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  answer = deferred();
  rpc.mockImplementation(() => answer.promise);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === label);
const render = (props: Partial<ComponentProps<typeof ToolQuestionCard>> = {}) =>
  act(async () =>
    root.render(
      <ToolQuestionCard block={block} messageId="message-1" target={target} canAnswer {...props} />,
    ),
  );

it("exposes tool question fields as accessible BEUI controls", async () => {
  const question = {
    ...block.question,
    fields: [
      { name: "confirmed", type: "boolean", label: "Confirm event" },
      {
        name: "calendar",
        type: "choice",
        label: "Calendar",
        required: true,
        options: [{ value: "work", label: "Work" }],
      },
      { name: "title", type: "text", label: "Event title" },
    ],
  };
  await render({ block: { ...block, question } as typeof block });
  const confirm = container.querySelector<HTMLInputElement>('input[aria-label="Confirm event"]');
  const title = container.querySelector<HTMLInputElement>('input[aria-label="Event title"]');
  expect(confirm, container.innerHTML).not.toBeNull();
  expect(title, container.innerHTML).not.toBeNull();
  await act(async () => confirm!.click());
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      title,
      "Planning",
    );
    title!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Accept")!.click());
  expect(rpc).toHaveBeenCalledWith(
    "threads/answerToolQuestion",
    expect.objectContaining({
      action: "accept",
      values: { confirmed: true, calendar: "work", title: "Planning" },
    }),
    expect.anything(),
  );
});

it("announces a failed answer as an alert", async () => {
  await render();
  await act(async () => button("Accept")!.click());
  expect(rpc).toHaveBeenCalledWith(
    "threads/answerToolQuestion",
    expect.objectContaining({ botId: "bot-1", messageId: "message-1", action: "accept" }),
    expect.anything(),
  );
  await act(async () => answer.reject(new Error("Offline")));
  const failure = [...container.querySelectorAll("span")].find(
    (item) => item.textContent === "Offline",
  );
  expect(failure?.dataset.role).toBe("alert");
  expect(button("Accept")!.disabled).toBe(false);
});

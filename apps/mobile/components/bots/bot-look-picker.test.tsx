// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotLookPicker } from "./bot-look-picker";

vi.mock("react-native", () => {
  const view = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  return {
    View: view,
    Text: view,
    Pressable: ({
      children,
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
      disabled,
      onPress,
      style,
    }: {
      children?: ReactNode;
      accessibilityLabel?: string;
      accessibilityRole?: string;
      accessibilityState?: { checked?: boolean; disabled?: boolean };
      disabled?: boolean;
      onPress?: () => void;
      style?: unknown;
    }) =>
      createElement(
        "button",
        {
          type: "button",
          "aria-label": accessibilityLabel,
          role: accessibilityRole,
          "aria-checked": accessibilityState?.checked,
          "aria-disabled": accessibilityState?.disabled,
          disabled,
          onClick: disabled ? undefined : onPress,
          "data-style": JSON.stringify(style),
        },
        children,
      ),
  };
});
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({ foreground: "#141414", border: "#CCCCCC", mutedForeground: "#767680" }),
}));
vi.mock("./bot-avatar", () => ({ BotAvatar: () => createElement("i") }));
vi.mock("../ui/beui/ella-card", () => ({
  EllaCard: ({
    children,
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    disabled,
    onPress,
    style,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { checked?: boolean; disabled?: boolean };
    disabled?: boolean;
    onPress?: () => void;
    style?: unknown;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        "aria-label": accessibilityLabel,
        role: accessibilityRole,
        "aria-checked": accessibilityState?.checked,
        "aria-disabled": accessibilityState?.disabled,
        disabled,
        onClick: disabled ? undefined : onPress,
        "data-style": JSON.stringify(style),
      },
      children,
    ),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(props: Partial<Parameters<typeof BotLookPicker>[0]> = {}) {
  act(() =>
    root.render(
      createElement(BotLookPicker, {
        value: "#F97316::shape_2",
        identity: "bot-1",
        avatarSet: "organic",
        onChange: vi.fn(),
        ...props,
      }),
    ),
  );
}

function choice(label: string) {
  return container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
}

describe("bot look picker", () => {
  it("gives every color a 44-point touch target", () => {
    render();
    const colors = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ).filter((button) => button.getAttribute("aria-label")?.startsWith("Color "));
    expect(colors).toHaveLength(11);
    for (const color of colors) {
      const style = JSON.parse(color.dataset.style ?? "{}") as { minHeight?: number };
      expect(style.minHeight).toBe(44);
    }
  });

  it("keeps the chosen shape while changing color", () => {
    const onChange = vi.fn();
    render({ onChange });
    expect(choice("Shape 3").getAttribute("aria-checked")).toBe("true");
    act(() => choice("Color 2").click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("#A97EFE::shape_2");
  });

  it("does not change a disabled look", () => {
    const onChange = vi.fn();
    render({ disabled: true, onChange });
    expect(choice("Color 2").disabled).toBe(true);
    expect(choice("Color 2").getAttribute("aria-disabled")).toBe("true");
    act(() => choice("Color 2").click());
    expect(onChange).not.toHaveBeenCalled();
  });
});

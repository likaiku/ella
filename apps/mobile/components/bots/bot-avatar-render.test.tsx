// @vitest-environment jsdom

import {
  avatarIdentitySeed,
  LOGO_BODY_PATH,
  logoAvatarFrame,
  logoAvatarTraits,
  organicAvatarPath,
  seededLogoAvatarColor,
  shippedBotAvatarShapePath,
} from "@ella/core";
import type { ColorTokens } from "@ella/ui-tokens";
import { tokensForAppearance } from "@ella/ui-tokens";
import type { ReactNode } from "react";
import { act, createElement, useRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AvatarScreenFocus } from "../../lib/bots/avatar-life";
import { mobileLogoAvatarActivity } from "../../lib/bots/logo-avatar-activity";
import type { BotAvatarProps } from "./bot-avatar";
import { BotAvatar } from "./bot-avatar";

const nativeProps = vi.hoisted(() => [] as Array<() => Record<string, unknown>>);
const mobileTokens = vi.hoisted(() => ({ current: undefined as ColorTokens | undefined }));
const nativeMotion = vi.hoisted(() => ({
  reduced: true,
  styles: [] as Array<() => { transform: unknown[] }>,
  timings: [] as number[],
}));

vi.mock("react-native", () => ({
  View: ({
    children,
    accessibilityLabel,
    accessibilityElementsHidden,
    importantForAccessibility,
    style,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityElementsHidden?: boolean;
    importantForAccessibility?: string;
    style?: { borderColor?: string; backgroundColor?: string };
  }) =>
    createElement(
      "div",
      {
        "aria-label": accessibilityLabel,
        "data-accessibility-hidden": String(accessibilityElementsHidden),
        "data-important-for-accessibility": importantForAccessibility,
        "data-border": style?.borderColor,
        "data-background": style?.backgroundColor,
      },
      children,
    ),
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => undefined }),
    isReduceMotionEnabled: () => new Promise<boolean>(() => {}),
  },
  Pressable: ({
    children,
    onPress,
    accessible,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessible?: boolean;
  }) =>
    createElement(
      "button",
      { type: "button", onClick: onPress, "data-accessible": String(accessible) },
      children,
    ),
  Image: ({ source }: { source: { uri: string } }) => createElement("img", { src: source.uri }),
  StyleSheet: { create: <T,>(styles: T) => styles },
}));

vi.mock("react-native-reanimated", () => {
  const passthrough = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  const fade = { duration: () => ({ reduceMotion: () => ({}) }) };
  return {
    default: {
      View: passthrough,
      createAnimatedComponent: (component: unknown) => component,
    },
    cancelAnimation: () => undefined,
    Easing: {
      out: (value: unknown) => value,
      linear: (value: number) => value,
      inOut: (value: unknown) => value,
      cubic: 0,
      bezier: () => "bezier",
    },
    FadeIn: fade,
    FadeOut: fade,
    ReduceMotion: { System: "system", Never: "never" },
    withSpring: (value: unknown) => value,
    useAnimatedProps: (sample: () => Record<string, unknown>) => {
      nativeProps.push(sample);
      return {};
    },
    useDerivedValue: (sample: () => unknown) => ({ value: sample() }),
    useAnimatedStyle: (sample: () => { transform: unknown[] }) => {
      nativeMotion.styles.push(sample);
      return {};
    },
    useReducedMotion: () => nativeMotion.reduced,
    useSharedValue: <T,>(value: T) => useRef({ value }).current,
    withRepeat: (value: unknown) => value,
    withTiming: (value: unknown, options?: { duration: number }) => {
      const duration = options?.duration ?? 0;
      nativeMotion.timings.push(duration);
      return value === 1 && duration > 0 && duration < 1000 ? 0.4 : value;
    },
  };
});

vi.mock("uniwind", () => ({
  useResolveClassNames: () => ({ backgroundColor: "#141414" }),
}));

vi.mock("react-native-svg", () => {
  const element =
    (tag: string) =>
    ({
      children,
      ...props
    }: {
      children?: ReactNode;
      d?: string;
      fill?: string;
      stopColor?: string;
    }) =>
      createElement(
        tag,
        { "data-d": props.d, "data-fill": props.fill, "data-stop-color": props.stopColor },
        children,
      );
  return {
    default: element("svg"),
    Ellipse: element("ellipse"),
    G: element("g"),
    Path: element("path"),
    Rect: element("rect"),
    Defs: element("defs"),
    ClipPath: element("clipPath"),
    Mask: element("mask"),
    LinearGradient: element("linearGradient"),
    RadialGradient: element("radialGradient"),
    Stop: element("stop"),
  };
});

vi.mock("../native/native-symbol", () => ({
  NativeSymbol: ({ color }: { color: string }) => createElement("i", { "data-color": color }),
}));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () =>
    mobileTokens.current ?? {
      background: "#FFF",
      foreground: "#141414",
      sidebar: "#F1F1F1",
      border: "#CCCCCC",
      workingDot: "#3FA266",
      secondary: "#7676801F",
    },
}));

describe("BotAvatar", () => {
  it("renders the thinking pose only while the production mobile store has a genuine marker", () => {
    mobileLogoAvatarActivity.hydrate("native-test", {
      threadId: "native-thread",
      cursor: 0,
      botId: "bot-1",
      run: { id: "native-run", botId: "bot-1", status: "running", trigger: "user" },
    });
    render("#10B981", "ella");
    const latestEye = () =>
      nativeProps
        .map((sample) => sample())
        .filter((props) => typeof props.cx === "number")
        .slice(-2)[0]!;
    const send = (seq: number, thinking: boolean) =>
      act(() =>
        mobileLogoAvatarActivity.apply("native-test", {
          threadId: "native-thread",
          seq,
          botId: "bot-1",
          runId: "native-run",
          type: "thread.meta",
          payload: { activity: { thinking } },
        }),
      );
    send(1, true);
    const frame = logoAvatarFrame("thinking", logoAvatarTraits("bot-1", "#10B981"), 0, true);
    expect(latestEye()).toMatchObject({ cx: 40.5 + frame.eyeX, cy: 49 + frame.eyeY });
    send(2, false);
    expect(latestEye()).toMatchObject({ cx: 40.5, cy: 49 });
  });

  it("uses the same shared seed colour as SSR for a bot without a saved colour", () => {
    const node = render("", "ella");
    expect(
      node.querySelector(`stop[data-stop-color="${seededLogoAvatarColor("bot-1").toLowerCase()}"]`),
    ).not.toBeNull();
  });
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = undefined;
    container = undefined;
    vi.unstubAllGlobals();
    nativeProps.length = 0;
    nativeMotion.reduced = true;
    nativeMotion.styles.length = 0;
    nativeMotion.timings.length = 0;
    mobileLogoAvatarActivity.clear();
    mobileTokens.current = undefined;
  });

  function render(
    color: string,
    avatarSet?: "organic" | "ella",
    props: Partial<BotAvatarProps> = {},
    focused = true,
  ) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const avatar = (
      <BotAvatar color={color} avatarSet={avatarSet} identity="bot-1" size={42} {...props} />
    );
    act(() =>
      root?.render(
        focused ? (
          avatar
        ) : (
          <AvatarScreenFocus navigation={{ isFocused: () => false, addListener: () => () => {} }}>
            {avatar}
          </AvatarScreenFocus>
        ),
      ),
    );
    return container;
  }

  const bodies = (view: HTMLElement) =>
    Array.from(view.querySelectorAll("path"), (path) => path.dataset.d);
  const pokeTransform = () =>
    nativeMotion.styles
      .toReversed()
      .map((sample) => sample().transform as Array<Record<string, unknown>> | undefined)
      .find((transform) => transform?.some((step) => "rotate" in step))!;

  it("preserves the shared native tap reactions on the Ella set", () => {
    nativeMotion.reduced = false;
    const view = render("#3EC5A8", "ella", { pokeable: true, motion: "running" });
    const button = view.querySelector("button");
    expect(button).not.toBeNull();
    expect(button!.closest('[data-accessibility-hidden="true"]')).not.toBeNull();
    expect(
      button!.closest('[data-important-for-accessibility="no-hide-descendants"]'),
    ).not.toBeNull();
    act(() => button!.click());
    expect(nativeMotion.timings.filter((ms) => ms < 1000)).toEqual([800]);
    expect(pokeTransform()).not.toEqual([{ translateY: 0 }, { rotate: "0deg" }, { scaleY: 1 }]);
    act(() => button!.click());
    expect(nativeMotion.timings.filter((ms) => ms < 1000)).toEqual([800, 700]);
    expect(nativeMotion.timings.filter((ms) => ms >= 1000)).toEqual([24_000]);
  });

  it("settles an active tap when reduced motion becomes enabled", () => {
    nativeMotion.reduced = false;
    const view = render("#3EC5A8", "ella", { pokeable: true, motion: "running" });
    act(() => view.querySelector("button")!.click());
    nativeMotion.reduced = true;
    act(() =>
      root?.render(
        <BotAvatar
          color="#3EC5A8"
          avatarSet="ella"
          identity="bot-1"
          size={42}
          status="running"
          pokeable
          motion="running"
        />,
      ),
    );
    expect(pokeTransform()).toEqual([{ translateY: 0 }, { rotate: "0deg" }, { scaleY: 1 }]);
  });

  it.each(["reduced", "offscreen", "static"])("keeps tap motion still when %s", (condition) => {
    nativeMotion.reduced = condition === "reduced";
    const view = render(
      "#3EC5A8",
      "ella",
      { pokeable: true, motion: condition === "static" ? "static" : "running" },
      condition !== "offscreen",
    );
    const button = view.querySelector("button");
    expect(button).not.toBeNull();
    act(() => button!.click());
    expect(nativeMotion.timings.filter((ms) => ms > 0 && ms < 1000)).toEqual([]);
  });

  it("draws a plain-colour bot with the organic body for its identity", () => {
    const view = render("#3EC5A8");
    expect(bodies(view)).toEqual([organicAvatarPath(avatarIdentitySeed("bot-1"))]);
    // A pale body keeps dark eyes on a light page, the same as a group title's still faces.
    expect(Array.from(view.querySelectorAll("rect"), (eye) => eye.dataset.fill)).toEqual([
      "#141414",
      "#141414",
    ]);
    expect(view.querySelector("img")).toBeNull();
    expect(view.querySelector("ellipse")).toBeNull();
  });

  it("keeps a picture", () => {
    const view = render("data:image/png;base64,abc");
    expect(view.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,abc");
    expect(bodies(view)).toEqual([]);
  });

  it("keeps a shape picked in Avatar Studio", () => {
    const view = render("#8B5CF6::shape_3");
    expect(bodies(view)).toEqual([shippedBotAvatarShapePath(3)]);
    // Studio shapes wear the same bar eyes as organic bodies.
    expect(view.querySelectorAll("rect")).toHaveLength(2);
    expect(view.querySelector("ellipse")).toBeNull();
  });
  it("draws the explicitly selected Ella set as paths and gradients without a raster image", () => {
    const view = render("#3EC5A8", "ella");
    expect(bodies(view)).toContain(LOGO_BODY_PATH);
    expect(bodies(view)).not.toContain(organicAvatarPath(avatarIdentitySeed("bot-1")));
    expect(view.querySelector("img, image")).toBeNull();
    expect(view.querySelectorAll("ellipse")).toHaveLength(2);
    expect(view.querySelector("radialGradient")).not.toBeNull();
  });

  it("keeps a custom picture when the stored set is Ella", () => {
    const view = render("data:image/png;base64,abc", "ella");
    expect(view.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,abc");
    expect(bodies(view)).toEqual([]);
  });

  it("keeps an explicitly selected original shape when the stored set is Ella", () => {
    const view = render("#8B5CF6::shape_3", "ella");
    expect(bodies(view)).toEqual([shippedBotAvatarShapePath(3)]);
  });
  it("updates native SVG hosts with finite six-value matrices and numeric eye props", () => {
    render("#3EC5A8", "ella");
    const updates = nativeProps.map((sample) => sample());
    const matrices = updates.flatMap((update) =>
      Array.isArray(update.matrix) ? [update.matrix] : [],
    );
    expect(matrices).toHaveLength(5);
    for (const matrix of matrices) {
      expect(matrix).toHaveLength(6);
      expect(matrix.every(Number.isFinite)).toBe(true);
    }
    expect(updates.filter((update) => "cx" in update)).toHaveLength(2);
    expect(updates.every((update) => !("transform" in update))).toBe(true);
  });

  it("keeps eyes legible on a saved dark body in the light theme", () => {
    const view = render("#101014", "ella");
    expect(
      Array.from(view.querySelectorAll("ellipse"), (eye) => eye.getAttribute("data-fill")),
    ).toEqual(["#FFF", "#FFF"]);
  });

  it.each([
    ["light", "data:image/png;base64,abc"],
    ["dark", "data:image/png;base64,abc"],
    ["light", "#3EC5A8"],
    ["dark", "#3EC5A8"],
  ] as const)("draws the muted badge with the %s theme tokens for %s", (appearance, color) => {
    const tokens = tokensForAppearance(appearance);
    mobileTokens.current = tokens;
    const badge = render(color, undefined, { muted: true }).querySelector<HTMLElement>(
      '[aria-label="Notifications silenced"]',
    );
    // An opaque backing keeps the picture from showing through the translucent fill.
    expect(badge?.dataset).toMatchObject({
      border: tokens.background,
      background: tokens.background,
    });
    expect(badge?.querySelector<HTMLElement>("div")?.dataset.background).toBe(tokens.secondary);
    expect(badge?.querySelector("i")?.dataset.color).toBe(tokens.foreground);
  });
});

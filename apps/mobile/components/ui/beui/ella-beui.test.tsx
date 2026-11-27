import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { createElement } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, Text } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ButtonRoot } from "./components/button/button";
import { EllaButton } from "./ella-button";
import { EllaCard } from "./ella-card";
import { EllaInput } from "./ella-input";
import { EllaLoader } from "./ella-loader";

const motion = vi.hoisted(() => ({ reduced: false, animations: [] as string[] }));

vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
}));

vi.mock("react-native-reanimated", async () => {
  const View = ({ children, style }: { children?: ReactNode; style?: unknown }) =>
    createElement("div", { style }, children);
  return {
    default: { View, createAnimatedComponent: (component: unknown) => component },
    Easing: {
      out: (value: unknown) => value,
      bezier: () => "bezier",
      quad: "quad",
      cubic: "cubic",
    },
    ReduceMotion: { System: "system", Never: "never" },
    useAnimatedStyle: (sample: () => unknown) => sample(),
    useReducedMotion: () => motion.reduced,
    useSharedValue: <T,>(value: T) => ({ value }),
    withSpring: (value: unknown) => {
      motion.animations.push("spring");
      return value;
    },
    withTiming: (value: unknown) => {
      motion.animations.push("timing");
      return value;
    },
    withDelay: (value: unknown) => value,
    withSequence: (value: unknown) => value,
    withRepeat: (value: unknown) => value,
    cancelAnimation: () => undefined,
    interpolateColor: (_value: number, _input: number[], output: string[]) => output[0],
  };
});

vi.mock("uniwind", () => ({
  useResolveClassNames: (className: string) => ({
    color: className.includes("on-primary") ? "#fff" : "#141414",
    backgroundColor: className.includes("primary") ? "#141414" : "#f2f2f2",
    theme: "dark",
  }),
  useUniwind: () => ({ theme: "dark" }),
}));

beforeEach(async () => {
  motion.reduced = false;
  motion.animations.length = 0;
});

describe("Ella BEUI adapters", () => {
  it("keeps a button's action, disabled state and loading announcement together", async () => {
    const onPress = vi.fn();
    await render(
      <EllaButton
        label="Save"
        onPress={onPress}
        disabled
        loading
        accessibilityHint="Save changes"
      />,
    );
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    expect(button.props.accessibilityHint).toBe("Save changes");
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
    expect(screen.getByText("Save")).toBeTruthy();
  });

  it("runs a button action once when enabled", async () => {
    const onPress = vi.fn();
    await render(<EllaButton label="Send" onPress={onPress} />);
    await fireEvent.press(screen.getByRole("button", { name: "Send" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("honors a caller-supplied accessibility role on the native press surface", async () => {
    const onPress = vi.fn();
    await render(
      <ButtonRoot accessibilityRole="imagebutton" accessibilityLabel="Open image" onPress={onPress}>
        <Text>Preview</Text>
      </ButtonRoot>,
    );
    await fireEvent.press(screen.getByRole("imagebutton", { name: "Open image" }));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("keeps a card's selection and disabled state accessible without firing", async () => {
    const onPress = vi.fn();
    await render(<EllaCard selected disabled onPress={onPress} accessibilityLabel="Choose bot" />);
    const card = screen.getByRole("button", { name: "Choose bot" });
    expect(card.props.accessibilityState).toMatchObject({ selected: true, disabled: true });
    await fireEvent.press(card);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("keeps a long-press-only card actionable without inventing a tap action", async () => {
    const onLongPress = vi.fn();
    await render(
      <EllaCard
        tone="plain"
        accessibilityRole="button"
        accessibilityLabel="Select transcript turn"
        onLongPress={onLongPress}
      >
        <Text>Hello there</Text>
      </EllaCard>,
    );
    const card = screen.getByRole("button", { name: "Select transcript turn" });
    await fireEvent(card, "longPress");
    expect(onLongPress).toHaveBeenCalledOnce();
    expect(card.props.onPress).toBeUndefined();
  });

  it("keeps input edits, errors, and disabled editing on the native field", async () => {
    const onChangeText = vi.fn();
    const view = await render(
      <EllaInput
        label="Server"
        accessibilityLabel="Server address"
        value="https://example.test"
        error="Could not connect"
        disabled
        onChangeText={onChangeText}
      />,
    );
    const input = screen.getByLabelText("Server address");
    expect(input.props.value).toBe("https://example.test");
    expect(input.props.editable).toBe(false);
    expect(input.props["aria-invalid"]).toBe(true);
    expect(screen.getByText("Could not connect")).toBeTruthy();
    await view.rerender(
      <EllaInput
        label="Server"
        accessibilityLabel="Server address"
        value="https://example.test"
        error="Could not connect"
        onChangeText={onChangeText}
      />,
    );
    await fireEvent.changeText(screen.getByLabelText("Server address"), "https://other.test");
    expect(onChangeText).toHaveBeenCalledWith("https://other.test");
  });

  it("maps React Native's editable flag onto the BEUI field", async () => {
    const view = await render(<EllaInput accessibilityLabel="Name" value="Ada" editable={false} />);
    expect(screen.getByLabelText("Name").props.editable).toBe(false);
    await view.rerender(<EllaInput accessibilityLabel="Name" value="Ada" editable />);
    expect(screen.getByLabelText("Name").props.editable).not.toBe(false);
  });

  it("lets a multiline BEUI field grow beyond the single-line height", async () => {
    const view = await render(
      <EllaInput accessibilityLabel="Notes" multiline style={{ minHeight: 120 }} />,
    );
    type JsonNode = { props?: { style?: unknown }; children?: JsonNode[] };
    const surfaces: ReturnType<typeof StyleSheet.flatten>[] = [];
    const visit = (node: unknown) => {
      for (const child of Array.isArray(node) ? node : node ? [node] : []) {
        if (!child || typeof child !== "object") continue;
        const json = child as JsonNode;
        surfaces.push(StyleSheet.flatten(json.props?.style as StyleProp<ViewStyle>));
        visit(json.children ?? null);
      }
    };
    visit(view.toJSON());
    expect(screen.getByLabelText("Notes").props.multiline).toBe(true);
    expect(surfaces).toContainEqual(expect.objectContaining({ minHeight: 44 }));
    expect(surfaces.some((style) => style?.height === 44 && style?.position !== "absolute")).toBe(
      false,
    );
  });

  it("exposes loading as a progress indicator", async () => {
    await render(<EllaLoader label="Loading messages" size="small" />);
    expect(screen.getByRole("progressbar", { name: "Loading messages" })).toBeTruthy();
  });

  it("does not start BEUI press motion when animation is disabled", async () => {
    await render(<EllaButton label="Still" onPress={() => undefined} disableAnimation />);
    await fireEvent(screen.getByRole("button", { name: "Still" }), "pressIn");
    expect(motion.animations).toEqual([]);
  });
});

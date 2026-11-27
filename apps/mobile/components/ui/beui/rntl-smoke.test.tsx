import { fireEvent, render } from "@testing-library/react-native";
import { Pressable, Text } from "react-native";
import { expect, it, vi } from "vitest";

it("renders a native host", async () => {
  const { getByText } = await render(<Text>Hello</Text>);
  expect(getByText("Hello")).toBeTruthy();
});

it("blocks disabled native presses", async () => {
  const onPress = vi.fn();
  const { getByRole } = await render(
    <Pressable accessibilityRole="button" disabled onPress={onPress}>
      <Text>Disabled</Text>
    </Pressable>,
  );
  const button = getByRole("button", { name: "Disabled" });
  expect(button.props.disabled).toBe(true);
  expect(button.props.onPress).toBeUndefined();
  await fireEvent.press(button);
  expect(onPress).not.toHaveBeenCalled();
});

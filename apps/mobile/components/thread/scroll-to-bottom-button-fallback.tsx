import { StyleSheet } from "react-native";
import { native, useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";
import { EllaIconButton } from "../ui/beui/ella-button";

export type ScrollToBottomButtonProps = {
  accessibilityLabel: string;
  onPress: () => void;
};

export function ScrollToBottomButtonFallback({
  accessibilityLabel,
  onPress,
}: ScrollToBottomButtonProps) {
  const tokens = useMobileTokens();
  return (
    <EllaIconButton
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      variant="ghost"
      ripple
      className="border-0"
      style={[
        styles.button,
        {
          backgroundColor: native.fill,
          borderColor: native.fillPressed,
          shadowColor: tokens.foreground,
        },
      ]}
      icon={<NativeSymbol ios="chevron.down" android="chevron-down" size={20} />}
    />
  );
}

const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 4,
    elevation: 2,
  },
});

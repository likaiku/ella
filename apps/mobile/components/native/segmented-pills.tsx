import { Text, View } from "react-native";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import type { NativeSegmentedControlProps } from "../../lib/native/native-controls";
import { ButtonRoot } from "../ui/beui/components/button/button";

/** The pre-native segmented control, kept for Android and for an empty selection. */
export function SegmentedPills<T extends string>({
  accessibilityLabel,
  value,
  onChange,
  options,
  disabled = false,
}: NativeSegmentedControlProps<T>) {
  const tokens = useMobileTokens();
  // The selected segment sits lighter than the track in both palettes.
  const selectedFill = useResolvedAppearance() === "light" ? tokens.popover : tokens.chatUser;
  return (
    <View
      accessibilityLabel={accessibilityLabel}
      style={{ flexDirection: "row", padding: 2, borderRadius: 10, backgroundColor: tokens.accent }}
    >
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <ButtonRoot
            key={option.value}
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            variant="ghost"
            size="sm"
            className="min-h-0 flex-1 border-0 bg-transparent px-0"
            style={{
              flex: 1,
              minHeight: 0,
              alignItems: "center",
              backgroundColor: selected ? selectedFill : "transparent",
              borderRadius: 8,
              paddingHorizontal: 0,
              paddingVertical: 8,
              opacity: disabled ? 0.5 : 1,
            }}
          >
            <Text style={{ color: selected ? tokens.foreground : tokens.mutedForeground }}>
              {option.label}
            </Text>
          </ButtonRoot>
        );
      })}
    </View>
  );
}

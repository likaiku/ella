import { useWindowDimensions } from "react-native";
import { NativeSymbol } from "../native/native-symbol";
import { EllaButton } from "../ui/beui/ella-button";

/** The one action that fixes a failed run; it fills its row once large text would crowd it. */
export function RunErrorAction({ label, onPress }: { label: string; onPress: () => void }) {
  const { fontScale } = useWindowDimensions();
  return <EllaButton label={label} onPress={onPress} fullWidth={fontScale > 1.3} />;
}

export function RunErrorTextAction({
  label,
  onPress,
  expanded,
}: {
  label: string;
  onPress: () => void;
  expanded?: boolean;
}) {
  return (
    <EllaButton
      variant="ghost"
      label={label}
      onPress={onPress}
      leading={
        expanded === undefined ? undefined : (
          <NativeSymbol
            ios={expanded ? "chevron.down" : "chevron.right"}
            android={expanded ? "chevron-down" : "chevron-forward"}
          />
        )
      }
    />
  );
}

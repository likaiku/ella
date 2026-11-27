import { useLingui } from "@lingui/react/macro";
import { native } from "../../lib/native/native";
import { EllaIconButton } from "../ui/beui/ella-button";
import { NativeSymbol } from "./native-symbol";

export function SheetCloseButton({ onPress }: { onPress: () => void }) {
  const { t } = useLingui();
  return (
    <EllaIconButton
      accessibilityLabel={t`Close`}
      onPress={onPress}
      hitSlop={7}
      style={{
        width: 30,
        height: 30,
        minWidth: 30,
        minHeight: 30,
        paddingHorizontal: 0,
        borderRadius: 15,
        backgroundColor: native.fillPressed,
      }}
      icon={<NativeSymbol ios="xmark" android="close" size={13} color={native.secondaryLabel} />}
    />
  );
}

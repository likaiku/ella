import { t } from "@lingui/core/macro";
import { mobileTokens } from "../../lib/appearance/appearance";
import { NativeSymbol } from "../native/native-symbol";
import { EllaIconButton } from "../ui/beui/ella-button";

export function ReplyDismissButton({ onPress }: { onPress: () => void }) {
  return (
    <EllaIconButton
      accessibilityLabel={t`Cancel reply`}
      onPress={onPress}
      hitSlop={8}
      icon={
        <NativeSymbol
          ios="xmark.circle.fill"
          android="close-circle"
          size={20}
          color={mobileTokens().mutedForeground}
        />
      }
    />
  );
}

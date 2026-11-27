import { useLingui } from "@lingui/react/macro";
import { Alert } from "react-native";
import { native } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";
import { EllaIconButton } from "./beui/ella-button";

export function InfoButton({ label, children }: { label: string; children: string }) {
  const { t } = useLingui();
  return (
    <EllaIconButton
      accessibilityLabel={t`About ${label}`}
      accessibilityHint={children}
      onPress={() => Alert.alert(label, children)}
      style={{
        marginStart: -4,
        minWidth: 24,
        minHeight: 24,
        paddingHorizontal: 0,
        backgroundColor: "transparent",
      }}
      icon={
        <NativeSymbol
          ios="questionmark.circle"
          android="help-circle-outline"
          size={14}
          color={native.secondaryLabel}
        />
      }
    />
  );
}

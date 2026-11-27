import { Platform, Text } from "react-native";
import type { mobileTokens } from "../../lib/appearance/appearance";
import { androidRipple, withAlpha } from "../../lib/appearance/ripple";
import { native, useMobileTokens } from "../../lib/native/native";
import { actionPressHandler } from "../../lib/native/native-control-actions";
import type { ActionProminence, NativeActionButtonProps } from "../../lib/native/native-controls";
import {
  actionAccessibilityState,
  actionFills,
  actionProminence,
} from "../../lib/native/native-controls";
import { ButtonRoot } from "../ui/beui/components/button/button";
import { EllaLoader } from "../ui/beui/ella-loader";
import { NativeSymbol } from "./native-symbol";

/** Android (and non-iOS) form buttons. iOS uses the SwiftUI button in the platform file. */
export function NativeActionButton({
  label,
  accessibilityLabel,
  accessibilityActions,
  onAccessibilityAction,
  onPress,
  disabled = false,
  busy = false,
  prominence = "primary",
  variant,
  fill,
  style,
  size = "default",
  icon,
  selected,
}: NativeActionButtonProps) {
  const tokens = useMobileTokens();
  const inactive = disabled || busy;
  const press = actionPressHandler(inactive, onPress);
  const stretches = actionFills(prominence, fill);
  const small = size === "compact";
  const effectiveProminence = actionProminence(prominence, selected);
  const compact = prominence === "plain" || prominence === "quiet";
  const colors =
    variant === "text"
      ? {
          background: "transparent",
          label: prominence === "destructive" ? tokens.destructive : tokens.link,
          border: undefined,
        }
      : buttonColors(effectiveProminence, stretches, tokens);
  return (
    <ButtonRoot
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={actionAccessibilityState(inactive, selected)}
      disabled={inactive}
      hitSlop={compact ? 8 : undefined}
      android_ripple={androidRipple(withAlpha(colors.label, 0.2))}
      onPress={press}
      variant="ghost"
      size={small ? "sm" : "md"}
      className={`min-h-0 border-0 bg-transparent p-0 ${stretches ? "self-stretch" : "self-start"}`}
      style={[
        {
          flexDirection: "row",
          gap: icon && label ? 6 : undefined,
          minHeight:
            variant === "text" && prominence === "destructive"
              ? 44
              : variant === "text" || small || compact
                ? undefined
                : 48,
          borderRadius: 12,
          alignItems: "center",
          justifyContent: "center",
          alignSelf: stretches ? "stretch" : "flex-start",
          paddingHorizontal: variant === "text" ? 0 : small ? 6 : compact ? 0 : 16,
          paddingVertical: variant === "text" ? 8 : small ? 6 : compact ? 8 : 12,
          backgroundColor: colors.background,
          borderWidth: colors.border ? 1 : 0,
          borderColor: colors.border,
        },
        style,
        Platform.OS === "android" && { overflow: "hidden" },
      ]}
    >
      {busy ? (
        <EllaLoader size="small" color={colors.label} />
      ) : (
        <>
          {icon ? (
            <NativeSymbol {...icon} size={icon.size ?? (small ? 16 : 18)} color={colors.label} />
          ) : null}
          {label ? (
            <Text
              style={{
                color: colors.label,
                flexShrink: 1,
                textAlign: "center",
                fontSize:
                  variant === "text"
                    ? 16
                    : small
                      ? 13
                      : prominence === "quiet"
                        ? 15
                        : prominence === "plain"
                          ? 17
                          : 16,
                fontWeight: variant === "text" ? "500" : compact ? "400" : "600",
              }}
            >
              {label}
            </Text>
          ) : null}
        </>
      )}
    </ButtonRoot>
  );
}

function buttonColors(
  prominence: ActionProminence,
  fill: boolean,
  tokens: ReturnType<typeof mobileTokens>,
) {
  if (prominence === "primary") {
    return { background: tokens.primary, label: tokens.primaryForeground, border: undefined };
  }
  if (prominence === "destructive" && fill) {
    return {
      background: tokens.destructiveFill,
      label: tokens.destructiveForeground,
      border: undefined,
    };
  }
  if (prominence === "destructive") {
    return { background: "transparent" as const, label: tokens.destructive, border: tokens.border };
  }
  if (prominence === "secondary") {
    return { background: "transparent" as const, label: native.label, border: tokens.border };
  }
  if (prominence === "quiet") {
    return { background: "transparent" as const, label: tokens.mutedForeground, border: undefined };
  }
  return { background: "transparent" as const, label: native.label, border: undefined };
}

import type { ComponentProps, ReactNode } from "react";
import type { PressableProps, StyleProp, ViewStyle } from "react-native";
import { Text, View } from "react-native";
import { useMobileTokens } from "../../../lib/native/native";
import type { ButtonRootProps } from "./components/button/button";
import { ButtonRoot } from "./components/button/button";
import { Loader } from "./components/loader/loader";

export type EllaButtonProps = Omit<ButtonRootProps, "children" | "variant" | "size"> & {
  label: string;
  variant?: "primary" | "secondary" | "ghost" | "outline";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  fullWidth?: boolean;
  leading?: ReactNode;
  style?: StyleProp<ViewStyle>;
};

/** Ella's accessible action button, backed by beUI Native's spring press surface. */
export function EllaButton({
  label,
  variant = "primary",
  size = "md",
  loading = false,
  fullWidth = false,
  leading,
  disabled,
  accessibilityState,
  accessibilityLabel,
  style,
  className = "",
  ...props
}: EllaButtonProps) {
  const tokens = useMobileTokens();
  const inactive = disabled || loading;
  const foreground = variant === "primary" ? tokens.primaryForeground : tokens.foreground;
  const background =
    variant === "primary" ? tokens.primary : variant === "secondary" ? tokens.card : "transparent";
  return (
    <ButtonRoot
      {...(props as Omit<PressableProps, "children">)}
      variant={variant}
      size={size}
      disabled={inactive}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ ...accessibilityState, disabled: inactive, busy: loading }}
      className={`${fullWidth ? "w-full" : ""} ${className}`}
      style={[
        {
          backgroundColor: background,
          borderColor:
            variant === "outline" || variant === "secondary" ? tokens.border : background,
          opacity: inactive ? 0.5 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Loader size={16} color={foreground} disableAnimation />
        </View>
      ) : leading ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {leading}
        </View>
      ) : null}
      <Text
        numberOfLines={1}
        style={{
          color: foreground,
          fontSize: size === "lg" ? 17 : size === "sm" ? 13 : 15,
          fontWeight: "500",
          textAlign: "center",
        }}
      >
        {label}
      </Text>
    </ButtonRoot>
  );
}

export type EllaIconButtonProps = Omit<EllaButtonProps, "label" | "leading" | "fullWidth"> & {
  accessibilityLabel: string;
  icon: ReactNode;
};

/** An icon-only action keeps a spoken name and a minimum 44-point touch area. */
export function EllaIconButton({
  accessibilityLabel,
  icon,
  variant = "ghost",
  style,
  ...props
}: EllaIconButtonProps) {
  return (
    <EllaButton
      {...props}
      label=""
      accessibilityLabel={accessibilityLabel}
      variant={variant}
      leading={icon}
      style={[{ minWidth: 44, minHeight: 44, paddingHorizontal: 0 }, style]}
    />
  );
}

export type EllaButtonComponentProps = ComponentProps<typeof EllaButton>;

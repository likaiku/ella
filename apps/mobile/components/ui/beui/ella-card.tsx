import type { ComponentProps } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { useMobileTokens } from "../../../lib/native/native";
import type { CardProps } from "./components/card/card";
import { Card } from "./components/card/card";

export type EllaCardProps = Omit<CardProps, "variant" | "size" | "style"> & {
  tone?: "card" | "muted" | "plain";
  padded?: boolean;
  style?: StyleProp<ViewStyle>;
};

/** A semantic Ella surface using beUI Native's selection and press behavior. */
export function EllaCard({
  tone = "card",
  padded = false,
  style,
  className = "",
  onPress,
  onLongPress,
  accessibilityRole,
  ...props
}: EllaCardProps) {
  const tokens = useMobileTokens();
  return (
    <Card
      {...props}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole={accessibilityRole ?? (onPress || onLongPress ? "button" : undefined)}
      variant={tone === "muted" ? "muted" : "outlined"}
      size="compact"
      className={`${tone === "plain" ? "border-transparent bg-transparent" : ""} ${className}`}
      style={[
        {
          backgroundColor:
            tone === "muted" ? tokens.muted : tone === "plain" ? "transparent" : tokens.card,
          borderColor: tone === "plain" ? "transparent" : tokens.border,
          paddingHorizontal: padded ? 16 : 0,
          paddingVertical: padded ? 14 : 0,
          overflow: tone === "plain" ? "visible" : "hidden",
        },
        style,
      ]}
    />
  );
}

export type EllaCardComponentProps = ComponentProps<typeof EllaCard>;

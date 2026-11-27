import type { ComponentProps } from "react";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";
import { View } from "react-native";
import { useMobileTokens } from "../../../lib/native/native";
import type { InputProps } from "./components/input/input";
import { Input } from "./components/input/input";

export type EllaInputProps = Omit<InputProps, "style"> & {
  /** React Native's editing affordance, mapped onto the BEUI field's disabled state. */
  editable?: boolean;
  style?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
};

/** Native text editing with beUI's focus, validation and error announcements. */
export function EllaInput({
  style,
  containerStyle,
  className = "",
  classNames,
  accessibilityLabel,
  editable,
  disabled,
  ...props
}: EllaInputProps) {
  const tokens = useMobileTokens();
  return (
    <View style={containerStyle}>
      <Input
        {...props}
        disabled={disabled || editable === false}
        accessibilityLabel={accessibilityLabel}
        className={className}
        classNames={{
          field: "bg-card",
          label: "text-foreground",
          errorMessage: "text-destructive",
          ...classNames,
        }}
        style={[
          {
            color: tokens.foreground,
            backgroundColor: tokens.card,
            fontSize: 17,
          },
          style,
        ]}
      />
    </View>
  );
}

export type EllaInputComponentProps = ComponentProps<typeof EllaInput>;

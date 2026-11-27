import type { ComponentProps } from "react";
import type { ColorValue } from "react-native";
import { useMobileTokens } from "../../../lib/native/native";
import type { LoaderProps } from "./components/loader/loader";
import { Loader } from "./components/loader/loader";

export type EllaLoaderProps = Omit<LoaderProps, "size" | "color"> & {
  size?: "small" | "medium" | "large";
  color?: ColorValue;
};

/** Ella's foreground and accessible progress semantics over beUI's real loaders. */
export function EllaLoader({ size = "medium", color, ...props }: EllaLoaderProps) {
  const tokens = useMobileTokens();
  return (
    <Loader
      {...props}
      size={size === "small" ? 16 : size === "large" ? 32 : 24}
      color={color ?? tokens.mutedForeground}
    />
  );
}

export type EllaLoaderComponentProps = ComponentProps<typeof EllaLoader>;

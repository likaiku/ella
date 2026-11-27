import type { TextStyle } from "react-native";
import { Text } from "react-native";
import { HEADER_TITLE_MAX_FONT_SCALE } from "../../../lib/native/native-controls";

/** A chat title stays in place while a placeholder is replaced by the real name. */
export function ChatTitleLabel({
  label,
  style,
}: {
  label: string;
  placeholder: boolean;
  style: TextStyle;
}) {
  return (
    <Text maxFontSizeMultiplier={HEADER_TITLE_MAX_FONT_SCALE} numberOfLines={1} style={style}>
      {label}
    </Text>
  );
}

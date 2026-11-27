import type { ComposerMention } from "@ella/core";
import { View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { BotAvatar } from "../bots/bot-avatar";
import { NativeSymbol } from "../native/native-symbol";

export const MENTION_AVATAR_SIZE = 24;

export function MentionOptionIcon({ mention }: { mention: ComposerMention }) {
  const tokens = useMobileTokens();
  if (mention.kind === "bot") {
    return (
      <BotAvatar
        color={mention.color ?? tokens.mutedForeground}
        avatarSet={mention.avatarSet}
        identity={mention.id}
        size={MENTION_AVATAR_SIZE}
      />
    );
  }
  const symbol =
    mention.kind === "routine"
      ? ({ ios: "clock", android: "time-outline" } as const)
      : mention.kind === "connector"
        ? ({ ios: "puzzlepiece.extension", android: "extension-puzzle-outline" } as const)
        : ({ ios: "person.3.fill", android: "people" } as const);
  return (
    <View
      style={{
        width: MENTION_AVATAR_SIZE,
        height: MENTION_AVATAR_SIZE,
        borderRadius: MENTION_AVATAR_SIZE / 2,
        backgroundColor: tokens.muted,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <NativeSymbol
        ios={symbol.ios}
        android={symbol.android}
        size={14}
        color={tokens.mutedForeground}
      />
    </View>
  );
}

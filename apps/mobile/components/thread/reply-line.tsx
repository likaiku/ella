import type { ReplyPreview } from "@ella/contracts";
import { isPageOriginReply, replyLabel } from "@ella/core";
import { typeScale } from "@ella/ui-tokens";
import { t } from "@lingui/core/macro";
import { Text, View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { ReplyThumbnail } from "../composer/reply-thumbnail";
import { NativeSymbol } from "../native/native-symbol";
import { ButtonRoot } from "../ui/beui/components/button/button";

export function ReplyLine({
  targetId,
  quote,
  preview,
  author,
  fallbackText,
  threadTarget,
  onJump,
}: {
  targetId?: string;
  quote?: string;
  preview?: ReplyPreview | null;
  author: string;
  fallbackText?: string;
  threadTarget?: MobileArtifactTarget;
  onJump?: (id: string) => void;
}) {
  if (!targetId && quote == null) return null;
  if (isPageOriginReply({ replyQuote: quote, replyPreview: preview })) return null;
  const unavailable = preview === null || !targetId;
  const text = replyLabel(
    quote,
    preview?.text || (preview?.attachment ? undefined : fallbackText),
    preview?.attachment,
    { photo: t`Photo`, attachment: t`Attachment` },
  );
  const tokens = mobileTokens();
  const content = (
    <>
      {unavailable ? null : (
        <NativeSymbol
          ios="arrowshape.turn.up.left"
          android="arrow-undo"
          size={12}
          color={tokens.mutedForeground}
        />
      )}
      {unavailable ? null : (
        <ReplyThumbnail attachment={preview?.attachment} threadTarget={threadTarget} />
      )}
      <Text
        numberOfLines={1}
        selectable={false}
        style={{ flexShrink: 1, color: tokens.mutedForeground, ...typeScale.footnote }}
      >
        {unavailable ? t`Original message unavailable` : `${author}: ${text}`}
      </Text>
    </>
  );
  const style = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 4,
    marginBottom: 6,
  };
  return unavailable ? (
    <View accessibilityRole="text" style={style}>
      {content}
    </View>
  ) : (
    <ButtonRoot
      onPress={() => {
        if (targetId) onJump?.(targetId);
      }}
      variant="ghost"
      size="sm"
      className="border-0 p-0"
      style={style}
    >
      {content}
    </ButtonRoot>
  );
}

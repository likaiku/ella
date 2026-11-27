import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { ActivityMarkBot } from "../bots/activity-mark";
import { ActivityMark } from "../bots/activity-mark";
import { EllaButton } from "../ui/beui/ella-button";
import { ScrollToBottomButton } from "./scroll-to-bottom-button";

/** The bots still working on a reply, under the newest message. */
export function ThreadWorkingFooter({
  bots,
  label,
  atBottom,
}: {
  bots: ReadonlyArray<ActivityMarkBot & { name?: string }>;
  label: string;
  atBottom: boolean;
}) {
  const { t } = useLingui();
  if (bots.length === 0) return null;
  return (
    <View
      accessibilityLabel={
        bots.length === 1
          ? t`${ph({ name: bots[0]?.name ?? t`Agent` })} is working`
          : t`${ph({ count: bots.length })} agents working`
      }
      accessibilityRole="text"
      style={{ minHeight: 40, marginTop: 12, justifyContent: "center" }}
    >
      <ActivityMark bots={bots} atBottom={atBottom} label={label} />
    </View>
  );
}

export function LoadEarlierButton({ loading, onPress }: { loading: boolean; onPress: () => void }) {
  const { t } = useLingui();
  return (
    <EllaButton
      label={t`Load earlier messages`}
      loading={loading}
      accessibilityHint={loading ? t`Loading…` : undefined}
      onPress={onPress}
      variant="ghost"
      size="sm"
      className="self-center"
    />
  );
}

/** Floats over the column's trailing corner, with a dot while newer messages wait below. */
export function JumpToLatestButton({
  bottomInset,
  insetEnd,
  unread,
  onPress,
}: {
  bottomInset: number;
  /** Distance from the trailing screen edge to the chat column. */
  insetEnd: number;
  unread: boolean;
  onPress: () => void;
}) {
  const tokens = mobileTokens();
  const { t } = useLingui();
  return (
    <View style={{ position: "absolute", end: insetEnd, bottom: bottomInset + 12 }}>
      <ScrollToBottomButton
        accessibilityLabel={unread ? t`Jump to latest, new messages` : t`Jump to latest`}
        onPress={onPress}
      />
      {unread ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 3,
            end: 3,
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: tokens.primary,
          }}
        />
      ) : null}
    </View>
  );
}

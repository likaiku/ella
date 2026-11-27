import { ChatMarkdown, useNativeLinkConfirm } from "@ella/chat-ui/native";
import type { MessageBlock } from "@ella/contracts";
import { cloudAgentHttpsUrl, helperCardState, displayName as safeDisplayName } from "@ella/core";
import { typeScale } from "@ella/ui-tokens";
import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import type { ViewInstance } from "react-native";
import { Pressable, Text, View } from "react-native";
import type { MobileBot, MobileSnapshot } from "../../lib/api/mobile-types";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { UserBubble } from "../../lib/messages/user-bubble";
import { withUserBubble } from "../../lib/messages/user-bubble";
import { useResolvedAppearance } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { BotMention } from "../messages/bot-mention";
import { NativeSymbol } from "../native/native-symbol";
import { ButtonRoot } from "../ui/beui/components/button/button";
import { EllaButton } from "../ui/beui/ella-button";
import { EllaCard } from "../ui/beui/ella-card";
import { useReducedMotionPreference } from "../ui/beui/hooks/use-reduced-motion";
import { RiseIn } from "../ui/beui/primitives/rise-in";
import type { MessageActionProps } from "./message-bubble";
import type { MessageRowActions } from "./message-row";

// A running helper's live card and the saved message that replaces it have different ids, so
// its row mounts again when the helper finishes. Remember open cards by agent id across that.
const openHelpers = new Set<string>();

export type SpecialMessageBlock = Extract<
  MessageBlock,
  { kind: "subagent" | "child_bot" | "cloud_agent" }
>;

export function isSpecialMessageBlock(block: MessageBlock): block is SpecialMessageBlock {
  return block.kind === "subagent" || block.kind === "child_bot" || block.kind === "cloud_agent";
}

type SpecialMessageCardProps = {
  special: SpecialMessageBlock;
  actionProps: MessageActionProps;
  bots: MobileBot[];
  members?: MobileSnapshot["members"];
  onOpenBot: (botId: string, name: string) => void;
  onHelperToggle?: MessageRowActions["helperToggle"];
  userBubble?: UserBubble;
  /** A background helper's card: the bot chat and card message that Stop names. */
  stopHelper?: { botId: string; messageId: string };
};

function HelperMessageCard({
  special,
  actionProps,
  onHelperToggle,
  userBubble,
  stopHelper,
}: Pick<SpecialMessageCardProps, "actionProps" | "onHelperToggle" | "userBubble" | "stopHelper"> & {
  special: Extract<MessageBlock, { kind: "subagent" }>;
}) {
  const colorScheme = useResolvedAppearance();
  const tokens = withUserBubble(mobileTokens(), userBubble);
  const { t } = useLingui();
  const helperHeader = useRef<ViewInstance>(null);
  const helperCard = useRef<ViewInstance>(null);
  const reduce = useReducedMotionPreference();
  const [subagentOpen, setSubagentOpen] = useState(() => openHelpers.has(special.agentId));
  // The card settles from the chat's events once the helper stops, so a stop that went through
  // stays busy until then.
  const stop = useSave({
    save: (input: NonNullable<typeof stopHelper>, send) => send("threads/stopHelper", input),
    closesScreen: true,
  });
  const running = special.status === "running";
  const { stopped, failed, body } = helperCardState(special);
  return (
    // Long-press host for the whole helper card. The header's BEUI button owns the tap, while
    // this raw surface keeps the nested press target and measured card boundary independent.
    <Pressable
      {...actionProps}
      ref={helperCard}
      collapsable={false}
      style={{
        width: "90%",
        borderRadius: 18,
        backgroundColor: tokens.card,
      }}
    >
      <ButtonRoot
        {...actionProps}
        onPress={() => {
          const toggle = () => {
            if (subagentOpen) openHelpers.delete(special.agentId);
            else openHelpers.add(special.agentId);
            setSubagentOpen(!subagentOpen);
          };
          if (onHelperToggle) {
            onHelperToggle(
              (done) =>
                helperHeader.current?.measureInWindow((_x, y) => {
                  helperCard.current?.measureInWindow((_cardX, cardY, _width, height) =>
                    done(y, cardY + height),
                  );
                }),
              toggle,
              !subagentOpen,
            );
          } else toggle();
        }}
        accessibilityState={{ expanded: subagentOpen }}
        variant="ghost"
        size="sm"
        className="border-0 p-0"
        style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 14, minHeight: 44 }}
      >
        <View ref={helperHeader} collapsable={false}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text
              style={{
                flexShrink: 1,
                flexGrow: 1,
                color: tokens.foreground,
                ...typeScale.cardTitle,
              }}
            >
              {safeDisplayName(special.name, t`subagent`)}
            </Text>
            <Text
              style={{
                color: failed
                  ? tokens.destructive
                  : running
                    ? tokens.warning
                    : stopped
                      ? tokens.mutedForeground
                      : tokens.success,
                ...typeScale.caption,
              }}
            >
              {running
                ? t`Running`
                : stopped
                  ? t`Stopped`
                  : special.status === "failed"
                    ? t`Failed`
                    : special.status === "completed"
                      ? t`Completed`
                      : special.status}
            </Text>
            <NativeSymbol
              ios={subagentOpen ? "chevron.up" : "chevron.down"}
              android={subagentOpen ? "chevron-up" : "chevron-down"}
              size={12}
              color={tokens.mutedForeground}
            />
          </View>
          {special.task ? (
            <Text
              numberOfLines={subagentOpen ? undefined : 1}
              style={{ color: tokens.mutedForeground, marginTop: 8, ...typeScale.secondary }}
            >
              {special.task}
            </Text>
          ) : null}
        </View>
      </ButtonRoot>
      {running && stopHelper ? (
        <EllaButton
          label={t`Stop`}
          variant="secondary"
          size="sm"
          loading={stop.pending}
          style={{ marginHorizontal: 16, marginBottom: 14 }}
          onPress={() => stop.run(stopHelper)}
        />
      ) : null}
      {subagentOpen && body ? (
        <RiseIn reduce={reduce} appear={subagentOpen}>
          <View style={{ paddingHorizontal: 16, paddingBottom: 14, marginTop: -6 }}>
            <ChatMarkdown palette={tokens} colorScheme={colorScheme} streaming={running}>
              {body}
            </ChatMarkdown>
          </View>
        </RiseIn>
      ) : null}
    </Pressable>
  );
}

export function SpecialMessageCard(props: SpecialMessageCardProps) {
  const { special, actionProps, bots, members, onOpenBot, userBubble } = props;
  const tokens = withUserBubble(mobileTokens(), userBubble);
  const { t } = useLingui();
  const openLink = useNativeLinkConfirm();
  if (special.kind === "subagent") return <HelperMessageCard {...props} special={special} />;
  if (special.kind === "cloud_agent") {
    const title = special.title || t`Cloud agent`;
    const statusLabel =
      special.status === "running"
        ? t`running`
        : special.status === "finished"
          ? t`finished`
          : special.status === "cancelled"
            ? t`cancelled`
            : special.status === "expired"
              ? t`expired`
              : t`failed`;
    const running = special.status === "running";
    const failed = special.status !== "running" && special.status !== "finished";
    const prHref = cloudAgentHttpsUrl(special.prUrl);
    const href = prHref ?? cloudAgentHttpsUrl(special.url);
    return (
      <EllaCard
        {...actionProps}
        onPress={
          href
            ? () => {
                openLink(href);
              }
            : undefined
        }
        testID="cloud-agent-card"
        accessibilityRole={href ? "link" : "text"}
        accessibilityLabel={`${title}: ${statusLabel}`}
        disabled={!href}
        padded
        style={{
          width: "90%",
          borderRadius: 18,
          backgroundColor: tokens.card,
          paddingHorizontal: 16,
          paddingVertical: 14,
        }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ flexShrink: 1, color: tokens.cardForeground, ...typeScale.cardTitle }}>
            {title}
          </Text>
          <Text
            style={{
              color: failed ? tokens.destructive : running ? tokens.warning : tokens.success,
              ...typeScale.caption,
            }}
          >
            {statusLabel}
          </Text>
        </View>
        {prHref ? (
          <Text style={{ color: tokens.mutedForeground, marginTop: 8, ...typeScale.secondary }}>
            {t`Pull request`}
          </Text>
        ) : special.branch ? (
          <Text style={{ color: tokens.mutedForeground, marginTop: 8, ...typeScale.secondary }}>
            {special.branch}
          </Text>
        ) : null}
      </EllaCard>
    );
  }
  if (special.kind === "child_bot") {
    return (
      <Text
        {...actionProps}
        style={{
          alignSelf: "flex-start",
          paddingHorizontal: 4,
          color: tokens.mutedForeground,
          ...typeScale.body,
        }}
      >
        <BotMention
          block={special}
          color={
            bots.find((bot) => bot.id === special.botId)?.color ??
            members?.find((member) => member.botId === special.botId)?.color
          }
          tokens={tokens}
          onOpenBot={onOpenBot}
        />
        {special.status === "archived"
          ? ` ${t`archived`}`
          : special.status === "deleted"
            ? ` ${t`deleted`}`
            : null}
      </Text>
    );
  }
  return null;
}

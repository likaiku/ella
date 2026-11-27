import type { MessageBlock } from "@ella/contracts";
import { approvalDetailLabel, approvalDetailRows } from "@ella/core";
import { fontWeight, typeScale } from "@ella/ui-tokens";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { plainAskTitle } from "../../lib/cards/ask-title";
import { useMobileTokens } from "../../lib/native/native";
import { BotAvatar } from "../bots/bot-avatar";
import { AskActions } from "../cards/AskActions";
import { AskReceiptView } from "../cards/ask-receipt";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";
import { EllaCard } from "../ui/beui/ella-card";
import type { MessageActionProps } from "./message-bubble";

export function ChannelApprovalCard({
  block,
  bot,
  canAnswer,
  arrivedAt,
  statusLabel,
  actionProps,
  onAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  bot?: Pick<Parameters<typeof BotAvatar>[0], "color" | "avatarSet" | "identity"> & {
    name?: string;
  };
  canAnswer: boolean;
  arrivedAt: string;
  statusLabel: string;
  actionProps: MessageActionProps;
  onAnswer: (answer: string) => Promise<void>;
}) {
  const { t, i18n } = useLingui();
  const tokens = useMobileTokens();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const title = plainAskTitle(block.text);
  const fields = approvalDetailRows(block.detail);
  const close = () => setOpen(false);
  return (
    <>
      <EllaCard
        {...actionProps}
        accessibilityLabel={`${t`Details`}, ${title}, ${statusLabel}`}
        onPress={() => setOpen(true)}
        style={[styles.card, { backgroundColor: tokens.accent, borderColor: tokens.border }]}
        testID="channel-approval-open"
      >
        <NativeSymbol
          ios="checkmark.shield"
          android="shield-checkmark"
          color={tokens.accentForeground}
          size={20}
        />
        <View style={styles.summary}>
          <Text style={[typeScale.cardTitle, { color: tokens.foreground }]}>{title}</Text>
          <Text style={[typeScale.caption, { color: tokens.mutedForeground }]}>{statusLabel}</Text>
        </View>
        <NativeSymbol
          ios="chevron.forward"
          android="chevron-forward"
          color={tokens.accentForeground}
          size={14}
        />
      </EllaCard>
      {open ? (
        <Modal visible onRequestClose={close} animationType="slide" presentationStyle="fullScreen">
          <View
            accessibilityViewIsModal
            testID="channel-approval-details"
            style={[styles.page, { backgroundColor: tokens.background, paddingTop: insets.top }]}
          >
            <View style={[styles.header, { borderColor: tokens.border }]}>
              <NativeActionButton
                label={t`Back`}
                accessibilityLabel={t`Back to chat`}
                prominence="plain"
                icon={{ ios: "chevron.backward", android: "arrow-back" }}
                onPress={close}
              />
              <Text
                accessibilityRole="header"
                style={[styles.headerTitle, { color: tokens.foreground }]}
              >
                {t`Approvals`}
              </Text>
              <View style={styles.headerEnd} />
            </View>
            <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
              {bot ? (
                <View style={styles.author}>
                  <BotAvatar {...bot} size={42} />
                  <View style={styles.summary}>
                    <Text style={[typeScale.cardTitle, { color: tokens.foreground }]}>
                      {bot.name ?? t`Agent`}
                    </Text>
                    <Text style={[typeScale.caption, { color: tokens.mutedForeground }]}>
                      {new Date(arrivedAt).toLocaleTimeString(i18n.locale, {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </Text>
                  </View>
                </View>
              ) : null}
              <Text style={[styles.title, { color: tokens.foreground }]}>{title}</Text>
              {block.receipt ? (
                <AskReceiptView receipt={block.receipt} />
              ) : block.detail ? (
                <View
                  style={[
                    styles.scope,
                    { backgroundColor: tokens.card, borderColor: tokens.border },
                  ]}
                >
                  {fields ? (
                    fields.map(({ key, value }, index) => (
                      <View
                        key={index}
                        style={[
                          styles.field,
                          { borderColor: tokens.border },
                          index > 0 && styles.fieldDivider,
                        ]}
                      >
                        <Text
                          style={[
                            styles.fieldLabel,
                            typeScale.secondary,
                            { color: tokens.mutedForeground },
                          ]}
                        >
                          {approvalDetailLabel(key, i18n.locale)}
                        </Text>
                        <Text
                          selectable
                          style={[
                            styles.fieldValue,
                            typeScale.secondary,
                            { color: tokens.foreground },
                          ]}
                        >
                          {value}
                        </Text>
                      </View>
                    ))
                  ) : (
                    <Text
                      selectable
                      style={[styles.raw, typeScale.secondary, { color: tokens.foreground }]}
                    >
                      {block.detail}
                    </Text>
                  )}
                </View>
              ) : null}
              <View style={styles.status}>
                <NativeSymbol
                  ios={block.status === "answered" ? "checkmark.circle" : "lock"}
                  android={block.status === "answered" ? "checkmark-circle" : "lock-closed"}
                  color={tokens.mutedForeground}
                  size={14}
                />
                <Text style={[typeScale.secondary, { color: tokens.mutedForeground }]}>
                  {statusLabel}
                </Text>
              </View>
            </ScrollView>
            <View
              style={[
                styles.footer,
                { borderColor: tokens.border, paddingBottom: Math.max(insets.bottom, 12) },
              ]}
            >
              {canAnswer && block.status !== "answered" && block.actions?.length ? (
                <AskActions
                  actions={block.actions}
                  site={block.site}
                  approval
                  onAnswer={onAnswer}
                />
              ) : (
                <NativeActionButton
                  label={t`Back to chat`}
                  prominence="secondary"
                  fill
                  onPress={close}
                />
              )}
            </View>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
  },
  summary: { flex: 1, minWidth: 0, gap: 3 },
  page: { flex: 1 },
  header: {
    minHeight: 51,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerEnd: { width: 64 },
  headerTitle: { flex: 1, textAlign: "center", ...typeScale.cardTitle },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 24, paddingTop: 28, paddingBottom: 24, gap: 18 },
  author: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { fontSize: 28, lineHeight: 36, fontWeight: fontWeight.semibold },
  scope: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14 },
  field: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12 },
  fieldDivider: { borderTopWidth: StyleSheet.hairlineWidth },
  fieldLabel: { flex: 1 },
  fieldValue: { flex: 2, textAlign: "right", fontFamily: "Menlo" },
  raw: { paddingVertical: 12, fontFamily: "Menlo" },
  status: { flexDirection: "row", alignItems: "center", gap: 8 },
  footer: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});

import type { ConversationReplyInput, ConversationTakeoverReason } from "@ella/contracts";
import { ConversationTakeoverReasonSchema, WIDGET_MESSAGE_MAX_CHARS } from "@ella/contracts";
import { newClientId } from "@ella/core";
import { conversationTakeoverReasonLabel } from "@ella/i18n/conversation-handoff";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { presentMessageActionSheet } from "../../lib/messages/message-action-sheet";
import { useResolvedAppearance } from "../../lib/native/native";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { NativeActionButton } from "../native/native-action-button";
import { LoadFailure } from "../ui/load-failure";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "./settings-group";

type HandoffDecision =
  | { kind: "takeover"; reasonCode: ConversationTakeoverReason }
  | { kind: "release" };

type HandoffAction = HandoffDecision | { kind: "reply"; input: ConversationReplyInput };

export function ConversationHandoff({ conversationId }: { conversationId: string }) {
  const { t } = useLingui();
  const colorScheme = useResolvedAppearance();
  const read = rpcQuery("messaging/conversations/list", { conversationId });
  const query = useScreenQuery(read);
  const conversation = query.data?.conversations.find((entry) => entry.id === conversationId);
  const [draft, setDraft] = useState<{
    preview?: string;
    replyToMessageId?: string;
    clientNonce: string;
    content: string;
  }>();
  const action = useSave({
    save: async (command: HandoffAction, send) => {
      if (command.kind === "reply") await send("messaging/conversations/reply", command.input);
      else if (command.kind === "release")
        await send("messaging/conversations/release", { conversationId });
      else
        await send("messaging/conversations/takeover", {
          conversationId,
          reasonCode: command.reasonCode,
        });
    },
    stale: [read.queryKey],
    onSaved: () => setDraft(undefined),
    onFailed: (error) => Alert.alert(errorText(error)),
  });

  if (query.isError && !query.isFetching) {
    return <LoadFailure message={errorText(query.error)} onRetry={() => void query.refetch()} />;
  }
  if (!query.isFetchedAfterMount || !conversation) return null;

  const statuses = {
    bot_active: t`Bot answering`,
    waiting_human: t`Waiting for a person`,
    human_active: t`Answered by a person`,
    bot_resuming: t`Bot resuming`,
    closed: t`Closed`,
  };
  const takeOver = t`Take over`;
  const release = t`Return to bot`;
  const reply = t`Reply`;
  const activeDraft = conversation.canReply ? draft : undefined;

  function confirm(command: HandoffDecision, label: string, detail?: string) {
    Alert.alert(label, detail, [
      { text: t`Cancel`, style: "cancel" },
      { text: label, onPress: () => action.run(command) },
    ]);
  }

  function chooseTakeoverReason() {
    presentMessageActionSheet({
      title: t`Takeover reason`,
      actions: ConversationTakeoverReasonSchema.options.map((reasonCode) => {
        const text = conversationTakeoverReasonLabel(reasonCode);
        return { text, onPress: () => confirm({ kind: "takeover", reasonCode }, takeOver, text) };
      }),
      cancel: t`Cancel`,
      more: t`More`,
      colorScheme,
    });
  }

  return (
    <SettingsGroup>
      <SettingsRow
        title={statuses[conversation.takeoverStatus]}
        trailing={
          conversation.canTakeOver ? (
            <NativeActionButton
              label={takeOver}
              prominence="quiet"
              variant="text"
              size="compact"
              fill={false}
              disabled={action.pending}
              onPress={chooseTakeoverReason}
            />
          ) : conversation.canRelease && !activeDraft ? (
            <NativeActionButton
              label={release}
              prominence="quiet"
              variant="text"
              size="compact"
              fill={false}
              disabled={action.pending}
              onPress={() => confirm({ kind: "release" }, release)}
            />
          ) : null
        }
      />
      {conversation.canReply && !activeDraft ? (
        <SettingsRow
          title={reply}
          accessibilityRole="button"
          chevron="down"
          disabled={action.pending}
          onPress={() =>
            setDraft({
              preview: conversation.lastMessagePreview,
              replyToMessageId: conversation.replyToMessageId,
              clientNonce: newClientId(),
              content: "",
            })
          }
        />
      ) : null}
      {activeDraft ? (
        <SettingsRow
          title={activeDraft.preview ? t`Reply to message` : reply}
          detail={activeDraft.preview}
          trailing={
            <NativeActionButton
              label={t`Cancel`}
              prominence="quiet"
              variant="text"
              size="compact"
              fill={false}
              disabled={action.pending}
              onPress={() => setDraft(undefined)}
            />
          }
        />
      ) : null}
      {activeDraft ? (
        <SettingsInputRow
          accessibilityLabel={reply}
          placeholder={reply}
          multiline
          editable={!action.pending}
          maxLength={WIDGET_MESSAGE_MAX_CHARS}
          value={activeDraft.content}
          onChangeText={(content) =>
            setDraft({ ...activeDraft, content, clientNonce: newClientId() })
          }
        />
      ) : null}
      {activeDraft ? (
        <SettingsRow
          title={t`Send reply`}
          accessibilityRole="button"
          prominent
          disabled={action.pending || !activeDraft.content.trim()}
          onPress={() =>
            action.run({
              kind: "reply",
              input: {
                conversationId,
                replyToMessageId: activeDraft.replyToMessageId,
                content: activeDraft.content,
                clientNonce: activeDraft.clientNonce,
              },
            })
          }
        />
      ) : null}
    </SettingsGroup>
  );
}

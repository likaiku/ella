import { truncateReplyQuote } from "@ella/contracts";
import { typeScale } from "@ella/ui-tokens";
import { t } from "@lingui/core/macro";
import { useMemo, useState } from "react";
import { Modal, ScrollView, TextInput, View } from "react-native";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { useSheetPadding } from "../../lib/layout/side-insets";
import { quotableMessageSegments } from "../../lib/messages/message-presentation";
import { useMobileTokens } from "../../lib/native/native";
import { EllaButton } from "../ui/beui/ella-button";

export function QuoteSheet({
  message,
  onCancel,
  onQuote,
}: {
  message: MobileMessage;
  onCancel: () => void;
  onQuote: (excerpt: string) => void;
}) {
  const tokens = useMobileTokens();
  const sheetPadding = useSheetPadding();
  const segments = useMemo(() => quotableMessageSegments(message.role, message.blocks), [message]);
  const [selection, setSelection] = useState<{
    segment: number;
    start: number;
    end: number;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const selectedText = selection === null ? undefined : segments[selection.segment];
  const start = selection ? Math.min(selection.start, selection.end) : 0;
  const end = selection ? Math.max(selection.start, selection.end) : 0;
  const excerpt =
    selectedText === undefined ? "" : truncateReplyQuote(selectedText.slice(start, end).trim());

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onCancel}>
      <View
        accessibilityViewIsModal
        style={{
          flex: 1,
          backgroundColor: tokens.background,
          ...sheetPadding,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 20,
            paddingBottom: 12,
          }}
        >
          <EllaButton label={t`Cancel`} variant="ghost" onPress={onCancel} />
          <EllaButton
            disabled={!excerpt}
            label={t`Quote`}
            variant={excerpt ? "primary" : "ghost"}
            onPress={() => onQuote(excerpt)}
          />
        </View>
        <ScrollView style={{ flex: 1, paddingHorizontal: 20 }}>
          {segments.map((text, index) => (
            // Native selection boundary: the sheet needs platform selection handles and a
            // non-scrolling field whose remount rejects edits to the quoted source.
            <TextInput
              key={`${index}:${revision}`}
              multiline
              scrollEnabled={false}
              showSoftInputOnFocus={false}
              value={text}
              // Any edit (paste, hardware keyboard, dictation) remounts the
              // field with the source text — the excerpt slices the original,
              // so the displayed text must never diverge from it.
              onChangeText={() => setRevision((value) => value + 1)}
              style={{
                color: tokens.foreground,
                ...typeScale.body,
                padding: 0,
                marginTop: index === 0 ? 0 : 12,
                textAlignVertical: "top",
              }}
              onSelectionChange={(event) => {
                const range = event.nativeEvent.selection;
                // A collapsed caret (tap, focus change, the Quote press
                // itself) keeps the last real span armed.
                if (range.start === range.end) return;
                setSelection({ segment: index, ...range });
              }}
            />
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

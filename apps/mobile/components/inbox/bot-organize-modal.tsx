import { SNOOZE_PRESETS, snoozePresetTime } from "@ella/core";
import { useLingui } from "@lingui/react/macro";
import type { ComponentRef, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ViewStyle } from "react-native";
import {
  findNodeHandle,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  KeyboardControllerNative,
  KeyboardEvents,
  KeyboardAvoidingView as SheetKeyboardAvoidingView,
} from "react-native-keyboard-controller";
import type { MobileBot, MobileBotSection } from "../../lib/api/mobile-types";
import { errorText } from "../../lib/api/user-error";
import { mobileTokens } from "../../lib/appearance/appearance";
import { SNOOZE_LABELS } from "../../lib/inbox/inbox-swipe";
import { confirmDeleteSection } from "../../lib/inbox/sections/confirm-delete-section";
import { native, useThemedStyles } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSheet, useNativeSheet } from "../native/native-sheet";
import { NativeSymbol } from "../native/native-symbol";
import { EllaButton } from "../ui/beui/ella-button";
import { EllaCard } from "../ui/beui/ella-card";
import { EllaInput } from "../ui/beui/ella-input";

export type BotOrganizationUpdate = {
  pinned?: boolean;
  sectionId?: string | null;
  notifyOnFinish?: boolean;
};

export function BotOrganizeModal({
  bot,
  sections,
  onClose,
  onUpdate,
  onCreateSection,
  onRenameSection,
  onDeleteSection,
  snoozed,
  onSnooze,
}: {
  bot: Pick<MobileBot, "name" | "pinned" | "sectionId"> &
    Partial<Pick<MobileBot, "notifyOnFinish">>;
  sections: MobileBotSection[];
  onClose: () => void;
  onUpdate: (update: BotOrganizationUpdate) => Promise<void>;
  onCreateSection: (name: string) => Promise<void>;
  onRenameSection: (sectionId: string, name: string) => Promise<void>;
  onDeleteSection: (sectionId: string) => Promise<void>;
  /** Snoozed until a time still ahead. */
  snoozed?: boolean;
  /** An ISO wake time, or null to unsnooze. */
  onSnooze?: (until: string | null) => Promise<void>;
}) {
  const Sheet = useNativeSheet();
  const styles = useThemedStyles(createBotOrganizeStyles);
  const { t, i18n } = useLingui();
  const currentSection = sections.find((section) => section.id === bot.sectionId) ?? null;
  const [mode, setMode] = useState<"idle" | "create" | "rename">("idle");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(request: () => Promise<void>, fallback = t`Could not update chat`) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await request();
      onClose();
    } catch (err) {
      setError(errorText(err, fallback));
      setSaving(false);
    }
  }

  function startCreate() {
    setMode("create");
    setName("");
    setError(null);
  }

  function startRename() {
    if (!currentSection) return;
    setMode("rename");
    setName(currentSection.name);
    setError(null);
  }

  function confirmDelete() {
    if (!currentSection) return;
    confirmDeleteSection(
      currentSection,
      () => void save(() => onDeleteSection(currentSection.id), t`Could not delete section`),
    );
  }

  if (Sheet === undefined) return null;

  const content = (
    <View
      style={
        Sheet
          ? styles.nativeSheet
          : Platform.OS === "ios"
            ? [styles.nativeSheet, styles.formSheetContent]
            : styles.sheet
      }
    >
      <Text style={styles.title} numberOfLines={1}>
        {bot.name}
      </Text>
      <EllaCard
        tone="plain"
        accessibilityRole="button"
        accessibilityLabel={bot.pinned ? t`Unpin` : t`Pin`}
        disabled={saving}
        onPress={() => void save(() => onUpdate({ pinned: !bot.pinned }))}
        style={styles.action}
      >
        <NativeSymbol
          ios={bot.pinned ? "pin.slash" : "pin"}
          android={bot.pinned ? "pin-outline" : "pin"}
          size={18}
        />
        <Text style={styles.actionLabel}>{bot.pinned ? t`Unpin` : t`Pin`}</Text>
      </EllaCard>
      {typeof bot.notifyOnFinish === "boolean" ? (
        <EllaCard
          tone="plain"
          accessibilityRole="button"
          accessibilityLabel={
            bot.notifyOnFinish ? t`Silence notifications` : t`Resume notifications`
          }
          disabled={saving}
          onPress={() => void save(() => onUpdate({ notifyOnFinish: !bot.notifyOnFinish }))}
          style={styles.action}
        >
          <NativeSymbol
            ios={bot.notifyOnFinish ? "bell.slash" : "bell"}
            android={bot.notifyOnFinish ? "notifications-off-outline" : "notifications-outline"}
            size={18}
          />
          <Text style={styles.actionLabel}>
            {bot.notifyOnFinish ? t`Silence notifications` : t`Resume notifications`}
          </Text>
        </EllaCard>
      ) : null}
      {onSnooze && snoozed ? (
        <EllaCard
          tone="plain"
          accessibilityRole="button"
          accessibilityLabel={t`Unsnooze`}
          disabled={saving}
          onPress={() => void save(() => onSnooze(null))}
          style={styles.action}
        >
          <NativeSymbol ios="moon.zzz" android="moon-outline" size={18} />
          <Text style={styles.actionLabel}>{t`Unsnooze`}</Text>
        </EllaCard>
      ) : null}
      {onSnooze && !snoozed ? (
        <>
          <Text style={styles.sectionLabel}>{t`Snooze`}</Text>
          {SNOOZE_PRESETS.map((preset) => (
            <EllaCard
              key={preset}
              tone="plain"
              accessibilityRole="button"
              accessibilityLabel={i18n._(SNOOZE_LABELS[preset])}
              disabled={saving}
              onPress={() =>
                void save(() => onSnooze(snoozePresetTime(preset, new Date()).toISOString()))
              }
              style={styles.action}
            >
              <Text style={styles.actionLabel}>{i18n._(SNOOZE_LABELS[preset])}</Text>
            </EllaCard>
          ))}
        </>
      ) : null}
      <Text style={styles.sectionLabel}>{t`Move to`}</Text>
      <ScrollView
        style={styles.sectionOptions}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled={Sheet ? true : undefined}
      >
        {sections.map((section) => (
          <SectionOption
            key={section.id}
            label={section.name}
            selected={bot.sectionId === section.id}
            disabled={saving || bot.sectionId === section.id}
            onPress={() => void save(() => onUpdate({ sectionId: section.id }))}
          />
        ))}
        <SectionOption
          label={t`Unassigned`}
          selected={bot.sectionId === null}
          disabled={saving || bot.sectionId === null}
          onPress={() => void save(() => onUpdate({ sectionId: null }))}
        />
      </ScrollView>
      {mode === "create" || mode === "rename" ? (
        <View style={styles.newSectionRow}>
          <EllaInput
            autoFocus
            value={name}
            onChangeText={setName}
            maxLength={60}
            placeholder={t`Section name`}
            containerStyle={{ flex: 1 }}
            style={[styles.newSectionInput, Sheet ? styles.nativeSheetInput : null]}
          />
          <NativeActionButton
            label={mode === "rename" ? t`Save` : t`Create`}
            accessibilityLabel={mode === "rename" ? t`Save section name` : t`Create section`}
            fill={false}
            style={{ alignSelf: "center" }}
            disabled={
              saving || !name.trim() || (mode === "rename" && name.trim() === currentSection?.name)
            }
            onPress={() => {
              const trimmed = name.trim();
              if (mode === "rename" && currentSection) {
                void save(() => onRenameSection(currentSection.id, trimmed));
                return;
              }
              void save(() => onCreateSection(trimmed));
            }}
          />
        </View>
      ) : (
        <>
          <EllaCard
            tone="plain"
            accessibilityRole="button"
            accessibilityLabel={t`New section`}
            disabled={saving}
            onPress={startCreate}
            style={styles.action}
          >
            <NativeSymbol ios="folder.badge.plus" android="folder-outline" size={18} />
            <Text style={styles.actionLabel}>{t`New section`}</Text>
          </EllaCard>
          {currentSection ? (
            <EllaCard
              tone="plain"
              accessibilityRole="button"
              accessibilityLabel={t`Rename section`}
              disabled={saving}
              onPress={startRename}
              style={styles.action}
            >
              <NativeSymbol ios="pencil" android="pencil-outline" size={18} />
              <Text style={styles.actionLabel}>{t`Rename section`}</Text>
            </EllaCard>
          ) : null}
          {currentSection ? (
            <EllaCard
              tone="plain"
              accessibilityRole="button"
              accessibilityLabel={t`Delete section`}
              disabled={saving}
              onPress={confirmDelete}
              style={styles.action}
            >
              <NativeSymbol
                ios="trash"
                android="trash-outline"
                size={18}
                color={mobileTokens().destructive}
              />
              <Text style={[styles.actionLabel, styles.destructive]}>{t`Delete section`}</Text>
            </EllaCard>
          ) : null}
        </>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <NativeActionButton
        label={t`Cancel`}
        prominence="secondary"
        fill
        style={styles.cancel}
        onPress={onClose}
      />
    </View>
  );
  if (Sheet) {
    return (
      <NativeSheet Sheet={Sheet} onClose={onClose} label={bot.name}>
        {content}
      </NativeSheet>
    );
  }
  if (Platform.OS === "ios") {
    return (
      <Modal
        animationType="slide"
        presentationStyle="formSheet"
        allowSwipeDismissal
        onRequestClose={onClose}
      >
        <FormSheetKeyboardAvoidingView style={styles.formSheet}>
          {content}
        </FormSheetKeyboardAvoidingView>
      </Modal>
    );
  }
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.overlay}>
        <EllaButton
          label=""
          accessibilityLabel={t`Close chat organization`}
          variant="ghost"
          disableAnimation
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        {content}
      </KeyboardAvoidingView>
    </Modal>
  );
}

// The sheet starts below the top of the screen; offsetting by its window position keeps Cancel
// above the keyboard. The measurement fails while the sheet is still being presented, so it is
// repeated whenever the keyboard is about to show. React Native's `measureInWindow` cannot replace
// it: on the New Architecture it ignores the form sheet's own position.
function FormSheetKeyboardAvoidingView({
  style,
  children,
}: {
  style: ViewStyle;
  children: ReactNode;
}) {
  // The library still types its ref as the View component, not the host instance it holds.
  const ref = useRef<ComponentRef<typeof SheetKeyboardAvoidingView>>(null);
  const [offset, setOffset] = useState(0);
  const measure = useCallback(() => {
    const tag = findNodeHandle(ref.current);
    if (tag == null) return;
    KeyboardControllerNative.viewPositionInWindow(tag).then(
      ({ y }) => setOffset(y),
      () => {},
    );
  }, []);
  useEffect(() => {
    const subscription = KeyboardEvents.addListener("keyboardWillShow", measure);
    return () => subscription.remove();
  }, [measure]);
  return (
    <SheetKeyboardAvoidingView
      ref={ref}
      behavior="padding"
      keyboardVerticalOffset={offset}
      onLayout={measure}
      style={style}
    >
      {children}
    </SheetKeyboardAvoidingView>
  );
}

function SectionOption({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const styles = useThemedStyles(createBotOrganizeStyles);
  return (
    <EllaCard
      tone="plain"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      selected={selected}
      disabled={disabled}
      onPress={onPress}
      style={styles.sectionOption}
    >
      <NativeSymbol ios="folder" android="folder-outline" size={18} />
      <Text style={styles.actionLabel} numberOfLines={1}>
        {label}
      </Text>
      {selected ? <NativeSymbol ios="checkmark" android="checkmark" size={17} /> : null}
    </EllaCard>
  );
}

function createBotOrganizeStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: "flex-end",
      backgroundColor: tokens.overlay,
    },
    sheet: {
      maxHeight: "82%",
      flexShrink: 1,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      backgroundColor: native.fillPressed,
      paddingHorizontal: 16,
      paddingTop: 18,
      paddingBottom: 28,
    },
    formSheet: { flex: 1, backgroundColor: tokens.background, paddingTop: 18 },
    // The keyboard shrinks the section list so the name field stays visible.
    formSheetContent: { flexShrink: 1 },
    nativeSheet: {
      paddingHorizontal: 16,
      paddingBottom: 28,
    },
    title: {
      color: native.label,
      fontSize: 18,
      fontWeight: "600",
      paddingHorizontal: 8,
      paddingBottom: 10,
    },
    action: {
      minHeight: 46,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      borderRadius: 11,
      paddingHorizontal: 10,
    },
    actionLabel: {
      flex: 1,
      color: native.label,
      fontSize: 16,
    },
    sectionLabel: {
      color: native.secondaryLabel,
      fontSize: 13,
      fontWeight: "600",
      paddingHorizontal: 10,
      paddingTop: 12,
      paddingBottom: 6,
    },
    sectionOptions: {
      maxHeight: 230,
      flexShrink: 1,
    },
    sectionOption: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      borderRadius: 11,
      paddingHorizontal: 10,
    },
    newSectionRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    // The sheet surface is the card fill, so the field sits on the screen background.
    nativeSheetInput: { backgroundColor: tokens.background },
    newSectionInput: {
      backgroundColor: native.fill,
      color: native.label,
      fontSize: 17,
    },
    destructive: { color: tokens.destructive },
    error: {
      color: tokens.destructive,
      fontSize: 13,
      paddingHorizontal: 10,
      paddingTop: 8,
    },
    cancel: { marginTop: 14 },
  });
}

import { useLingui } from "@lingui/react/macro";
import { lazy, Suspense } from "react";
import type { TextInputProps } from "react-native";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import { isNameDialogAvailable } from "../../lib/native/name-dialog-available";
import { useThemedStyles } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { EllaInput } from "./beui/ella-input";

const ComposeNameDialog = lazy(() => import("./name-dialog-compose"));

export type NameDialogProps = {
  draft: string;
  error: string | null;
  saving: boolean;
  onChange: (value: string) => void;
  onSave: (value: string) => void;
  onClose: () => void;
};

export function NameDialog(props: NameDialogProps) {
  const fallback = <FallbackNameDialog {...props} />;
  if (Platform.OS !== "android" || !isNameDialogAvailable()) return fallback;
  return (
    <Suspense fallback={null}>
      <ComposeNameDialog {...props} />
    </Suspense>
  );
}

function FallbackNameDialog({ draft, error, saving, onChange, onSave, onClose }: NameDialogProps) {
  const { t } = useLingui();
  return (
    <TextFieldDialog
      title={t`Edit name`}
      label={t`Name`}
      submitLabel={t`Save`}
      value={draft}
      error={error}
      saving={saving}
      input={{ autoComplete: "name", maxLength: 80, selectTextOnFocus: true }}
      onChange={onChange}
      onSubmit={onSave}
      onClose={onClose}
    />
  );
}

/** A single-field dialog for platforms without a system text prompt. */
export function TextFieldDialog({
  title,
  label,
  submitLabel,
  value,
  error,
  saving,
  input,
  extraAction,
  onChange,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  submitLabel: string;
  value: string;
  error: string | null;
  saving: boolean;
  input?: Omit<TextInputProps, "value" | "onChangeText">;
  /** One more button beside Cancel and submit. */
  extraAction?: { label: string; onPress: () => void };
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const disabled = saving || !value.trim();
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.overlay}>
        {/* Non-accessible modal backdrop: dismissal is not a screen-reader action. */}
        <Pressable
          accessible={false}
          importantForAccessibility="no"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <View accessibilityViewIsModal style={styles.dialog}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <EllaInput
            label={label}
            accessibilityLabel={label}
            autoFocus
            editable={!saving}
            returnKeyType="done"
            {...input}
            onChangeText={onChange}
            onSubmitEditing={() => {
              if (!disabled) onSubmit(value);
            }}
            error={error ?? undefined}
            value={value}
          />
          <View style={styles.actions}>
            <NativeActionButton
              label={t`Cancel`}
              variant="text"
              prominence="quiet"
              disabled={saving}
              onPress={onClose}
            />
            {extraAction ? (
              <NativeActionButton
                label={extraAction.label}
                variant="text"
                prominence="quiet"
                disabled={saving}
                onPress={extraAction.onPress}
              />
            ) : null}
            <NativeActionButton
              label={submitLabel}
              variant="text"
              disabled={disabled}
              onPress={() => onSubmit(value)}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function createStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      padding: 24,
      backgroundColor: tokens.overlay,
    },
    dialog: {
      width: "100%",
      maxWidth: 560,
      borderRadius: 28,
      padding: 24,
      gap: 16,
      backgroundColor: tokens.card,
    },
    title: { fontSize: 24, lineHeight: 32, color: tokens.foreground },
    actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  });
}

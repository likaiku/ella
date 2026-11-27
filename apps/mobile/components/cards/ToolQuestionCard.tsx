import type { MessageBlock, ToolQuestionDraft, ToolQuestionField } from "@ella/contracts";
import {
  toolQuestionInitialDraft,
  toolQuestionSentValues,
  toolQuestionShownStatus,
} from "@ella/contracts";
import { fontWeight, typeScale } from "@ella/ui-tokens";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { useMobileTokens } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { useThreadReadOnly } from "../../lib/thread/thread-read-only";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/beui/components/select/select";
import { Switch as BeUISwitch } from "../ui/beui/components/switch/switch";
import { EllaButton } from "../ui/beui/ella-button";
import { EllaCard } from "../ui/beui/ella-card";
import { EllaInput } from "../ui/beui/ella-input";

type ToolQuestionBlock = Extract<MessageBlock, { kind: "tool_question" }>;

const styles = StyleSheet.create({
  card: { maxWidth: 576, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 14, gap: 10 },
  field: { gap: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  input: {
    minHeight: 42,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});

const KEYBOARDS = {
  email: "email-address",
  uri: "url",
  date: "default",
  "date-time": "default",
} as const;

function QuestionField({
  field,
  value,
  disabled,
  onChange,
}: {
  field: ToolQuestionField;
  value: ToolQuestionDraft[string];
  disabled: boolean;
  onChange: (value: ToolQuestionDraft[string]) => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const label = (
    <Text style={[typeScale.secondary, { color: tokens.foreground }]}>{field.label}</Text>
  );
  const description = field.description ? (
    <Text style={[typeScale.caption, { color: tokens.mutedForeground }]}>{field.description}</Text>
  ) : null;
  if (field.type === "boolean")
    return (
      <View style={styles.field}>
        <View style={styles.row}>
          <View style={{ flex: 1 }}>{label}</View>
          <BeUISwitch
            accessibilityLabel={field.label}
            checked={value === true}
            disabled={disabled}
            onCheckedChange={onChange}
          />
        </View>
        {description}
      </View>
    );
  if (field.type === "choice")
    return (
      <View style={styles.field}>
        <Select
          value={typeof value === "string" ? value : undefined}
          disabled={disabled}
          onValueChange={onChange}
        >
          <SelectTrigger accessibilityLabel={field.label}>
            <SelectValue
              placeholder={field.required ? field.label : t`None`}
              className="text-muted-foreground"
            />
          </SelectTrigger>
          <SelectContent>
            {field.options.map((option) => (
              <SelectItem key={option.value} value={option.value} label={option.label}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {description}
      </View>
    );
  return (
    <View style={styles.field}>
      {label}
      <EllaInput
        accessibilityLabel={field.label}
        value={value === undefined ? "" : String(value)}
        disabled={disabled}
        autoCapitalize={field.type === "text" && !field.format ? "sentences" : "none"}
        keyboardType={
          field.type === "number"
            ? // The number pads have no minus key on iOS.
              field.minimum === undefined || field.minimum < 0
              ? "numbers-and-punctuation"
              : field.integer
                ? "number-pad"
                : "decimal-pad"
            : field.format
              ? KEYBOARDS[field.format]
              : "default"
        }
        maxLength={field.type === "text" ? field.maxLength : undefined}
        onChangeText={onChange}
        containerStyle={styles.input}
      />
      {description}
    </View>
  );
}

/**
 * A question a tool's server asked while its call waits. Every word of it is the server's, shown
 * as plain text.
 */
export function ToolQuestionCard({
  block,
  messageId,
  target,
  canAnswer,
}: {
  block: ToolQuestionBlock;
  messageId: string;
  target: MobileArtifactTarget;
  canAnswer: boolean;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const readOnly = useThreadReadOnly();
  const { question } = block;
  const [values, setValues] = useState<ToolQuestionDraft>(() =>
    toolQuestionInitialDraft(question.fields),
  );
  const answer = useSave({
    save: (input: { action: "accept" | "decline"; values?: ToolQuestionDraft }, send) =>
      send("threads/answerToolQuestion", {
        ...target,
        messageId,
        action: input.action,
        ...(input.values ? { values: toolQuestionSentValues(question.fields, input.values) } : {}),
      }),
  });
  const sent = answer.input && !answer.pending && !answer.error ? answer.input.action : undefined;
  const status = toolQuestionShownStatus(block.status, sent);
  const open = status === "pending" && canAnswer && !readOnly;
  return (
    <EllaCard testID="tool-question-card" padded style={styles.card}>
      <Text style={[typeScale.caption, { color: tokens.mutedForeground }]}>{question.source}</Text>
      <Text style={[typeScale.body, { color: tokens.foreground }]}>{question.message}</Text>
      {open ? (
        <>
          {question.fields.map((field) => (
            <QuestionField
              key={field.name}
              field={field}
              value={values[field.name]}
              disabled={answer.pending}
              onChange={(value) => setValues((now) => ({ ...now, [field.name]: value }))}
            />
          ))}
          <View style={styles.actions}>
            <EllaButton
              label={t`Accept`}
              loading={answer.pending && answer.input?.action === "accept"}
              disabled={answer.pending}
              onPress={() => answer.run({ action: "accept", values })}
            />
            <EllaButton
              label={t`Decline`}
              variant="secondary"
              disabled={answer.pending}
              onPress={() => answer.run({ action: "decline" })}
            />
          </View>
          {answer.error ? (
            <Text
              accessibilityRole="alert"
              style={[typeScale.caption, { color: tokens.destructive }]}
            >
              {errorText(answer.error, t`Could not submit this answer`)}
            </Text>
          ) : null}
        </>
      ) : status === "pending" ? null : (
        <Text
          style={[
            typeScale.secondary,
            {
              color: status === "accepted" ? tokens.success : tokens.mutedForeground,
              fontWeight: fontWeight.medium,
            },
          ]}
        >
          {status === "accepted" ? t`Sent` : status === "declined" ? t`Declined` : t`Expired`}
        </Text>
      )}
    </EllaCard>
  );
}

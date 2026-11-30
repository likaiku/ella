import { Field, FieldError, FieldGroup, FieldLabel, OptionSelect, SwitchField } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useId, useMemo } from "react";
import { useSpaceQueries } from "../../../../lib/query/query";
import type { BuilderPanelProps } from "./builder-panel";

/**
 * How replies arrive: in the chat, in the message list, read aloud, and whether finishing a run
 * notifies the owner.
 */
export function InteractionPanel({ config, disabled, update, issue }: BuilderPanelProps) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const replyModeId = useId();
  const voiceId = useId();
  const voices = useQuery({ ...queries.voice.voices.queryOptions({ input: {} }) }).data ?? [];
  const voiceOptions = useMemo(() => {
    const options = voices.map((voice) => ({ value: voice.id, label: voice.label }));
    const saved = config.interaction.voiceId;
    if (saved && !options.some((option) => option.value === saved)) {
      options.unshift({ value: saved, label: t`${saved} (unavailable)` });
    }
    return [{ value: "", label: t`Default` }, ...options];
  }, [voices, config.interaction.voiceId, t]);
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={replyModeId}>
          <Trans>Replies</Trans>
        </FieldLabel>
        <OptionSelect
          id={replyModeId}
          value={config.interaction.replyMode ?? "default"}
          disabled={disabled}
          options={[
            { value: "default", label: t`Default` },
            { value: "chat", label: t`In the chat` },
            { value: "messages", label: t`In the message list` },
          ]}
          onValueChange={(mode) =>
            update((current) => ({
              ...current,
              interaction: {
                ...current.interaction,
                replyMode: mode === "default" ? undefined : mode,
              },
            }))
          }
        />
      </Field>
      <SwitchField
        label={<Trans>Read replies aloud</Trans>}
        checked={config.interaction.autoSpeak ?? false}
        disabled={disabled}
        onCheckedChange={(checked) =>
          update((current) => ({
            ...current,
            interaction: { ...current.interaction, autoSpeak: checked },
          }))
        }
      />
      <Field>
        <FieldLabel htmlFor={voiceId}>
          <Trans>Voice</Trans>
        </FieldLabel>
        <OptionSelect
          id={voiceId}
          value={config.interaction.voiceId ?? ""}
          disabled={disabled}
          options={voiceOptions}
          onValueChange={(voice) =>
            update((current) => ({
              ...current,
              interaction: {
                ...current.interaction,
                voiceId: voice || undefined,
              },
            }))
          }
        />
      </Field>
      <SwitchField
        label={<Trans>Notify when a run finishes</Trans>}
        checked={config.interaction.notifyOnFinish ?? true}
        disabled={disabled}
        onCheckedChange={(checked) =>
          update((current) => ({
            ...current,
            interaction: { ...current.interaction, notifyOnFinish: checked },
          }))
        }
      />
      {issue ? <FieldError>{issue}</FieldError> : null}
    </FieldGroup>
  );
}

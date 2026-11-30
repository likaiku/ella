import { Field, FieldError, FieldGroup, FieldLabel, Input, Textarea } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import type { BuilderPanelProps } from "./builder-panel";

export function InstructionsPanel({ config, disabled, update, issue }: BuilderPanelProps) {
  const { t } = useLingui();
  const systemId = useId();
  const styleId = useId();
  const languageId = useId();
  const instructions = config.instructions;
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={systemId}>
          <Trans>System instructions</Trans>
        </FieldLabel>
        <Textarea
          id={systemId}
          value={instructions.system}
          rows={12}
          maxLength={64_000}
          disabled={disabled}
          placeholder={t`What this agent does and how it works`}
          onChange={(event) =>
            update((current) => ({
              ...current,
              instructions: { ...current.instructions, system: event.target.value },
            }))
          }
        />
      </Field>
      {issue ? <FieldError>{issue}</FieldError> : null}
      <Field>
        <FieldLabel htmlFor={styleId}>
          <Trans>Response style</Trans>
        </FieldLabel>
        <Textarea
          id={styleId}
          value={instructions.responseStyle ?? ""}
          rows={2}
          maxLength={8_000}
          disabled={disabled}
          onChange={(event) =>
            update((current) => ({
              ...current,
              instructions: { ...current.instructions, responseStyle: event.target.value },
            }))
          }
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={languageId}>
          <Trans>Language</Trans>
        </FieldLabel>
        <Input
          id={languageId}
          value={instructions.language ?? ""}
          maxLength={32}
          disabled={disabled}
          placeholder={t`en`}
          onChange={(event) => {
            const value = event.target.value;
            update((current) => ({
              ...current,
              instructions: {
                ...current.instructions,
                language: value.trim() ? value : undefined,
              },
            }));
          }}
        />
      </Field>
    </FieldGroup>
  );
}

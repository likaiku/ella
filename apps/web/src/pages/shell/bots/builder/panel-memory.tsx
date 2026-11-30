import { Field, FieldError, FieldGroup, FieldLabel, Input, OptionSelect } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import type { BuilderPanelProps } from "./builder-panel";

type MemoryValue = "disabled" | "existing-policy" | "configured";

/** Which memory this agent reads and writes while it works. */
export function MemoryPanel({ config, disabled, update, issue }: BuilderPanelProps) {
  const { t } = useLingui();
  const modeId = useId();
  const policyId = useId();
  const memory = config.memory;
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={modeId}>
          <Trans>Memory</Trans>
        </FieldLabel>
        <OptionSelect
          id={modeId}
          value={memory.mode}
          disabled={disabled}
          options={[
            { value: "existing-policy", label: t`This space's memory` },
            { value: "disabled", label: t`No memory` },
            { value: "configured", label: t`A memory policy` },
          ]}
          onValueChange={(mode: MemoryValue) =>
            update((current) => ({
              ...current,
              memory: {
                mode,
                policyRef: mode === "configured" ? current.memory.policyRef : undefined,
              },
            }))
          }
        />
      </Field>
      {memory.mode === "configured" ? (
        <Field>
          <FieldLabel htmlFor={policyId}>
            <Trans>Policy</Trans>
          </FieldLabel>
          <Input
            id={policyId}
            value={memory.policyRef ?? ""}
            maxLength={200}
            disabled={disabled}
            onChange={(event) =>
              update((current) => ({
                ...current,
                memory: {
                  ...current.memory,
                  policyRef: event.target.value.trim() ? event.target.value : undefined,
                },
              }))
            }
          />
        </Field>
      ) : null}
      {issue ? <FieldError>{issue}</FieldError> : null}
    </FieldGroup>
  );
}

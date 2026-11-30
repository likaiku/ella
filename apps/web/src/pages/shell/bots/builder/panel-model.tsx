import { Field, FieldError, FieldGroup, FieldLabel, OptionSelect } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useId, useMemo } from "react";
import {
  connectedModelOptions,
  modelOptionKey,
  parseModelOptionKey,
  thinkingLevelLabel,
} from "../../../../lib/models/model-catalog";
import { useSpaceQueries } from "../../../../lib/query/query";
import type { BuilderPanelProps } from "./builder-panel";

type FallbackValue = "default" | "disabled" | "configured-order";
type ThinkingValue = string;

/**
 * Which model runs this agent: the space's model as it changes, or one model pinned with its
 * thinking level. Only connected models can be pinned.
 */
export function ModelPanel({ config, disabled, update, issue }: BuilderPanelProps) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const modeId = useId();
  const modelId = useId();
  const thinkingId = useId();
  const fallbackId = useId();
  const credentials = useQuery(queries.models.credentials.queryOptions()).data ?? [];
  const catalog = useQuery(queries.models.list.queryOptions()).data ?? [];
  const choices = useMemo(
    () => connectedModelOptions(credentials, catalog),
    [credentials, catalog],
  );
  const pinnedKey =
    config.model.provider && config.model.modelId
      ? modelOptionKey(config.model.provider, config.model.modelId)
      : null;
  const modelOptions = useMemo(() => {
    const options = choices.map((choice) => ({ value: choice.key, label: choice.label }));
    if (pinnedKey && !options.some((option) => option.value === pinnedKey)) {
      options.unshift({ value: pinnedKey, label: t`${config.model.modelId} (not connected)` });
    }
    return options;
  }, [choices, pinnedKey, config.model.modelId, t]);
  const catalogEntry = pinnedKey
    ? catalog.find((entry) => modelOptionKey(entry.provider, entry.id) === pinnedKey)
    : undefined;
  const thinkingLevels = catalogEntry?.thinkingLevels ?? [];
  const thinkingOptions: { value: ThinkingValue; label: string }[] = [
    { value: "", label: t`Default` },
    ...thinkingLevels
      .filter((level) => level !== "off")
      .map((level) => ({ value: level as ThinkingValue, label: thinkingLevelLabel(level) })),
  ];
  const savedThinking = config.model.thinkingLevel ?? "";
  if (savedThinking && !thinkingOptions.some((option) => option.value === savedThinking)) {
    thinkingOptions.push({ value: savedThinking, label: savedThinking });
  }
  const fallbackValue: FallbackValue = config.model.fallbackPolicy ?? "default";
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={modeId}>
          <Trans>Model</Trans>
        </FieldLabel>
        <OptionSelect
          id={modeId}
          value={config.model.mode}
          disabled={disabled}
          options={[
            { value: "inherit", label: t`Space default` },
            { value: "pinned", label: t`Pinned model`, disabled: choices.length === 0 },
          ]}
          onValueChange={(mode) => {
            update((current) => ({
              ...current,
              model:
                mode === "inherit"
                  ? { mode: "inherit", fallbackPolicy: current.model.fallbackPolicy }
                  : {
                      mode: "pinned",
                      provider: choices[0]?.provider,
                      modelId: choices[0]?.modelId,
                      fallbackPolicy: current.model.fallbackPolicy,
                    },
            }));
          }}
        />
      </Field>
      {config.model.mode === "pinned" ? (
        <>
          <Field>
            <FieldLabel htmlFor={modelId}>
              <Trans>Model</Trans>
            </FieldLabel>
            <OptionSelect
              id={modelId}
              value={pinnedKey}
              disabled={disabled}
              options={modelOptions}
              onValueChange={(key) => {
                const parsed = parseModelOptionKey(key);
                if (!parsed) return;
                update((current) => ({
                  ...current,
                  model: {
                    mode: "pinned",
                    provider: parsed.provider,
                    modelId: parsed.modelId,
                    fallbackPolicy: current.model.fallbackPolicy,
                  },
                }));
              }}
            />
          </Field>
          {thinkingOptions.length > 1 ? (
            <Field>
              <FieldLabel htmlFor={thinkingId}>
                <Trans>Thinking</Trans>
              </FieldLabel>
              <OptionSelect
                id={thinkingId}
                value={savedThinking}
                disabled={disabled}
                options={thinkingOptions}
                onValueChange={(level) =>
                  update((current) => ({
                    ...current,
                    model: {
                      ...current.model,
                      thinkingLevel: level || undefined,
                    },
                  }))
                }
              />
            </Field>
          ) : null}
        </>
      ) : null}
      <Field>
        <FieldLabel htmlFor={fallbackId}>
          <Trans>Fallback</Trans>
        </FieldLabel>
        <OptionSelect
          id={fallbackId}
          value={fallbackValue}
          disabled={disabled}
          options={[
            { value: "default", label: t`Default` },
            { value: "disabled", label: t`Disabled` },
            { value: "configured-order", label: t`Fallback order` },
          ]}
          onValueChange={(value) =>
            update((current) => ({
              ...current,
              model: {
                ...current.model,
                fallbackPolicy: value === "default" ? undefined : value,
              },
            }))
          }
        />
      </Field>
      {issue ? <FieldError>{issue}</FieldError> : null}
    </FieldGroup>
  );
}

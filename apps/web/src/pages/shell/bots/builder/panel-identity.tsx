import type { Bot } from "@ella/contracts";
import { BOT_DESCRIPTION_MAX_LENGTH, BOT_NAME_MAX_LENGTH } from "@ella/contracts";
import { Field, FieldError, FieldGroup, FieldLabel, Input, Textarea } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { useSave, useSpaceQueries } from "../../../../lib/query/query";
import { errorText } from "../../../../lib/query/user-error";
import type { BuilderPanelProps } from "./builder-panel";

function parseTags(text: string): string[] {
  return [
    ...new Set(
      text
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * The agent's own name and description: saved into the draft metadata, and onto the bot itself
 * once the field is left, so the chat list and the configuration agree.
 */
export function IdentityPanel({
  config,
  disabled,
  update,
  issue,
  bot,
}: BuilderPanelProps & { bot: Bot }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const nameId = useId();
  const descriptionId = useId();
  const tagsId = useId();
  const rename = useSave({
    save: (patch: { name?: string; description?: string }, rpc) =>
      rpc.bots.update({ botId: bot.id, ...patch }),
    stale: [
      queries.bots.get.key({ input: { botId: bot.id } }),
      queries.bootstrap.key({ input: {} }),
    ],
  });
  const [tagsText, setTagsText] = useState(() => config.metadata.tags.join(", "));
  const [shownTags, setShownTags] = useState(config.metadata.tags);
  if (shownTags !== config.metadata.tags) {
    setShownTags(config.metadata.tags);
    setTagsText(config.metadata.tags.join(", "));
  }
  const name = config.metadata.displayName;
  const description = config.metadata.description;
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={nameId}>
          <Trans>Name</Trans>
        </FieldLabel>
        <Input
          id={nameId}
          value={name}
          maxLength={BOT_NAME_MAX_LENGTH}
          disabled={disabled}
          onChange={(event) =>
            update((current) => ({
              ...current,
              metadata: { ...current.metadata, displayName: event.target.value },
            }))
          }
          onBlur={() => {
            const next = name.trim();
            if (next && next !== bot.name) rename.run({ name: next });
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={descriptionId}>
          <Trans>Description</Trans>
        </FieldLabel>
        <Textarea
          id={descriptionId}
          value={description}
          rows={3}
          maxLength={Math.min(BOT_DESCRIPTION_MAX_LENGTH, 2_000)}
          disabled={disabled}
          onChange={(event) =>
            update((current) => ({
              ...current,
              metadata: { ...current.metadata, description: event.target.value },
            }))
          }
          onBlur={() => {
            const next = description.trim();
            if (next !== bot.description.trim()) rename.run({ description: next });
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={tagsId}>
          <Trans>Tags</Trans>
        </FieldLabel>
        <Input
          id={tagsId}
          value={tagsText}
          placeholder={t`ops, support`}
          disabled={disabled}
          onChange={(event) => {
            setTagsText(event.target.value);
            update((current) => ({
              ...current,
              metadata: { ...current.metadata, tags: parseTags(event.target.value) },
            }));
          }}
        />
      </Field>
      {issue ? <FieldError>{issue}</FieldError> : null}
      {rename.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(rename.error)}
        </p>
      ) : null}
    </FieldGroup>
  );
}

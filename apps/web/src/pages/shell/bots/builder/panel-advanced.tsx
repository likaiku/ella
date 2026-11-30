import type { AuthorizationPermissionKey, Bot, UpdateBotInput } from "@ella/contracts";
import { AUTHORIZATION_PERMISSION_KEYS } from "@ella/contracts";
import {
  Checkbox,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
  Input,
  SwitchField,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { useAuthorizationLabels } from "../../../../components/spaces/authorization-labels";
import { useSave, useSpaceQueries } from "../../../../lib/query/query";
import { errorText } from "../../../../lib/query/user-error";
import type { BuilderPanelProps } from "./builder-panel";

type BotToggle = "dailyCheckIns" | "crossSpaceCommunication" | "fleetManagement";

/**
 * The lowest-level settings: the permissions this agent asks for, the approval and network
 * profiles it runs under, and the bot-wide switches that do not belong to one run's config.
 */
export function AdvancedPanel({
  config,
  disabled,
  update,
  issue,
  bot,
}: BuilderPanelProps & { bot: Bot }) {
  const { t } = useLingui();
  const labels = useAuthorizationLabels();
  const queries = useSpaceQueries();
  const approvalId = useId();
  const networkId = useId();
  const [filter, setFilter] = useState("");
  const requested = new Set(config.safety.requestedPermissions as AuthorizationPermissionKey[]);
  const permissionKeys = filter.trim()
    ? AUTHORIZATION_PERMISSION_KEYS.filter((key) =>
        labels.permissions[key].toLowerCase().includes(filter.trim().toLowerCase()),
      )
    : AUTHORIZATION_PERMISSION_KEYS;
  const toggle = useSave({
    save: (patch: UpdateBotInput, rpc) => rpc.bots.update(patch),
    stale: [
      queries.bots.get.key({ input: { botId: bot.id } }),
      queries.bootstrap.key({ input: {} }),
    ],
  });
  const toggles: { key: BotToggle; label: string }[] = [];
  if (bot.dailyCheckIns !== undefined)
    toggles.push({ key: "dailyCheckIns", label: t`Daily check-ins on unfinished work` });
  if (bot.crossSpaceCommunication !== undefined)
    toggles.push({ key: "crossSpaceCommunication", label: t`Allow cross-space bot communication` });
  if (bot.fleetManagement !== undefined)
    toggles.push({ key: "fleetManagement", label: t`Manage other bots` });
  return (
    <FieldGroup>
      <Field>
        <FieldTitle>
          <Trans>Requested permissions</Trans>
        </FieldTitle>
        <Input
          type="search"
          value={filter}
          placeholder={t`Search permissions`}
          aria-label={t`Search permissions`}
          disabled={disabled}
          onChange={(event) => setFilter(event.target.value)}
        />
        <fieldset className="max-h-72 space-y-1.5 overflow-y-auto border-y border-border py-2">
          <legend className="sr-only">
            <Trans>Requested permissions</Trans>
          </legend>
          {permissionKeys.map((key) => (
            <div key={key} className="flex min-h-6 items-center gap-2 text-body-sm">
              <Checkbox
                aria-label={labels.permissions[key]}
                checked={requested.has(key)}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  update((current) => ({
                    ...current,
                    safety: {
                      ...current.safety,
                      requestedPermissions: checked
                        ? [...current.safety.requestedPermissions, key]
                        : current.safety.requestedPermissions.filter((entry) => entry !== key),
                    },
                  }))
                }
              />
              {labels.permissions[key]}
            </div>
          ))}
        </fieldset>
        <FieldDescription>
          <Trans>Requests only; the space's policy decides what the agent may do.</Trans>
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={approvalId}>
          <Trans>Approval profile</Trans>
        </FieldLabel>
        <Input
          id={approvalId}
          value={config.safety.approvalProfileRef ?? ""}
          maxLength={200}
          disabled={disabled}
          onChange={(event) =>
            update((current) => ({
              ...current,
              safety: {
                ...current.safety,
                approvalProfileRef: event.target.value.trim() ? event.target.value : undefined,
              },
            }))
          }
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={networkId}>
          <Trans>Network profile</Trans>
        </FieldLabel>
        <Input
          id={networkId}
          value={config.safety.networkProfileRef ?? ""}
          maxLength={200}
          disabled={disabled}
          onChange={(event) =>
            update((current) => ({
              ...current,
              safety: {
                ...current.safety,
                networkProfileRef: event.target.value.trim() ? event.target.value : undefined,
              },
            }))
          }
        />
      </Field>
      {toggles.map(({ key, label }) => (
        <SwitchField
          key={key}
          label={label}
          checked={bot[key] ?? false}
          disabled={disabled}
          onCheckedChange={(checked) =>
            toggle.run({ botId: bot.id, [key]: checked } as UpdateBotInput)
          }
        />
      ))}
      {issue ? <FieldError>{issue}</FieldError> : null}
      {toggle.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(toggle.error)}
        </p>
      ) : null}
    </FieldGroup>
  );
}

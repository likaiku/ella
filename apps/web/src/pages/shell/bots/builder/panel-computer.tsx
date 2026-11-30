import { FieldError, FieldGroup, SwitchField } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useSpaceQueries } from "../../../../lib/query/query";
import type { BuilderPanelProps } from "./builder-panel";

/**
 * Whether this agent may use the computer set up for it. A draft only names a computer once the
 * bot has one in its settings, so an agent without one is pointed there rather than offered a
 * picker over computers that are not its own.
 */
export function ComputerPanel({ config, disabled, update, issue, botId }: BuilderPanelProps) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const cloud = useQuery(queries.cloudComputers.list.queryOptions()).data;
  const reference = config.capabilities.computer;
  const computerId = reference?.computerId;
  const name = cloud?.computers.find((computer) => computer.id === computerId)?.botName;
  return (
    <FieldGroup>
      <SwitchField
        label={<Trans>Use a computer</Trans>}
        description={computerId ? (name ?? t`This agent's computer`) : undefined}
        checked={reference?.enabled ?? false}
        disabled={disabled || !computerId}
        onCheckedChange={(checked) => {
          if (!computerId) return;
          update((current) => ({
            ...current,
            capabilities: {
              ...current.capabilities,
              computer: { enabled: checked, computerId },
            },
          }));
        }}
      />
      {!computerId ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>
            This agent has no computer yet. Set one up in{" "}
            <Link
              to={`/app/${encodeURIComponent(botId)}`}
              className="underline underline-offset-4 hover:text-foreground"
            >
              bot settings
            </Link>
            .
          </Trans>
        </p>
      ) : null}
      {issue ? <FieldError>{issue}</FieldError> : null}
    </FieldGroup>
  );
}

import type { WidgetConnection } from "@ella/contracts";
import { Button, Field, FieldLabel, Input, OptionSelect, SectionHeading } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import type { QueryKey } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

/** The same path the server mounts, so the snippet a page pastes points at this deployment. */
const WIDGET_SCRIPT_PATH = "/api/v1/messaging/widget/embed.js";

/**
 * A bot's embeddable chat: the pages that may carry it, and the one line those pages paste. Which
 * sites are allowed is the whole setting; saving none turns the chat off and removes its frame.
 */
export function MessagingWidgetSettings({ bots }: { bots: Array<{ id: string; name: string }> }) {
  const { t } = useLingui();
  const [botId, setBotId] = useState(bots[0]?.id ?? "");
  const queries = useSpaceQueries();
  const read = queries.messaging.installations.widget.get.queryOptions({ input: { botId } });
  const connection = useQuery({ ...read, enabled: Boolean(botId) });
  return (
    <section data-testid="messaging-widget">
      <SectionHeading variant="label">
        <Trans>Web chat</Trans>
      </SectionHeading>
      {bots.length > 1 ? (
        <OptionSelect
          aria-label={t`Bot`}
          value={botId || null}
          options={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
          onValueChange={(next) => setBotId(next ?? "")}
          className="mt-3"
        />
      ) : null}
      <WidgetSites
        // A different bot or a different saved list starts the field over from what is saved.
        key={`${botId}:${connection.data?.origins.join(",") ?? ""}`}
        botId={botId}
        connection={connection.data ?? null}
        loading={connection.isPending}
        failed={connection.isError}
        queryKey={read.queryKey}
      />
    </section>
  );
}

function WidgetSites({
  botId,
  connection,
  loading,
  failed,
  queryKey,
}: {
  botId: string;
  connection: WidgetConnection | null;
  loading: boolean;
  failed: boolean;
  queryKey: QueryKey;
}) {
  const [sites, setSites] = useState(connection?.origins.join(", ") ?? "");
  const [copied, setCopied] = useState(false);
  const save = useSave<string[]>({
    stale: [queryKey],
    save: (origins, client) => client.messaging.installations.widget.set({ botId, origins }),
  });
  const id = `widget-sites-${botId}`;
  const snippet = connection
    ? `<script src="${window.location.origin}${WIDGET_SCRIPT_PATH}" data-connection="${connection.connectionId}" async></script>`
    : "";

  return (
    <form
      className="mt-4 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.run(
          sites
            .split(/[\s,]+/)
            .map((site) => site.trim())
            .filter(Boolean),
        );
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>
          <Trans>Sites</Trans>
        </FieldLabel>
        <Input
          id={id}
          value={sites}
          placeholder="https://example.com"
          disabled={loading || failed}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setSites(event.target.value)}
        />
      </Field>
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={save.pending || loading || failed}
      >
        {save.pending ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
      </Button>
      {save.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(save.error)}
        </p>
      ) : null}
      {connection ? (
        <div className="rounded-lg border border-border px-3 py-3">
          <p className="text-body-sm text-muted-foreground">
            <Trans>Embed code</Trans>
          </p>
          <code data-testid="widget-snippet" className="mt-2 block text-body-sm break-all">
            {snippet}
          </code>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="mt-2"
            onClick={() => {
              void navigator.clipboard.writeText(snippet).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied ? <Trans>Copied</Trans> : <Trans>Copy</Trans>}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

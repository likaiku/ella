import { MESSAGING_REPLAY_AUDIT_ACTION } from "@ella/contracts";
import { Button } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { SettingsPageHeader } from "../../components/settings/SettingsPageHeader";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { providerLabel } from "../../lib/integrations/messaging";
import { useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { useBoundSpaceId } from "../../lib/query/space-rpc";

export function useMessagingWebhookReplays() {
  const boundSpaceId = useBoundSpaceId();
  const requestedSpaceId = boundSpaceId === undefined ? selectedSpaceId() : boundSpaceId;
  const queries = useSpaceQueries();
  // The default shell leaves the header unset. Ask the server which Space that selects.
  const me = useQuery({ ...queries.me.queryOptions(), enabled: !requestedSpaceId }).data;
  const spaceId = requestedSpaceId ?? me?.spaceId;
  return useInfiniteQuery({
    ...queries.audit.events.infiniteOptions({
      input: (cursor: string | null) => ({
        spaceId: spaceId ?? undefined,
        action: MESSAGING_REPLAY_AUDIT_ACTION,
        cursor: cursor ?? undefined,
        limit: 20,
      }),
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.nextCursor,
    }),
    enabled: Boolean(spaceId),
    gcTime: 0,
    refetchOnWindowFocus: "always",
  });
}

export function MessagingWebhookReplays({
  replays,
  onBack,
}: {
  replays: ReturnType<typeof useMessagingWebhookReplays>;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const events = replays.isError ? [] : (replays.data?.pages.flatMap((page) => page.events) ?? []);
  return (
    <section className="space-y-4" data-testid="messaging-webhook-replays">
      <SettingsPageHeader title={t`Webhook replays`} onBack={onBack} />
      {replays.isError ? (
        <p role="alert" className="text-body-sm text-destructive">
          <Trans>Couldn't load webhook replays.</Trans>
        </p>
      ) : events.length ? (
        <SettingsGroup>
          <ul className="divide-y divide-border">
            {events.map((event) => {
              const provider = event.metadata.provider;
              const name = typeof provider === "string" ? providerLabel(provider) : undefined;
              return (
                <li key={event.id}>
                  <SettingsRow
                    label={name && name !== provider ? name : <Trans>Channel</Trans>}
                    control={
                      <time dateTime={event.createdAt} className="text-label text-muted-foreground">
                        {new Date(event.createdAt).toLocaleString()}
                      </time>
                    }
                  />
                </li>
              );
            })}
          </ul>
        </SettingsGroup>
      ) : replays.isSuccess ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>No webhook replays.</Trans>
        </p>
      ) : null}
      {replays.hasNextPage && !replays.isError ? (
        <Button
          variant="outline"
          disabled={replays.isFetchingNextPage}
          onClick={() => void replays.fetchNextPage()}
        >
          <Trans>Load more</Trans>
        </Button>
      ) : null}
    </section>
  );
}

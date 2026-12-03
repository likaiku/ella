import { Button } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { providerLabel } from "../../lib/integrations/messaging";
import { useSpaceQueries } from "../../lib/query/query";

export function MessagingRoutingFailures({
  onOpenConversation,
}: {
  onOpenConversation: (conversationId: string) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [open, setOpen] = useState(false);
  const queue = useInfiniteQuery(
    queries.messaging.routing.failures.infiniteOptions({
      input: (cursor: string | null) => ({ cursor: cursor ?? undefined, limit: 10 }),
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.nextCursor,
    }),
  );
  const items = queue.data?.pages.flatMap((page) => page.items) ?? [];
  if (!items.length && !queue.isError) return null;

  return (
    <SettingsGroup data-testid="messaging-routing-failures">
      <SettingsRow
        label={<Trans>Routing failures</Trans>}
        control={
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <Trans>Hide</Trans> : <Trans>Show</Trans>}
          </Button>
        }
      />
      {open ? (
        <>
          {queue.isError ? (
            <SettingsRow
              label={
                <span role="alert">
                  <Trans>Couldn't load routing failures</Trans>
                </span>
              }
              control={
                <Button size="sm" variant="ghost" onClick={() => void queue.refetch()}>
                  <Trans>Retry</Trans>
                </Button>
              }
            />
          ) : null}
          {items.length ? (
            <ul className="divide-y divide-border">
              {items.map((item) => (
                <li key={item.id}>
                  <SettingsRow
                    label={
                      item.reason === "routing_unmatched" ? (
                        <Trans>No routing rule matched</Trans>
                      ) : (
                        <Trans>Agent or channel unavailable</Trans>
                      )
                    }
                    control={
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onOpenConversation(item.conversationId)}
                      >
                        <Trans>Open conversation</Trans>
                      </Button>
                    }
                  >
                    <span className="flex flex-wrap gap-x-2 text-label text-muted-foreground">
                      {item.conversationName ? <span>{item.conversationName}</span> : null}
                      <span>{providerLabel(item.provider)}</span>
                      <time dateTime={item.failedAt}>
                        {new Date(item.failedAt).toLocaleString()}
                      </time>
                      {item.policyVersion === null ? null : (
                        <span>{t`Policy version ${item.policyVersion}`}</span>
                      )}
                    </span>
                  </SettingsRow>
                </li>
              ))}
            </ul>
          ) : null}
          {queue.hasNextPage ? (
            <div className="px-4 py-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={queue.isFetchingNextPage}
                onClick={() => void queue.fetchNextPage()}
              >
                <Trans>Load more</Trans>
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </SettingsGroup>
  );
}

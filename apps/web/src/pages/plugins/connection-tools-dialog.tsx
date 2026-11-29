import type { Connection, ConnectionCatalogItem } from "@ella/contracts";
import { appToolLabel } from "@ella/core";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
} from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

/**
 * Chooses the tools one connected account may use. Every tool is allowed until an account is
 * limited, so saving every tool clears the restriction instead of storing the whole list.
 */
export function ConnectionToolsDialog({
  item,
  connection,
  open,
  onClose,
  onSaved,
}: {
  item: ConnectionCatalogItem;
  connection: Connection;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [chosen, setChosen] = useState<string[]>([]);
  const listed = useQuery(
    queries.connections.tools.queryOptions({
      input: open
        ? { connectorId: item.connectorId, provider: item.slug, connectionId: connection.id }
        : skipToken,
    }),
  );
  const tools = listed.data ?? [];
  useEffect(() => {
    if (!listed.data) return;
    setChosen(listed.data.filter((tool) => tool.allowed).map((tool) => tool.name));
  }, [listed.data]);
  const save = useSave<{ connectionId: string; tools: string[] }, { allowedTools: string[] }>({
    save: (input, rpc) => rpc.connections.setAllowedTools(input),
    stale: [queries.connections.list.key()],
    onSaved: () => {
      onSaved();
      onClose();
    },
  });

  const nothingChosen = tools.length > 0 && chosen.length === 0;
  return (
    <Dialog open={open} onOpenChange={(next: boolean) => (next ? undefined : onClose())}>
      <DialogContent size="md" data-testid="connection-tools-dialog">
        <DialogHeader>
          <DialogTitle>{t`${item.name} tools`}</DialogTitle>
          <DialogDescription>{t`Choose what ${connection.displayName} may do.`}</DialogDescription>
        </DialogHeader>
        {listed.isPending ? (
          <div className="grid min-h-24 place-items-center">
            <Spinner aria-label={t`Loading tools…`} />
          </div>
        ) : listed.isError ? (
          <p role="alert" className="text-body text-destructive">
            {errorText(listed.error, t`Could not load tools.`)}
          </p>
        ) : tools.length === 0 ? (
          <p className="text-body text-muted-foreground">{t`This app reports no tools.`}</p>
        ) : (
          <div className="-mx-2 max-h-80 overflow-y-auto px-2">
            {tools.map((tool) => (
              <div
                key={tool.name}
                className="flex items-start gap-2 rounded-md px-1 py-1.5 hover:bg-accent/60"
              >
                <Checkbox
                  className="mt-0.5"
                  aria-label={appToolLabel(tool.name, item.slug)}
                  checked={chosen.includes(tool.name)}
                  onCheckedChange={(checked: boolean) =>
                    setChosen((current) =>
                      checked
                        ? [...current, tool.name]
                        : current.filter((name) => name !== tool.name),
                    )
                  }
                />
                <span className="min-w-0">
                  <span className="block text-body">{appToolLabel(tool.name, item.slug)}</span>
                  {tool.description ? (
                    <span className="block text-body-sm text-muted-foreground">
                      {tool.description}
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        )}
        {nothingChosen ? (
          <p className="text-body-sm text-destructive">{t`Choose at least one tool.`}</p>
        ) : save.error ? (
          <p role="alert" className="text-body-sm text-destructive">
            {errorText(save.error, t`Could not save the tools.`)}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t`Cancel`}
          </Button>
          <Button
            type="button"
            disabled={save.pending || nothingChosen || listed.isPending}
            onClick={() =>
              save.run({
                connectionId: connection.id,
                tools: chosen.length === tools.length ? [] : chosen,
              })
            }
          >
            {save.pending ? t`Saving…` : t`Save`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

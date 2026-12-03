import type { BotMcpServerEntry } from "@ella/contracts";
import { mcpServerNeedsSignIn } from "@ella/contracts";
import { Button, Input, Spinner } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { McpServerHealthLine } from "../../../components/integrations/McpServerHealthLine";
import { connectMcpEndpoint, connectMcpOauth } from "../../../lib/integrations/mcp-connect";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { PanelSection, SettingsCard } from "./bot-settings-sections";

type Change =
  | { kind: "connect"; name: string; endpoint: string }
  | { kind: "add"; serverId: string }
  | { kind: "remove"; serverId: string }
  | { kind: "signin"; serverId: string };

/**
 * The MCP servers one bot reaches: the ones assigned to it, ones shared with every bot and
 * ones an organization assigned. Adding here reaches this bot only; the server itself stays
 * with the account, so it never has to be set up again for another bot.
 */
export function BotMcpServers({ botId }: { botId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const serversOptions = queries.mcp.servers.forBot.queryOptions({ input: { botId } });
  const serversQuery = useQuery(serversOptions);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const entries = serversQuery.data?.servers ?? [];
  const inUse = entries.filter((entry) => entry.access !== "available");
  const available = entries.filter((entry) => entry.access === "available");
  const change = useSave<Change>({
    save: async (ask, rpc) => {
      if (ask.kind === "connect") {
        let host: string;
        try {
          host = new URL(ask.endpoint).hostname;
        } catch {
          throw new Error(t`Enter an HTTPS server URL like https://example.com/mcp`);
        }
        const result = await connectMcpEndpoint({
          name: ask.name || host,
          endpoint: ask.endpoint,
          botId,
          botOnly: true,
        });
        if (result === "already_connected")
          throw new Error(
            t`This server is already connected. Disconnect it in Integrations first.`,
          );
        return;
      }
      if (ask.kind === "add") {
        await rpc.mcp.assignments.approve({ botId, serverId: ask.serverId });
        return;
      }
      if (ask.kind === "remove") {
        // This bot's own assignment goes; other bots and the server itself stay as they are.
        await rpc.mcp.assignments.remove({ botId, serverId: ask.serverId });
        return;
      }
      const result = await connectMcpOauth(ask.serverId);
      if (result === "already_connected")
        throw new Error(t`This server is already connected. Disconnect it in Integrations first.`);
    },
    stale: [serversOptions.queryKey],
    onSaved: (_saved, ask) => {
      if (ask.kind !== "connect") return;
      setAdding(false);
      setName("");
      setEndpoint("");
    },
  });
  const busyServerId =
    change.pending && change.input && "serverId" in change.input ? change.input.serverId : null;

  function startAdding() {
    setAdding(true);
  }

  function stopAdding() {
    setAdding(false);
    setName("");
    setEndpoint("");
  }

  function connectServer() {
    const url = endpoint.trim();
    if (!url) return;
    change.run({ kind: "connect", name: name.trim(), endpoint: url });
  }

  function accessLabel(entry: BotMcpServerEntry) {
    if (entry.access === "all_bots") return <Trans>All bots</Trans>;
    if (entry.access === "organization") return <Trans>Organization</Trans>;
    return null;
  }

  function renderServer(entry: BotMcpServerEntry) {
    const { server } = entry;
    const busy = busyServerId === server.id;
    return (
      <li
        key={`${entry.access}:${server.id}`}
        data-testid="bot-mcp-server"
        className="flex items-start justify-between gap-3 py-3"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-baseline gap-2">
            <span className="truncate text-body font-medium text-foreground">{server.name}</span>
            {accessLabel(entry) ? (
              <span className="shrink-0 text-label text-muted-foreground">
                {accessLabel(entry)}
              </span>
            ) : null}
          </div>
          <p className="truncate text-label text-muted-foreground">
            {server.endpoint ?? server.command ?? server.slug}
          </p>
          <McpServerHealthLine
            health={server.health}
            condition={server.oauthStatus === "reconnect" ? "auth_required" : undefined}
            checking={busy}
            showDiagnostics={server.transport === "stdio" || !server.health.condition}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {mcpServerNeedsSignIn(server) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={change.pending}
              onClick={() => change.run({ kind: "signin", serverId: server.id })}
            >
              {server.oauthStatus === "reconnect" ? (
                <Trans>Reconnect</Trans>
              ) : (
                <Trans>Sign in</Trans>
              )}
            </Button>
          ) : null}
          {entry.access === "bot" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={change.pending}
              aria-label={t`Stop using ${server.name} in this bot`}
              title={t`Stop using ${server.name} in this bot`}
              onClick={() => change.run({ kind: "remove", serverId: server.id })}
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      </li>
    );
  }

  return (
    <PanelSection
      label={<Trans>MCP servers</Trans>}
      action={
        adding ? null : (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t`Add MCP server`}
            title={t`Add MCP server`}
            onClick={startAdding}
          >
            <Plus className="size-4" />
          </Button>
        )
      }
    >
      <SettingsCard>
        {serversQuery.isPending ? (
          <div className="flex min-h-12 items-center">
            <Spinner className="size-4 text-muted-foreground" aria-label={t`Loading MCP servers`} />
          </div>
        ) : null}
        {inUse.length > 0 ? (
          <ul className="divide-y divide-border">{inUse.map(renderServer)}</ul>
        ) : null}
        {!serversQuery.isPending && inUse.length === 0 && !adding ? (
          <p className="py-3 text-body-sm text-muted-foreground">
            <Trans>None connected</Trans>
          </p>
        ) : null}
        {adding ? (
          <div className="space-y-3 border-t border-border py-3 first:border-t-0">
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                connectServer();
              }}
            >
              <Input
                aria-label={t`Server URL`}
                placeholder="https://example.com/mcp"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
              />
              <Input
                aria-label={t`Server name`}
                placeholder={t`Name (optional)`}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <div className="flex justify-end gap-1">
                <Button type="button" variant="ghost" size="sm" onClick={stopAdding}>
                  <Trans>Cancel</Trans>
                </Button>
                <Button type="submit" size="sm" disabled={!endpoint.trim() || change.pending}>
                  <Trans>Connect</Trans>
                </Button>
              </div>
            </form>
            {available.length > 0 ? (
              <ul className="space-y-2 border-t border-border pt-3">
                {available.map((entry) => (
                  <li key={entry.server.id} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-body text-foreground">
                      {entry.server.name}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={change.pending}
                      onClick={() => change.run({ kind: "add", serverId: entry.server.id })}
                    >
                      <Trans>Add</Trans>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </SettingsCard>
      {serversQuery.error && !serversQuery.isPending ? (
        <p role="alert" className="mt-2 text-body-sm text-destructive">
          {errorText(serversQuery.error, t`Could not load MCP servers`)}
        </p>
      ) : null}
      {change.error ? (
        <p role="alert" className="mt-2 text-body-sm text-destructive">
          {errorText(change.error, t`Could not update MCP servers`)}
        </p>
      ) : null}
    </PanelSection>
  );
}

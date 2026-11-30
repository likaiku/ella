import { Checkbox, FieldError, FieldGroup, SwitchField } from "@ella/ui-web";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useSpaceQueries } from "../../../../lib/query/query";
import type { BuilderPanelProps } from "./builder-panel";

/**
 * The MCP servers this agent reaches, and the subset of each server's tools it may use. The
 * allowlist can only narrow what the bot's assignment already allows; adding a server starts
 * with no tools picked, never with every tool.
 */
export function McpPanel({ config, disabled, update, issue, botId }: BuilderPanelProps) {
  const queries = useSpaceQueries();
  const entries = useQuery(queries.mcp.servers.forBot.queryOptions({ input: { botId } })).data;
  const assignments = useQuery(
    queries.mcp.assignments.list.queryOptions({ input: { botId } }),
  ).data;
  const reachable = (entries?.servers ?? []).filter((entry) => entry.access !== "available");
  const assignedTools = new Map(
    (assignments ?? []).map((assignment) => [assignment.serverId, assignment.allowedTools]),
  );
  const attached = new Map(
    config.capabilities.mcpServers.map((server) => [server.serverId, server]),
  );
  return (
    <FieldGroup>
      {reachable.length === 0 ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>
            No MCP servers reach this agent. Connect one in{" "}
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
      {reachable.map(({ server }) => {
        const entry = attached.get(server.id);
        const tools = assignedTools.get(server.id) ?? [];
        return (
          <div key={server.id} className="space-y-2">
            <SwitchField
              label={server.name}
              description={entry ? undefined : server.description || undefined}
              checked={Boolean(entry)}
              disabled={disabled}
              onCheckedChange={(checked) =>
                update((current) => ({
                  ...current,
                  capabilities: {
                    ...current.capabilities,
                    mcpServers: checked
                      ? [
                          ...current.capabilities.mcpServers,
                          { serverId: server.id, allowedTools: [], required: true },
                        ]
                      : current.capabilities.mcpServers.filter(
                          (reference) => reference.serverId !== server.id,
                        ),
                  },
                }))
              }
            />
            {entry && tools.length > 0 ? (
              <fieldset className="ms-9 space-y-1.5">
                <legend className="sr-only">
                  <Trans>Allowed tools</Trans>
                </legend>
                {tools.map((tool) => (
                  <div key={tool} className="flex items-center gap-2 text-body-sm">
                    <Checkbox
                      aria-label={tool}
                      checked={entry.allowedTools.includes(tool)}
                      disabled={disabled}
                      onCheckedChange={(checked) =>
                        update((current) => ({
                          ...current,
                          capabilities: {
                            ...current.capabilities,
                            mcpServers: current.capabilities.mcpServers.map((reference) =>
                              reference.serverId === server.id
                                ? {
                                    ...reference,
                                    allowedTools: checked
                                      ? [...reference.allowedTools, tool]
                                      : reference.allowedTools.filter((name) => name !== tool),
                                  }
                                : reference,
                            ),
                          },
                        }))
                      }
                    />
                    {tool}
                  </div>
                ))}
                {entry.allowedTools.length === 0 ? (
                  <p className="text-body-sm text-muted-foreground">
                    <Trans>Every tool the server is assigned is allowed.</Trans>
                  </p>
                ) : null}
              </fieldset>
            ) : null}
            {entry && tools.length === 0 ? (
              <p className="ms-9 text-body-sm text-muted-foreground">
                <Trans>All of this server's tools are allowed.</Trans>
              </p>
            ) : null}
          </div>
        );
      })}
      {issue ? <FieldError>{issue}</FieldError> : null}
    </FieldGroup>
  );
}

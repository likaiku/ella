import type {
  ChannelRoutingPolicy,
  MessagingConversationSummary,
  MessagingInstallationSummary,
} from "@ella/contracts";
import { Button } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { SettingsGroup } from "../../components/settings/SettingsRows";
import { providerLabel } from "../../lib/integrations/messaging";
import { rpc } from "../../lib/query/rpc";

const HEALTH_LABEL = {
  healthy: "Healthy",
  unhealthy: "Needs attention",
  unknown: "Not checked",
} as const;

const STATUS_LABEL: Record<string, string> = {
  bot_active: "Agent answering",
  waiting_human: "Waiting for a person",
  human_active: "Answered by a person",
  bot_resuming: "Agent resuming",
  closed: "Closed",
};

function agentName(bots: Array<{ id: string; name: string }>, botId: string): string {
  return bots.find((bot) => bot.id === botId)?.name ?? "Agent";
}

function ruleSummary(
  policy: ChannelRoutingPolicy,
  bots: Array<{ id: string; name: string }>,
): string {
  return policy.rules
    .map((rule) => {
      switch (rule.kind) {
        case "fixed_agent":
        case "default_agent":
          return `Route to ${agentName(bots, rule.botId)}`;
        case "connection":
          return `Connection messages to ${agentName(bots, rule.botId)}`;
        case "keyword":
          return `"${rule.keywords.join('", "')}" to ${agentName(bots, rule.botId)}`;
        case "business_hours":
          return `Business hours to ${agentName(bots, rule.botId)}`;
        case "takeover_state":
          return `${rule.statuses.join(", ").replaceAll("_", " ")} to ${agentName(bots, rule.botId)}`;
        case "fallback":
          return rule.action === "handoff"
            ? "Hand off to a person"
            : `Reply "${rule.message ?? ""}"`;
        default:
          return "";
      }
    })
    .join("; ");
}

/**
 * The operator console beside the existing messaging settings: channel health, routing rules and
 * the hand-over workbench, with the week's message volume and reply time. Names are shown, never
 * ids or platform addresses; a failed read is a quiet absence.
 */
export function MessagingConsoleSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [priority, setPriority] = useState("0");
  const [agentId, setAgentId] = useState("");
  const [keyword, setKeyword] = useState("");

  const botsQuery = useQuery({ queryKey: ["bots", "console"], queryFn: () => rpc.bots.list() });
  const installationsQuery = useQuery({
    queryKey: ["messaging", "installations", "console"],
    queryFn: () => rpc.messaging.installations.list(),
  });
  const routingQuery = useQuery({
    queryKey: ["messaging", "routing", "console"],
    queryFn: () => rpc.messaging.routing.list(),
  });
  const conversationsQuery = useQuery({
    queryKey: ["messaging", "conversations", "console"],
    queryFn: () => rpc.messaging.conversations.list(),
  });
  const statsQuery = useQuery({
    queryKey: ["messaging", "stats", "console"],
    queryFn: () => rpc.messaging.stats(),
  });

  const bots = botsQuery.data ?? [];
  const installations = installationsQuery.data?.installations ?? [];
  const policies = routingQuery.data ?? [];
  const conversations = conversationsQuery.data?.conversations ?? [];
  const stats = statsQuery.data ?? null;
  const selectedAgent = agentId || bots[0]?.id || "";
  const showTraining = installations.length > 0 || policies.length > 0 || conversations.length > 0;

  async function act(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["messaging", "installations"] }),
        queryClient.invalidateQueries({ queryKey: ["messaging", "routing"] }),
        queryClient.invalidateQueries({ queryKey: ["messaging", "conversations"] }),
        queryClient.invalidateQueries({ queryKey: ["messaging", "stats"] }),
      ]);
    } catch {
      setError(t`Couldn't update channel settings`);
    }
  }

  const conversationRow = useMemo(
    () =>
      conversations.map((conversation: MessagingConversationSummary) => ({
        conversation,
        status: STATUS_LABEL[conversation.takeoverStatus] ?? STATUS_LABEL.bot_active,
        lastMessageAt: conversation.lastMessageAt
          ? new Date(conversation.lastMessageAt).toLocaleString()
          : null,
      })),
    [conversations],
  );

  if (!showTraining && !stats) return null;

  return (
    <div className="space-y-6">
      {error ? <p className="text-body-sm text-danger">{error}</p> : null}

      {installations.length > 0 ? (
        <SettingsGroup title={<Trans>Channels</Trans>}>
          <ul className="space-y-2">
            {installations.map((installation: MessagingInstallationSummary) => (
              <li
                key={installation.id}
                className="flex items-center justify-between gap-3 text-body text-foreground/75"
              >
                <span className="min-w-0 truncate">
                  {providerLabel(installation.provider)} · {installation.workspaceName}
                  <span className="ml-2 text-label text-muted-foreground/70">
                    {installation.botName ?? agentName(bots, installation.botId)} ·{" "}
                    {HEALTH_LABEL[installation.healthStatus]} · {installation.status}
                  </span>
                </span>
                <span className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void act(() =>
                        rpc.messaging.installations.checkHealth({ id: installation.id }),
                      )
                    }
                  >
                    <Trans>Check health</Trans>
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void act(() =>
                        rpc.messaging.installations.setStatus({
                          id: installation.id,
                          status: installation.status === "active" ? "disabled" : "active",
                        }),
                      )
                    }
                  >
                    {installation.status === "active" ? (
                      <Trans>Disable</Trans>
                    ) : (
                      <Trans>Enable</Trans>
                    )}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </SettingsGroup>
      ) : null}

      <SettingsGroup title={<Trans>Routing</Trans>}>
        {policies.length === 0 ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>No routing rules yet. Messages go to the conversation's own agent.</Trans>
          </p>
        ) : (
          <ul className="space-y-2">
            {policies.map((policy) => (
              <li
                key={policy.id}
                className="flex items-center justify-between gap-3 text-body text-foreground/75"
              >
                <span className="min-w-0 truncate">
                  <span className="text-label text-muted-foreground/70">
                    <Trans>Priority {policy.priority}</Trans>
                  </span>
                  <span className="ml-2">{ruleSummary(policy, bots)}</span>
                  <span className="ml-2 text-label text-muted-foreground/70">
                    {policy.enabled ? t`On` : t`Off`}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    void act(() =>
                      rpc.messaging.routing.save({
                        policyId: policy.id,
                        connectionId: policy.connectionId,
                        priority: policy.priority,
                        enabled: !policy.enabled,
                        rules: policy.rules,
                      }),
                    )
                  }
                >
                  {policy.enabled ? <Trans>Turn off</Trans> : <Trans>Turn on</Trans>}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {bots.length > 0 ? (
          <div className="flex flex-wrap items-end gap-2 pt-2">
            <label className="text-body-sm text-muted-foreground">
              <Trans>Priority</Trans>
              <input
                className="ml-2 w-16 rounded border border-border bg-transparent px-2 py-1"
                inputMode="numeric"
                value={priority}
                onChange={(event) => setPriority(event.target.value.replace(/\D/g, ""))}
              />
            </label>
            <label className="text-body-sm text-muted-foreground">
              <Trans>Agent</Trans>
              <select
                className="ml-2 rounded border border-border bg-transparent px-2 py-1"
                value={selectedAgent}
                onChange={(event) => setAgentId(event.target.value)}
              >
                {bots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-body-sm text-muted-foreground">
              <Trans>Keywords</Trans>
              <input
                className="ml-2 w-48 rounded border border-border bg-transparent px-2 py-1"
                placeholder={t`Optional, comma separated`}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </label>
            <Button
              size="sm"
              disabled={!selectedAgent}
              onClick={() =>
                void act(async () => {
                  const keywords = keyword
                    .split(",")
                    .map((word) => word.trim())
                    .filter(Boolean);
                  await rpc.messaging.routing.save({
                    priority: Number(priority || "0"),
                    enabled: true,
                    rules: [
                      keywords.length > 0
                        ? { kind: "keyword", keywords, botId: selectedAgent, enabled: true }
                        : { kind: "default_agent", botId: selectedAgent, enabled: true },
                    ],
                  });
                  setKeyword("");
                })
              }
            >
              <Trans>Add rule</Trans>
            </Button>
          </div>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title={<Trans>Conversations</Trans>}>
        {stats ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>
              Last {stats.windowDays} days: {stats.inbound} received, {stats.outbound} replies
            </Trans>
            {stats.averageResponseSeconds === null
              ? null
              : t` · average reply ${stats.averageResponseSeconds}s`}
          </p>
        ) : null}
        {conversationRow.length === 0 ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>No conversations yet.</Trans>
          </p>
        ) : (
          <ul className="space-y-2">
            {conversationRow.map(({ conversation, status, lastMessageAt }) => (
              <li
                key={conversation.id}
                className="flex items-center justify-between gap-3 text-body text-foreground/75"
              >
                <span className="min-w-0 truncate">
                  {conversation.name ?? t`Conversation`}
                  <span className="ml-2 text-label text-muted-foreground/70">
                    {providerLabel(conversation.provider)} · {conversation.botName} · {status}
                    {lastMessageAt ? ` · ${lastMessageAt}` : ""}
                  </span>
                </span>
                {conversation.takeoverStatus === "human_active" ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void act(() =>
                        rpc.messaging.conversations.release({ conversationId: conversation.id }),
                      )
                    }
                  >
                    <Trans>Release</Trans>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={conversation.takeoverStatus === "closed"}
                    onClick={() =>
                      void act(() =>
                        rpc.messaging.conversations.takeover({ conversationId: conversation.id }),
                      )
                    }
                  >
                    <Trans>Take over</Trans>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SettingsGroup>
    </div>
  );
}

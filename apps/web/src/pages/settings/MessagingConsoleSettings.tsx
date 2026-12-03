import type {
  ChannelRoutingPolicy,
  ConversationReplyInput,
  ConversationTransferInput,
  MessagingConversationSummary,
  MessagingInstallationSummary,
} from "@ella/contracts";
import {
  ConversationTakeoverReasonSchema,
  WIDGET_CONNECTION_PROVIDER,
  WIDGET_MESSAGE_MAX_CHARS,
} from "@ella/contracts";
import { conversationTakeoverReasonLabel } from "@ella/i18n/conversation-handoff";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
  Textarea,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import type { QueryKey } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { SettingsGroup } from "../../components/settings/SettingsRows";
import { providerLabel } from "../../lib/integrations/messaging";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import type { RpcClient } from "../../lib/query/rpc";
import { MessagingRoutingFailures } from "./MessagingRoutingFailures";
import { MessagingWebhookReplays, useMessagingWebhookReplays } from "./MessagingWebhookReplays";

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

type ReplyTarget = Pick<
  MessagingConversationSummary,
  "id" | "provider" | "lastMessagePreview" | "replyToMessageId"
>;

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
  const id = useId();
  const queries = useSpaceQueries();
  const [priority, setPriority] = useState("0");
  const [agentId, setAgentId] = useState("");
  const [keyword, setKeyword] = useState("");
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  const [selectedConversationId, setSelectedConversationId] = useState<string>();
  const [replaysOpen, setReplaysOpen] = useState(false);
  const conversationsRegion = useRef<HTMLElement>(null);

  const replays = useMessagingWebhookReplays();
  const hasReplays = !replays.isError && Boolean(replays.data?.pages[0]?.events.length);

  const installationsRead = queries.messaging.installations.list.queryOptions();
  const routingRead = queries.messaging.routing.list.queryOptions();
  const allConversationsRead = queries.messaging.conversations.list.queryOptions();
  const conversationsRead = selectedConversationId
    ? queries.messaging.conversations.list.queryOptions({
        input: { conversationId: selectedConversationId },
      })
    : allConversationsRead;
  const statsRead = queries.messaging.stats.queryOptions();
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const installationsQuery = useQuery(installationsRead);
  const routingQuery = useQuery(routingRead);
  const conversationsQuery = useQuery(conversationsRead);
  const statsQuery = useQuery(statsRead);
  const action = useSave<(client: RpcClient) => Promise<unknown>>({
    save: (write, client) => write(client),
    stale: [
      installationsRead.queryKey,
      routingRead.queryKey,
      conversationsRead.queryKey,
      ...(selectedConversationId ? [allConversationsRead.queryKey] : []),
      statsRead.queryKey,
    ],
    onSaved: (result) => {
      if (result === "rule-added") setKeyword("");
    },
  });

  const bots = botsQuery.data ?? [];
  const installations = installationsQuery.data?.installations ?? [];
  const policies = routingQuery.data ?? [];
  const conversations = conversationsQuery.data?.conversations ?? [];
  const stats = statsQuery.data ?? null;
  const selectedAgent = agentId || bots[0]?.id || "";
  const showTraining = installations.length > 0 || policies.length > 0 || conversations.length > 0;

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

  if (replaysOpen) {
    return <MessagingWebhookReplays replays={replays} onBack={() => setReplaysOpen(false)} />;
  }
  if (!showTraining && !stats && !hasReplays) return null;

  return (
    <div className="space-y-6">
      {action.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          <Trans>Couldn't update channel settings</Trans>
        </p>
      ) : null}

      {installations.length > 0 ? (
        <SettingsGroup title={<Trans>Channels</Trans>}>
          <ul className="divide-y divide-border">
            {installations.map((installation: MessagingInstallationSummary) => (
              <li
                key={installation.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-body text-foreground"
              >
                <span className="min-w-0 truncate">
                  <span>{installation.workspaceName}</span>
                  <span className="flex flex-wrap gap-x-2 text-label text-muted-foreground">
                    <span>{providerLabel(installation.provider)}</span>
                    <span>{installation.botName ?? agentName(bots, installation.botId)}</span>
                    <span>{HEALTH_LABEL[installation.healthStatus]}</span>
                    <span>{installation.status}</span>
                  </span>
                </span>
                <span className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={action.pending}
                    onClick={() =>
                      action.run((rpc) =>
                        rpc.messaging.installations.checkHealth({ id: installation.id }),
                      )
                    }
                  >
                    <Trans>Check health</Trans>
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={action.pending}
                    onClick={() =>
                      action.run((rpc) =>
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
          <p className="px-4 py-3 text-body-sm text-muted-foreground">
            <Trans>No routing rules yet. Messages go to the conversation's own agent.</Trans>
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {policies.map((policy) => (
              <li
                key={policy.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-body text-foreground"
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
                  disabled={action.pending}
                  onClick={() =>
                    action.run((rpc) =>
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
          <FieldGroup className="grid grid-cols-1 items-end gap-3 px-4 py-3 sm:grid-cols-[5rem_minmax(0,1fr)_minmax(0,1.5fr)_auto]">
            <Field>
              <FieldLabel htmlFor={`${id}-priority`}>
                <Trans>Priority</Trans>
              </FieldLabel>
              <Input
                id={`${id}-priority`}
                size="sm"
                inputMode="numeric"
                value={priority}
                onChange={(event) => setPriority(event.target.value.replace(/\D/g, ""))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-agent`}>
                <Trans>Agent</Trans>
              </FieldLabel>
              <OptionSelect
                id={`${id}-agent`}
                size="sm"
                value={selectedAgent}
                onValueChange={setAgentId}
                options={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-keywords`}>
                <Trans>Keywords</Trans>
              </FieldLabel>
              <Input
                id={`${id}-keywords`}
                size="sm"
                placeholder={t`Optional, comma separated`}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </Field>
            <Button
              size="sm"
              disabled={!selectedAgent || action.pending}
              onClick={() =>
                action.run(async (rpc) => {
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
                  return "rule-added";
                })
              }
            >
              <Trans>Add rule</Trans>
            </Button>
          </FieldGroup>
        ) : null}
      </SettingsGroup>

      <MessagingRoutingFailures
        onOpenConversation={(conversationId) => {
          setReplyTo(null);
          setSelectedConversationId(conversationId);
          conversationsRegion.current?.focus();
        }}
      />
      <section ref={conversationsRegion} tabIndex={-1} aria-label={t`Conversations`}>
        <SettingsGroup
          data-testid="messaging-conversations"
          title={
            selectedConversationId ? <Trans>Conversation</Trans> : <Trans>Conversations</Trans>
          }
          action={
            selectedConversationId ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setSelectedConversationId(undefined)}
              >
                <Trans>All conversations</Trans>
              </Button>
            ) : null
          }
        >
          {stats && !selectedConversationId ? (
            <p className="px-4 py-3 text-body-sm text-muted-foreground">
              <Trans>
                Last {stats.windowDays} days: {stats.inbound} received, {stats.outbound} replies
              </Trans>
              {stats.averageResponseSeconds === null ? null : (
                <span className="block">{t`average reply ${stats.averageResponseSeconds}s`}</span>
              )}
            </p>
          ) : null}
          {selectedConversationId && conversationsQuery.isPending ? (
            <p className="px-4 py-3 text-body-sm text-muted-foreground">
              <Trans>Loading…</Trans>
            </p>
          ) : selectedConversationId &&
            (conversationsQuery.isError || conversationRow.length === 0) ? (
            <p role="alert" className="px-4 py-3 text-body-sm text-destructive">
              <Trans>Conversation unavailable</Trans>
            </p>
          ) : conversationRow.length === 0 ? (
            <p className="px-4 py-3 text-body-sm text-muted-foreground">
              <Trans>No conversations yet.</Trans>
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {conversationRow.map(({ conversation, status, lastMessageAt }) => (
                <li
                  key={conversation.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-body text-foreground"
                >
                  <span className="min-w-0 truncate">
                    {conversation.name ?? t`Conversation`}
                    <span className="flex flex-wrap gap-x-2 text-label text-muted-foreground">
                      <span>{providerLabel(conversation.provider)}</span>
                      <span>{conversation.botName}</span>
                      <span>{status}</span>
                      {lastMessageAt ? <span>{lastMessageAt}</span> : null}
                    </span>
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {conversation.canTransfer ? (
                      <ConversationTransferMenu
                        conversationId={conversation.id}
                        listKey={conversationsRead.queryKey}
                      />
                    ) : null}
                    {conversation.canReply ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setReplyTo(replyTo?.id === conversation.id ? null : conversation)
                        }
                      >
                        {replyTo?.id === conversation.id ? (
                          <Trans>Cancel</Trans>
                        ) : (
                          <Trans>Reply</Trans>
                        )}
                      </Button>
                    ) : null}
                    {conversation.takeoverStatus === "human_active" ? (
                      conversation.canRelease !== false ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={action.pending}
                          onClick={() =>
                            action.run((rpc) =>
                              rpc.messaging.conversations.release({
                                conversationId: conversation.id,
                              }),
                            )
                          }
                        >
                          <Trans>Release</Trans>
                        </Button>
                      ) : null
                    ) : (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          disabled={conversation.takeoverStatus === "closed" || action.pending}
                          render={<Button size="sm" variant="secondary" />}
                        >
                          <Trans>Take over</Trans>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-auto">
                          <DropdownMenuGroup>
                            <DropdownMenuLabel>
                              <Trans>Takeover reason</Trans>
                            </DropdownMenuLabel>
                            {ConversationTakeoverReasonSchema.options.map((reasonCode) => (
                              <DropdownMenuItem
                                key={reasonCode}
                                disabled={action.pending}
                                onClick={() =>
                                  action.run((rpc) =>
                                    rpc.messaging.conversations.takeover({
                                      conversationId: conversation.id,
                                      reasonCode,
                                    }),
                                  )
                                }
                              >
                                {conversationTakeoverReasonLabel(reasonCode)}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                  {conversation.canReply && replyTo?.id === conversation.id ? (
                    <ConversationReplyForm
                      conversation={replyTo}
                      listKey={conversationsRead.queryKey}
                      onSent={() => setReplyTo(null)}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </SettingsGroup>
      </section>
      {hasReplays ? (
        <SettingsGroup>
          <Button
            variant="ghost"
            size="lg"
            className="w-full justify-between gap-4 rounded-xl px-4 text-start"
            onClick={() => setReplaysOpen(true)}
          >
            <Trans>Webhook replays</Trans>
            <ChevronRight
              aria-hidden="true"
              className="size-4 text-muted-foreground rtl:rotate-180"
            />
          </Button>
        </SettingsGroup>
      ) : null}
    </div>
  );
}

function ConversationTransferMenu({
  conversationId,
  listKey,
}: {
  conversationId: string;
  listKey: QueryKey;
}) {
  const [open, setOpen] = useState(false);
  const queries = useSpaceQueries();
  const read = queries.messaging.conversations.transferOptions.queryOptions({
    input: { conversationId },
    enabled: open,
  });
  const options = useQuery(read);
  const transfer = useSave({
    save: (input: Omit<ConversationTransferInput, "conversationId">, rpc) =>
      rpc.messaging.conversations.transfer({ conversationId, ...input }),
    stale: [listKey, read.queryKey],
    onFailed: () => void options.refetch(),
  });
  const available = options.isError ? undefined : options.data;
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          disabled={transfer.pending}
          render={<Button size="sm" variant="secondary" />}
        >
          <Trans>Transfer</Trans>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto max-w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel>
              <Trans>Transfer to</Trans>
            </DropdownMenuLabel>
            {available?.recipients.map(({ userId, name }) => (
              <DropdownMenuItem
                key={userId}
                onClick={() =>
                  transfer.run({
                    expectedTakeoverUserId: available.expectedTakeoverUserId,
                    recipientUserId: userId,
                  })
                }
              >
                {name}
              </DropdownMenuItem>
            ))}
            {options.isError ? (
              <DropdownMenuItem disabled>
                <Trans>Couldn't load people</Trans>
              </DropdownMenuItem>
            ) : options.isPending ? (
              <DropdownMenuItem disabled>
                <Trans>Loading…</Trans>
              </DropdownMenuItem>
            ) : available?.recipients.length === 0 ? (
              <DropdownMenuItem disabled>
                <Trans>No eligible people</Trans>
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {transfer.error ? (
        <p role="alert" className="self-center text-label text-destructive">
          <Trans>Couldn't transfer</Trans>
        </p>
      ) : null}
    </>
  );
}

function ConversationReplyForm({
  conversation,
  listKey,
  onSent,
}: {
  conversation: ReplyTarget;
  listKey: QueryKey;
  onSent: () => void;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState(() => ({ content: "", clientNonce: crypto.randomUUID() }));
  const send = useSave<ConversationReplyInput>({
    save: (input, rpc) => rpc.messaging.conversations.reply(input),
    stale: [listKey],
    onSaved: onSent,
  });
  const content = draft.content.trim();

  return (
    <form
      className="w-full space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (content) {
          send.run({
            conversationId: conversation.id,
            content,
            clientNonce: draft.clientNonce,
            ...(conversation.replyToMessageId
              ? { replyToMessageId: conversation.replyToMessageId }
              : {}),
          });
        }
      }}
    >
      {conversation.lastMessagePreview ? (
        <blockquote className="border-l border-border pl-3 text-body-sm text-muted-foreground">
          {conversation.lastMessagePreview}
        </blockquote>
      ) : null}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={inputId}>
            {conversation.provider === WIDGET_CONNECTION_PROVIDER ? (
              <Trans>Reply to visitor</Trans>
            ) : (
              <Trans>Reply to message</Trans>
            )}
          </FieldLabel>
          <Textarea
            id={inputId}
            rows={3}
            maxLength={WIDGET_MESSAGE_MAX_CHARS}
            value={draft.content}
            disabled={send.pending}
            onChange={(event) =>
              setDraft({ content: event.target.value, clientNonce: crypto.randomUUID() })
            }
          />
        </Field>
      </FieldGroup>
      {send.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          <Trans>Couldn't send reply</Trans>
        </p>
      ) : null}
      <Button size="sm" type="submit" disabled={!content || send.pending}>
        <Trans>Send reply</Trans>
      </Button>
    </form>
  );
}

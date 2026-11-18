import type { BotAvatarSet, ThreadMessage } from "@ella/contracts";
import { BotAvatar, Button } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { Check, Clock3, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { AskBlock } from "../../components/AskCard";
import { AskCard } from "../../components/AskCard";

export function ChannelApprovalPanel({
  message,
  block,
  bot,
  canAnswer,
  waiting,
  response,
  onAnswer,
  onClose,
  onJump,
}: {
  message: ThreadMessage;
  block: AskBlock;
  bot?: { name?: string; color: string; avatarSet?: BotAvatarSet };
  canAnswer: boolean;
  waiting: boolean;
  response?: ThreadMessage;
  onAnswer: (answer: string) => Promise<void>;
  onClose: () => void;
  onJump: (messageId: string) => void;
}) {
  const { t, i18n } = useLingui();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const answered = block.status === "answered";
  const historyAnswer = answered
    ? block.answer === "deny"
      ? t`Denied`
      : t`Allowed once`
    : waiting
      ? t`Pending`
      : t`No longer active`;
  return (
    <section
      aria-labelledby="channel-approval-heading"
      className="flex min-h-0 flex-1 flex-col bg-card"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3">
        <h2
          id="channel-approval-heading"
          ref={heading}
          tabIndex={-1}
          className="text-body font-semibold outline-none"
        >
          <Trans>Details</Trans>
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          {waiting && !answered ? (
            <span className="rounded-md bg-accent px-2 py-0.5 text-label font-medium text-accent-foreground">{t`Pending`}</span>
          ) : null}
          <Button variant="ghost" size="icon-sm" aria-label={t`Close`} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
      </header>
      <div className="rk-scroll min-h-0 flex-1 overflow-y-auto p-5">
        <AskCard
          key={message.id}
          block={block}
          canAnswer={canAnswer}
          canDismiss={false}
          onAnswer={onAnswer}
          onDismiss={async () => undefined}
          review={{
            author: bot ? (
              <div className="mt-2.5 flex items-center gap-2 text-body-sm text-muted-foreground">
                <BotAvatar
                  size={24}
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  identity={message.botId}
                />
                <span>{bot.name ?? t`Agent`}</span>
              </div>
            ) : null,
            history: (
              <div className="mb-6 mt-5 space-y-2">
                <h3 className="text-body-sm font-semibold">
                  <Trans>Run history</Trans>
                </h3>
                <button
                  type="button"
                  onClick={() => onJump(message.id)}
                  className="flex w-full items-center gap-2 rounded-md py-1 text-start text-body-sm text-muted-foreground hover:text-foreground"
                >
                  {answered && block.answer !== "deny" ? (
                    <Check size={15} aria-hidden="true" />
                  ) : (
                    <Clock3 size={15} aria-hidden="true" />
                  )}
                  <span className="flex-1">{historyAnswer}</span>
                  <time dateTime={message.createdAt} className="shrink-0 font-mono">
                    {new Date(message.createdAt).toLocaleTimeString(i18n.locale, {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </button>
                {response ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => onJump(response.id)}
                  >
                    <Trans>Back to chat</Trans>
                  </Button>
                ) : null}
              </div>
            ),
          }}
        />
      </div>
    </section>
  );
}

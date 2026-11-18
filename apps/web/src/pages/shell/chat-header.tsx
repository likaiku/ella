import type { Bot, Group, ThreadSnapshot } from "@ella/contracts";
import { BotAvatar, Button, GroupAvatar } from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { Gift, Menu, PanelRight, Phone, Settings2 } from "lucide-react";
import { useState } from "react";
import { IconTooltip } from "../../components/IconTooltip";
import { InviteDialog } from "../../components/InviteDialog";
import { useBilling } from "../../components/SubscriptionGate";
import { desktopBridge, windowChromeKind } from "../../lib/desktop";
import { WindowChrome } from "../WindowChrome";

/** The floating header over the transcript: navigation, the chat's name, call and invite. */
export function ChatHeader({
  inGroup,
  active,
  activeGroup,
  activeSnapshot,
  phoneCallsEnabled,
  voiceReady,
  inCall,
  panelOpen,
  approvalOpen,
  workspaceName,
  onToggleApproval,
  onOpenNavigation,
  onTogglePanel,
  onCall,
}: {
  inGroup: boolean;
  active: Bot | undefined;
  activeGroup: Group | undefined;
  activeSnapshot: ThreadSnapshot | null;
  phoneCallsEnabled: boolean;
  /** False while the voice status loads or no voice is connected; the button then opens voice settings. */
  voiceReady: boolean;
  inCall: boolean;
  panelOpen: boolean;
  approvalOpen?: boolean;
  workspaceName?: string;
  onToggleApproval?: () => void;
  onOpenNavigation: () => void;
  onTogglePanel: () => void;
  onCall: (bot: Bot) => void;
}) {
  const { t } = useLingui();
  const referral = useBilling().status?.referral;
  const [inviteOpen, setInviteOpen] = useState(false);
  const macChrome = windowChromeKind(desktopBridge()) === "darwin";
  if (inGroup) {
    const name = activeGroup?.name ?? activeSnapshot?.groupName ?? t`Group`;
    const members = activeSnapshot?.members ?? activeGroup?.members ?? [];
    return (
      <header className="app-drag z-10 flex min-h-[72px] shrink-0 items-center gap-3 border-b border-border bg-card px-3 py-2 md:px-5 dark:bg-background">
        {macChrome ? <WindowChrome className="md:hidden" /> : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Open navigation`}
          onClick={onOpenNavigation}
          className="app-no-drag md:hidden"
        >
          <Menu size={18} aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1">
          {workspaceName ? (
            <p className="truncate text-label text-muted-foreground">{workspaceName}</p>
          ) : null}
          <h1 className="truncate text-heading2 font-semibold leading-tight" dir="auto">
            {name}
          </h1>
        </div>
        {members.length ? (
          <span className="hidden items-center gap-2 text-label text-muted-foreground sm:flex">
            <GroupAvatar members={members} size={22} />
            <span>
              {members.length} {t`Agent`}
            </span>
          </span>
        ) : null}
        {onToggleApproval ? (
          <IconTooltip label={t`Approvals`}>
            <Button
              size="icon-sm"
              variant={approvalOpen ? "secondary" : "outline"}
              aria-label={t`Approvals`}
              aria-expanded={approvalOpen}
              onClick={onToggleApproval}
              className="app-no-drag"
            >
              <PanelRight size={16} aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
        <IconTooltip label={t`Settings`}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Settings`}
            data-testid="bot-settings-trigger"
            aria-expanded={panelOpen}
            onClick={onTogglePanel}
            className="app-no-drag"
          >
            <Settings2 size={16} aria-hidden="true" />
          </Button>
        </IconTooltip>
      </header>
    );
  }
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 grid grid-cols-[1fr_minmax(0,auto)_1fr] items-center gap-2 px-3 py-[13px] md:px-[22px] [&_button]:pointer-events-auto">
      <div className="flex items-center">
        {macChrome ? <WindowChrome className="md:hidden" /> : null}
        <Button
          variant="floating"
          size="icon-lg"
          aria-label={t`Open navigation`}
          onClick={onOpenNavigation}
          className="app-no-drag md:hidden"
        >
          <Menu strokeWidth={1.7} className="size-[19px]" />
        </Button>
      </div>
      <Button
        variant="floating"
        data-testid="bot-settings-trigger"
        aria-expanded={panelOpen}
        onClick={onTogglePanel}
        className="app-no-drag h-auto min-w-0 gap-2 py-1 ps-1 pe-3.5"
      >
        {active ? (
          <BotAvatar
            avatarSet={active.avatarSet}
            color={active.color}
            identity={active.id}
            size={26}
            status={active.status}
          />
        ) : null}
        <span className="min-w-0">
          <span className="block truncate text-body-lg font-medium text-foreground" dir="auto">
            {active?.name ?? t`Select a bot`}
          </span>
        </span>
      </Button>
      <div className="flex items-center justify-self-end gap-2">
        {phoneCallsEnabled && !inGroup && active ? (
          <IconTooltip label={inCall ? t`Open call` : t`Call`}>
            <Button
              variant="floating"
              size="icon-lg"
              data-testid="call-button"
              aria-label={inCall ? t`Open call` : t`Call`}
              onClick={() => onCall(active)}
              data-active={inCall ? "" : undefined}
              data-voice-ready={voiceReady ? "" : undefined}
              className="app-no-drag"
            >
              <Phone strokeWidth={1.6} className="size-[17px]" />
            </Button>
          </IconTooltip>
        ) : null}
        {referral && !inGroup && active ? (
          <IconTooltip label={t`Invite a friend`}>
            <Button
              variant="floating"
              size="icon-lg"
              aria-label={t`Invite a friend`}
              onClick={() => setInviteOpen(true)}
              className="app-no-drag"
            >
              <Gift strokeWidth={1.6} className="size-[17px]" />
            </Button>
          </IconTooltip>
        ) : null}
      </div>
      {referral ? (
        <InviteDialog referral={referral} open={inviteOpen} onOpenChange={setInviteOpen} />
      ) : null}
    </div>
  );
}

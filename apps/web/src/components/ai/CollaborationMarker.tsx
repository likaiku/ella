import type { BotAvatarSet } from "@ella/contracts";
import { splitPeerLabel } from "@ella/core";
import type { GroupAvatarMember } from "@ella/ui-web";
import { BotAvatar, Button, GroupAvatar, TextShimmer } from "@ella/ui-web";

export function CollaborationMarker({
  color,
  avatarSet,
  identity,
  label,
  peerName,
  onClick,
}: {
  color: string;
  avatarSet?: BotAvatarSet;
  identity: string;
  label: string;
  peerName: string;
  onClick: () => void;
}) {
  const parts = splitPeerLabel(label, peerName);
  return (
    <div className="flex min-w-0 max-w-full justify-center">
      <Button
        variant="text"
        size="xs"
        className="max-w-full gap-1 rounded-full px-2.5 text-body-sm"
        data-testid="peer-receipt-chip"
        aria-label={label}
        onClick={onClick}
      >
        {parts.before ? <span className="whitespace-pre-wrap">{parts.before}</span> : null}
        <BotAvatar avatarSet={avatarSet} color={color} identity={identity} size={16} />
        {parts.name ? (
          <span dir="auto" className="truncate font-medium">
            {parts.name}
          </span>
        ) : null}
        {parts.after ? <span className="whitespace-pre-wrap">{parts.after}</span> : null}
      </Button>
    </div>
  );
}

/** The working bot with what it is doing right now, such as its current tool call. */
export function ActiveBotGlyph({ bots, label }: { bots: GroupAvatarMember[]; label: string }) {
  return (
    <div role="status" className="flex min-h-10 min-w-0 items-center gap-2.5 px-1">
      <GroupAvatar members={bots} size={28} />
      <span dir="auto" className="min-w-0">
        <TextShimmer className="block truncate text-body-lg text-muted-foreground">
          {label}
        </TextShimmer>
      </span>
    </div>
  );
}

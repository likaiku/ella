import { MESSAGING_REPLAY_AUDIT_ACTION } from "@ella/contracts";
import type { ThreadEvents } from "@ella/db";
import { recordAuditEvent } from "@ella/db";

export async function recordMessagingInboundReplay(
  spaceId: string,
  provider: string,
  publishSpaceChange: ThreadEvents["publishSpaceChange"],
): Promise<void> {
  const result = await recordAuditEvent({
    action: MESSAGING_REPLAY_AUDIT_ACTION,
    actor: { type: "system" },
    spaceId,
    outcome: "denied",
    metadata: { provider },
  });
  if (result === "recorded") await publishSpaceChange?.(spaceId, "messagingConversations");
}

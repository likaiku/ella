import type { AuditEventInput } from "@ella/db";

export function messagingInboundReplayAudit(spaceId: string, provider: string): AuditEventInput {
  return {
    action: "messaging.inbound.replay_blocked",
    actor: { type: "system" },
    spaceId,
    outcome: "denied",
    metadata: { provider },
  };
}

import type { ConversationTakeoverReason } from "@ella/contracts";
import { t } from "@lingui/core/macro";

export function conversationTakeoverReasonLabel(reason: ConversationTakeoverReason): string {
  switch (reason) {
    case "person_requested":
      return t`Person asked for help`;
    case "bot_needs_help":
      return t`Bot needs help`;
    case "operator_decision":
      return t`Operator decision`;
  }
}

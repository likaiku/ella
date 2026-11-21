import type { JobPublisher } from "@ella/adapter-kit";
import type { LabFeature } from "@ella/contracts";
import type { BoardEvents, PrismaClient } from "@ella/db";
import { getLogger } from "@ella/logging";
import { settleDeliveryForTicket } from "./delivery-handoff.js";
import { wakeTicketAssignee } from "./ticket-wake.js";

export type TicketChange = {
  spaceId: string;
  boardId: string;
  ticketId: string;
  assigneeBotId: string | null;
  wakeAssignee: boolean;
};
export type TicketChangeNotifier = (change: TicketChange) => Promise<void>;

export function createTicketChangeNotifier(deps: {
  boardEvents: BoardEvents;
  prisma: PrismaClient;
  jobs: JobPublisher;
  deploymentLabs?: readonly LabFeature[];
}): TicketChangeNotifier {
  return async (change) => {
    await deps.boardEvents
      .notify(change.spaceId, {
        boardId: change.boardId,
        ticketId: change.ticketId,
      })
      .catch(() => undefined);
    if (change.wakeAssignee && change.assigneeBotId) {
      await wakeTicketAssignee(deps, {
        spaceId: change.spaceId,
        ticketId: change.ticketId,
        botId: change.assigneeBotId,
      });
    }
    await settleDeliveryForTicket(deps.prisma, change.ticketId).catch((error: unknown) => {
      getLogger().warn("delivery handoff settle failed", { error });
    });
  };
}

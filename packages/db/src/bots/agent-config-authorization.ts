import { ClientError, evaluateAuthorization } from "@ella/core";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { PrismaClient } from "../database/client.js";

export async function authorizeAgentConfiguration(
  prisma: PrismaClient,
  input: { botId: string; spaceId: string; actorUserId: string },
  action: "bot:manage" | "bot:run" = "bot:manage",
): Promise<void> {
  const bot = await prisma.bot.findFirst({
    where: { id: input.botId, spaceId: input.spaceId },
    select: { id: true, spaceId: true, userId: true, space: { select: { organizationId: true } } },
  });
  if (!bot) throw new ClientError("NOT_FOUND", "Agent not found");
  const subject = await resolveAuthorizationContext(prisma, {
    userId: input.actorUserId,
    workspaceId: input.spaceId,
    organizationId: bot.space.organizationId,
  });
  const decision = subject
    ? evaluateAuthorization(subject, {
        action,
        resource: {
          type: "bot",
          id: bot.id,
          organizationId: subject.organizationId,
          spaceId: input.spaceId,
          ownerUserId: bot.userId,
        },
      })
    : null;
  if (!decision?.allowed)
    throw new ClientError("FORBIDDEN", "You are not authorized to manage this agent");
}

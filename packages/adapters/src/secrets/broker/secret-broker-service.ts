import type { SecretStore } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { runAsSystem } from "@ella/db";
import { recordVaultItemUse } from "../vault/vault-activity.js";
import { SecretBroker } from "./secret-broker.js";

export function createSecretBroker(input: {
  prisma: PrismaClient;
  secretStore: SecretStore;
}): SecretBroker {
  return new SecretBroker({
    ...input,
    recordUse: async (item, site, subject, scope) => {
      await runAsSystem("record a vault item's brokered use", async () => {
        const bot = await input.prisma.bot.findUnique({
          where: { id: scope.botId },
          select: { id: true, name: true },
        });
        if (!bot) return;
        const run = await input.prisma.run.findUnique({
          where: { id: subject },
          select: { threadId: true },
        });
        await recordVaultItemUse({
          bot,
          spaceId: scope.spaceId,
          userId: scope.userId,
          runId: run ? subject : undefined,
          threadId: run?.threadId ?? undefined,
          tool: "secret_broker",
          item,
          site,
        });
      });
    },
  });
}

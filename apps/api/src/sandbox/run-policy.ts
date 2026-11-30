import type { SandboxPolicy } from "@ella/adapter-kit";
import { resolveRunSandboxPolicy, sandboxPolicyCapabilities } from "@ella/adapters";
import type { Prisma, PrismaClient } from "@ella/db";

type RunDatabase = Prisma.TransactionClient | PrismaClient;

function snapshot(providerKind: string | null | undefined): SandboxPolicy {
  const kind = providerKind || "unknown";
  const profile = sandboxPolicyCapabilities(kind).profiles.includes("strict")
    ? "strict"
    : "standard";
  return resolveRunSandboxPolicy({ providerKind: kind, profile });
}

/**
 * Resolves the policy from the computer the bot already has, or from the deployment provider a
 * new one would come from. The caller supplies no permissions.
 */
export async function sandboxPolicySnapshotForBot(
  db: RunDatabase,
  botId: string,
  fallbackProviderKind?: string,
): Promise<SandboxPolicy> {
  const bot = await db.bot.findUnique({
    where: { id: botId },
    select: { computer: { select: { kind: true } } },
  });
  return snapshot(bot?.computer?.kind ?? fallbackProviderKind);
}

/** Used where the bot's own computer is already loaded. */
export function sandboxPolicySnapshotForComputer(
  computerKind: string | null | undefined,
  fallbackProviderKind?: string,
): SandboxPolicy {
  return snapshot(computerKind ?? fallbackProviderKind);
}

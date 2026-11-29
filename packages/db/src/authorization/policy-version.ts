import type { PrismaClient } from "../database/client.js";

export async function bumpAuthorizationPolicyVersion(
  db: Pick<PrismaClient, "authorizationPolicyState">,
  organizationId: string,
): Promise<number> {
  const state = await db.authorizationPolicyState.upsert({
    where: { organizationId },
    create: { organizationId, version: 2 },
    update: { version: { increment: 1 } },
    select: { version: true },
  });
  return state.version;
}

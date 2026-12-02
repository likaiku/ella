import type { BusinessProfileV1 } from "@ella/contracts";
import { businessProfileDigest } from "@ella/core/node/business-profile";
import type { Prisma } from "../generated/prisma/client.js";

/** One draft profile per bot; repeats are a no-op. Does not publish. */
export async function writeBusinessProfileDraftIfAbsent(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    botId: string;
    createdByUserId: string;
    profile: BusinessProfileV1;
  },
): Promise<{ created: boolean; profileId: string | null }> {
  const existing = await tx.businessProfile.findUnique({
    where: { botId: input.botId },
    select: { id: true },
  });
  if (existing) {
    return { created: false, profileId: existing.id };
  }
  const digest = businessProfileDigest(input.profile);
  const row = await tx.businessProfile.create({
    data: {
      spaceId: input.spaceId,
      botId: input.botId,
    },
    select: { id: true },
  });
  const version = await tx.businessProfileVersion.create({
    data: {
      spaceId: input.spaceId,
      profileId: row.id,
      versionNumber: 1,
      schemaVersion: input.profile.schemaVersion,
      profile: input.profile,
      digest,
      status: "DRAFT",
      createdByUserId: input.createdByUserId,
    },
    select: { id: true },
  });
  await tx.businessProfile.update({
    where: { id: row.id },
    data: { currentVersionId: version.id },
  });
  return { created: true, profileId: row.id };
}

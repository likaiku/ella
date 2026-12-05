import type {
  BusinessApprovalModes,
  BusinessProfileV1,
  BusinessProfileVersionStatus,
} from "@ella/contracts";
import {
  BusinessApprovalModesSchema,
  BusinessProfileVersionStatusSchema,
  DEFAULT_BUSINESS_APPROVAL_MODES,
} from "@ella/contracts";
import { parseBusinessProfile } from "@ella/core";
import { businessProfileDigest } from "@ella/core/node/business-profile";
import type { Prisma, PrismaClient } from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";
import { readStoredBusinessProfileVersionProfile } from "./business-profile-version.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type StoredBusinessProfile = {
  versionNumber: number;
  status: BusinessProfileVersionStatus;
  profile: BusinessProfileV1;
};

/** The bot's current profile version, or the newest one when no current version is set. */
export async function readBusinessProfileForBot(
  db: Db,
  scope: { spaceId: string; botId: string },
): Promise<StoredBusinessProfile | null> {
  const profile = await db.businessProfile.findFirst({
    where: { botId: scope.botId, spaceId: scope.spaceId },
    select: { id: true, currentVersionId: true },
  });
  if (!profile) return null;
  const select = { id: true, versionNumber: true, status: true, profile: true } as const;
  const version =
    (profile.currentVersionId
      ? await db.businessProfileVersion.findFirst({
          where: { id: profile.currentVersionId, profileId: profile.id },
          select,
        })
      : null) ??
    (await db.businessProfileVersion.findFirst({
      where: { profileId: profile.id },
      orderBy: { versionNumber: "desc" },
      select,
    }));
  if (!version) return null;
  return {
    versionNumber: version.versionNumber,
    status: BusinessProfileVersionStatusSchema.parse(version.status),
    profile: readStoredBusinessProfileVersionProfile(version.profile, { id: version.id }),
  };
}

/**
 * Adds a draft version and points the bot's profile at it. Never publishes, so a person still
 * chooses the published version when the bot is released.
 */
export async function saveBusinessProfileDraft(
  db: PrismaClient,
  scope: { spaceId: string; botId: string; userId: string; profile: BusinessProfileV1 },
): Promise<StoredBusinessProfile | null> {
  const profile = parseBusinessProfile(scope.profile);
  return db.$transaction(async (tx) => {
    const bot = await tx.bot.findFirst({
      where: { id: scope.botId, spaceId: scope.spaceId },
      select: { id: true },
    });
    if (!bot) return null;
    let row = await tx.businessProfile.findUnique({
      where: { botId: scope.botId },
      select: { id: true, spaceId: true },
    });
    if (row && row.spaceId !== scope.spaceId) return null;
    if (!row) {
      row = await tx.businessProfile.create({
        data: { spaceId: scope.spaceId, botId: scope.botId },
        select: { id: true, spaceId: true },
      });
    }
    await tx.$queryRaw`SELECT id FROM business_profiles WHERE id = ${row.id} FOR UPDATE`;
    const latest = await tx.businessProfileVersion.aggregate({
      where: { profileId: row.id },
      _max: { versionNumber: true },
    });
    const version = await tx.businessProfileVersion.create({
      data: {
        spaceId: scope.spaceId,
        profileId: row.id,
        versionNumber: (latest._max.versionNumber ?? 0) + 1,
        schemaVersion: profile.schemaVersion,
        profile,
        digest: businessProfileDigest(profile),
        status: "DRAFT",
        createdByUserId: scope.userId,
      },
      select: { id: true, versionNumber: true, status: true, profile: true },
    });
    await tx.businessProfile.update({
      where: { id: row.id },
      data: { currentVersionId: version.id },
    });
    return storedProfile(version);
  });
}

function storedProfile(row: {
  id: string;
  versionNumber: number;
  status: string;
  profile: unknown;
}): StoredBusinessProfile {
  return {
    versionNumber: row.versionNumber,
    status: BusinessProfileVersionStatusSchema.parse(row.status),
    profile: readStoredBusinessProfileVersionProfile(row.profile, { id: row.id }),
  };
}

export async function readBusinessApprovalModes(
  db: Db,
  spaceId: string,
): Promise<BusinessApprovalModes> {
  const row = await db.businessApprovalPolicy.findUnique({
    where: { spaceId },
    select: { id: true, approvalModes: true },
  });
  if (!row) return { ...DEFAULT_BUSINESS_APPROVAL_MODES };
  return readJsonColumn(
    BusinessApprovalModesSchema,
    row.approvalModes,
    { table: "business_approval_policies", column: "approvalModes", id: row.id },
    "reject",
  );
}

/** Saves the Space's modes. The tool policy still decides whether any call asks at all. */
export async function saveBusinessApprovalModes(
  db: Db,
  spaceId: string,
  approvalModes: BusinessApprovalModes,
): Promise<BusinessApprovalModes> {
  const modes = BusinessApprovalModesSchema.parse(approvalModes);
  await db.businessApprovalPolicy.upsert({
    where: { spaceId },
    create: { spaceId, approvalModes: modes },
    update: { approvalModes: modes, version: { increment: 1 } },
  });
  return modes;
}

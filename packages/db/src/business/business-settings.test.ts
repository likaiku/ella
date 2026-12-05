import type { BusinessProfileV1 } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import { JsonColumnMismatchError } from "../database/json-column.js";
import {
  readBusinessApprovalModes,
  readBusinessProfileForBot,
  saveBusinessApprovalModes,
  saveBusinessProfileDraft,
} from "./business-settings.js";

const profile: BusinessProfileV1 = {
  schemaVersion: 1,
  businessDomain: "customer_support",
  role: "Support agent",
  objectives: ["Answer product questions"],
  responsibilities: [],
  constraints: ["Never refund"],
  escalationRules: [{ condition: "Asks for a refund", target: "HUMAN" }],
  responsePolicy: { requireSources: true },
};

function fakeDb(options: { bot?: boolean } = {}) {
  const state: {
    profile: { id: string; spaceId: string; currentVersionId?: string | null } | null;
    versions: Array<Record<string, unknown> & { versionNumber: number }>;
  } = { profile: null, versions: [] };
  const tx = {
    bot: {
      findFirst: vi.fn(async () => (options.bot === false ? null : { id: "bot-1" })),
    },
    businessProfile: {
      findUnique: vi.fn(async () => state.profile),
      create: vi.fn(async () => {
        state.profile = { id: "profile-1", spaceId: "space-1", currentVersionId: null };
        return state.profile;
      }),
      update: vi.fn(async ({ data }: { data: { currentVersionId: string } }) => {
        if (state.profile) state.profile.currentVersionId = data.currentVersionId;
        return state.profile;
      }),
    },
    businessProfileVersion: {
      aggregate: vi.fn(async () => ({
        _max: { versionNumber: state.versions.at(-1)?.versionNumber ?? null },
      })),
      create: vi.fn(
        async ({ data }: { data: Record<string, unknown> & { versionNumber: number } }) => {
          const row = { id: `version-${data.versionNumber}`, ...data };
          state.versions.push(row);
          return row;
        },
      ),
    },
    $queryRaw: vi.fn(async () => [{ id: "profile-1" }]),
  };
  const db = {
    $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)),
    businessProfile: {
      findFirst: vi.fn(async () => state.profile),
    },
    businessProfileVersion: {
      findFirst: vi.fn(async () =>
        state.versions.length
          ? {
              id: `version-${state.versions.at(-1)!.versionNumber}`,
              ...state.versions.at(-1),
            }
          : null,
      ),
    },
    businessApprovalPolicy: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async () => ({})),
    },
    tx,
    state,
  };
  return db;
}

describe("saveBusinessProfileDraft", () => {
  it("adds a draft version and points the profile at it", async () => {
    const db = fakeDb();
    const saved = await saveBusinessProfileDraft(db as never, {
      spaceId: "space-1",
      botId: "bot-1",
      userId: "user-1",
      profile,
    });
    expect(saved).toMatchObject({ versionNumber: 1, status: "DRAFT", profile });
    expect(db.state.profile?.currentVersionId).toBe("version-1");
    const created = db.tx.businessProfileVersion.create.mock.calls[0][0].data;
    expect(created.status).toBe("DRAFT");
    expect(created.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(db.tx.bot.findFirst).toHaveBeenCalledWith({
      where: { id: "bot-1", spaceId: "space-1" },
      select: { id: true },
    });
  });

  it("numbers each later draft after the newest version", async () => {
    const db = fakeDb();
    await saveBusinessProfileDraft(db as never, {
      spaceId: "space-1",
      botId: "bot-1",
      userId: "user-1",
      profile,
    });
    const saved = await saveBusinessProfileDraft(db as never, {
      spaceId: "space-1",
      botId: "bot-1",
      userId: "user-1",
      profile: { ...profile, role: "Senior support agent" },
    });
    expect(saved?.versionNumber).toBe(2);
    expect(db.state.profile?.currentVersionId).toBe("version-2");
  });

  it("refuses a profile shaped like credentials", async () => {
    const db = fakeDb();
    await expect(
      saveBusinessProfileDraft(db as never, {
        spaceId: "space-1",
        botId: "bot-1",
        userId: "user-1",
        profile: { ...profile, apiKey: "secret" } as never,
      }),
    ).rejects.toThrow();
    expect(db.tx.businessProfileVersion.create).not.toHaveBeenCalled();
  });

  it("returns null when the bot is not in this space", async () => {
    const db = fakeDb({ bot: false });
    await expect(
      saveBusinessProfileDraft(db as never, {
        spaceId: "space-1",
        botId: "bot-1",
        userId: "user-1",
        profile,
      }),
    ).resolves.toBeNull();
  });
});

describe("readBusinessProfileForBot", () => {
  it("rejects a stored profile that no longer parses", async () => {
    const db = fakeDb();
    db.state.profile = { id: "profile-1", spaceId: "space-1", currentVersionId: "version-1" };
    db.businessProfileVersion.findFirst.mockResolvedValue({
      id: "version-1",
      versionNumber: 1,
      status: "DRAFT",
      profile: { password: "hidden" },
    });
    await expect(
      readBusinessProfileForBot(db as never, { spaceId: "space-1", botId: "bot-1" }),
    ).rejects.toBeInstanceOf(JsonColumnMismatchError);
  });
});

describe("approval modes", () => {
  it("falls back to the defaults when the Space saved none", async () => {
    const db = fakeDb();
    await expect(readBusinessApprovalModes(db as never, "space-1")).resolves.toEqual({
      READ_ONLY: "AUTO",
      LOW_RISK_WRITE: "AUTO",
      HIGH_RISK_WRITE: "SINGLE",
      FINANCIAL: "SINGLE",
      EXTERNAL_COMMUNICATION: "SINGLE",
    });
  });

  it("writes every level and bumps the policy version", async () => {
    const db = fakeDb();
    const modes = {
      READ_ONLY: "AUTO" as const,
      LOW_RISK_WRITE: "AUTO" as const,
      HIGH_RISK_WRITE: "DUAL" as const,
      FINANCIAL: "DUAL" as const,
      EXTERNAL_COMMUNICATION: "SINGLE" as const,
    };
    await expect(saveBusinessApprovalModes(db as never, "space-1", modes)).resolves.toEqual(modes);
    expect(db.businessApprovalPolicy.upsert).toHaveBeenCalledWith({
      where: { spaceId: "space-1" },
      create: { spaceId: "space-1", approvalModes: modes },
      update: { approvalModes: modes, version: { increment: 1 } },
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  copyRunAgentBinding,
  normalizeRunAgentBindingStatus,
  readRunAgentBinding,
} from "./agent-binding.js";

const now = new Date("2027-01-03T00:00:00.000Z");

function clientWith(publishedRevision: unknown) {
  const findFirst = vi.fn(async () => ({ publishedRevision }));
  return { findFirst };
}

describe("readRunAgentBinding", () => {
  it("pins the run to the bot's published revision", async () => {
    const bot = clientWith({
      id: "revision-1",
      revisionNumber: 3,
      schemaVersion: 1,
      configDigest: "a".repeat(64),
    });
    await expect(
      readRunAgentBinding({ bot } as never, { botId: "bot-1", spaceId: "space-1", now }),
    ).resolves.toEqual({
      agentRevisionId: "revision-1",
      agentConfigDigest: "a".repeat(64),
      agentConfigSchemaVersion: 1,
      agentRevisionNumber: 3,
      agentBindingStatus: "PINNED",
      agentBoundAt: now,
    });
    expect(bot.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "bot-1", spaceId: "space-1" } }),
    );
  });

  it("leaves a bot without a published revision unpinned", async () => {
    const bot = clientWith(null);
    await expect(
      readRunAgentBinding({ bot } as never, { botId: "bot-1", spaceId: "space-1", now }),
    ).resolves.toEqual({
      agentRevisionId: null,
      agentConfigDigest: null,
      agentConfigSchemaVersion: null,
      agentRevisionNumber: null,
      agentBindingStatus: "LEGACY_UNPINNED",
      agentBoundAt: null,
    });
  });

  it("refuses to bind a run to a bot outside its space", async () => {
    const bot = { findFirst: vi.fn(async () => null) };
    await expect(
      readRunAgentBinding({ bot } as never, { botId: "bot-other", spaceId: "space-1", now }),
    ).rejects.toThrow("does not exist in its space");
  });
});

describe("copyRunAgentBinding", () => {
  it("copies a pinned binding without reading the bot again", () => {
    expect(
      copyRunAgentBinding({
        agentRevisionId: "revision-1",
        agentConfigDigest: "a".repeat(64),
        agentConfigSchemaVersion: 1,
        agentRevisionNumber: 3,
        agentBindingStatus: "PINNED",
        agentBoundAt: now,
      }),
    ).toEqual({
      agentRevisionId: "revision-1",
      agentConfigDigest: "a".repeat(64),
      agentConfigSchemaVersion: 1,
      agentRevisionNumber: 3,
      agentBindingStatus: "PINNED",
      agentBoundAt: now,
    });
  });

  it("keeps a legacy retry unpinned", () => {
    expect(
      copyRunAgentBinding({
        agentRevisionId: null,
        agentConfigDigest: null,
        agentConfigSchemaVersion: null,
        agentRevisionNumber: null,
        agentBindingStatus: "LEGACY_UNPINNED",
        agentBoundAt: null,
      }),
    ).toMatchObject({ agentRevisionId: null, agentBindingStatus: "LEGACY_UNPINNED" });
  });
});

describe("normalizeRunAgentBindingStatus", () => {
  it("keeps known statuses and treats anything else as legacy", () => {
    expect(normalizeRunAgentBindingStatus("PINNED")).toBe("PINNED");
    expect(normalizeRunAgentBindingStatus("INVALID")).toBe("INVALID");
    expect(normalizeRunAgentBindingStatus("LEGACY_UNPINNED")).toBe("LEGACY_UNPINNED");
    expect(normalizeRunAgentBindingStatus("SOMETHING_NEW")).toBe("LEGACY_UNPINNED");
  });
});

import { describe, expect, it } from "vitest";
import {
  isConversationTakeoverStatus,
  takeoverExpired,
  takeoverPausesAgent,
  takeoverStatusAfterExpiry,
} from "./messaging-takeover.js";

const now = new Date("2026-12-02T10:00:00.000Z");
const later = new Date(now.getTime() + 60_000);
const earlier = new Date(now.getTime() - 60_000);

describe("takeoverPausesAgent", () => {
  it("pauses the bot while a human holds a live takeover", () => {
    expect(
      takeoverPausesAgent({ takeoverStatus: "human_active", takeoverExpiresAt: later }, now),
    ).toBe(true);
    expect(
      takeoverPausesAgent({ takeoverStatus: "human_active", takeoverExpiresAt: null }, now),
    ).toBe(true);
  });

  it("lets the bot answer once the takeover lapsed", () => {
    expect(
      takeoverPausesAgent({ takeoverStatus: "human_active", takeoverExpiresAt: earlier }, now),
    ).toBe(false);
    expect(
      takeoverPausesAgent({ takeoverStatus: "human_active", takeoverExpiresAt: now }, now),
    ).toBe(false);
  });

  it("does not pause in any other state", () => {
    for (const status of ["bot_active", "waiting_human", "bot_resuming", "closed"] as const) {
      expect(takeoverPausesAgent({ takeoverStatus: status, takeoverExpiresAt: later }, now)).toBe(
        false,
      );
    }
    // A state this release does not know must not silence the agent.
    expect(takeoverPausesAgent({ takeoverStatus: "mystery", takeoverExpiresAt: null }, now)).toBe(
      false,
    );
  });
});

describe("takeoverExpired", () => {
  it("reports a lapsed human takeover and where it moves", () => {
    const state = { takeoverStatus: "human_active", takeoverExpiresAt: earlier };
    expect(takeoverExpired(state, now)).toBe(true);
    expect(takeoverStatusAfterExpiry(state, now)).toBe("waiting_human");
  });

  it("leaves live and non-human states alone", () => {
    expect(takeoverExpired({ takeoverStatus: "human_active", takeoverExpiresAt: later }, now)).toBe(
      false,
    );
    expect(
      takeoverStatusAfterExpiry({ takeoverStatus: "human_active", takeoverExpiresAt: null }, now),
    ).toBeNull();
    expect(
      takeoverStatusAfterExpiry({ takeoverStatus: "bot_active", takeoverExpiresAt: earlier }, now),
    ).toBeNull();
  });
});

describe("isConversationTakeoverStatus", () => {
  it("accepts the state machine's states and nothing else", () => {
    for (const status of [
      "bot_active",
      "waiting_human",
      "human_active",
      "bot_resuming",
      "closed",
    ]) {
      expect(isConversationTakeoverStatus(status)).toBe(true);
    }
    expect(isConversationTakeoverStatus("HUMAN_ACTIVE")).toBe(false);
    expect(isConversationTakeoverStatus("")).toBe(false);
  });
});

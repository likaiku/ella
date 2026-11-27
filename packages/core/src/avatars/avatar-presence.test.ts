import { describe, expect, it } from "vitest";
import {
  AVATAR_FAILED_SHAKE_SECONDS,
  AVATAR_PRESENCE_DOTS,
  AVATAR_SLEEP_AFTER_MS,
  avatarFailedShake,
  avatarPresence,
  avatarPresenceDot,
  avatarPresenceDotCount,
  avatarPresenceIsAwake,
  avatarSleepZ,
} from "./avatar-presence.js";

describe("avatar presence", () => {
  it("reads a bot's run status", () => {
    expect(avatarPresence({ status: "queued" })).toBe("working");
    expect(avatarPresence({ status: "running" })).toBe("working");
    expect(avatarPresence({ status: "waiting_input" })).toBe("waiting");
    expect(avatarPresence({ status: "waiting_takeover" })).toBe("waiting");
    expect(avatarPresence({ status: "failed" })).toBe("failed");
    expect(avatarPresence({ status: "completed" })).toBe("idle");
    expect(avatarPresence({ status: null })).toBe("idle");
  });

  it("sleeps only after a long rest, and never while working", () => {
    const now = 1_000_000;
    expect(avatarPresence({ lastActiveAt: now - AVATAR_SLEEP_AFTER_MS + 1, now })).toBe("idle");
    expect(avatarPresence({ lastActiveAt: now - AVATAR_SLEEP_AFTER_MS, now })).toBe("asleep");
    expect(
      avatarPresence({ status: "running", lastActiveAt: now - AVATAR_SLEEP_AFTER_MS * 2, now }),
    ).toBe("working");
    expect(avatarPresence({ lastActiveAt: null, now })).toBe("idle");
  });

  it("shows three dots while working, one while waiting, none otherwise", () => {
    expect(avatarPresenceDotCount("working")).toBe(3);
    expect(avatarPresenceDotCount("waiting")).toBe(1);
    for (const presence of ["idle", "failed", "asleep"] as const)
      expect(avatarPresenceDotCount(presence)).toBe(AVATAR_PRESENCE_DOTS[presence]);
    expect(avatarPresenceIsAwake("asleep")).toBe(false);
    expect(avatarPresenceIsAwake("working")).toBe(true);
  });

  it("keeps the dots within their animation range", () => {
    for (const count of [1, 3]) {
      for (let index = 0; index < count; index += 1) {
        for (let seconds = 0; seconds < 3; seconds += 0.1) {
          const dot = avatarPresenceDot(index, count, seconds);
          expect(dot.opacity).toBeGreaterThanOrEqual(0);
          expect(dot.opacity).toBeLessThanOrEqual(1);
          expect(dot.scale).toBeGreaterThan(0);
          expect(dot.lift).toBeLessThanOrEqual(0);
        }
      }
    }
  });

  it("shakes once and settles", () => {
    const start = avatarFailedShake(0);
    expect(start).toEqual({ rotate: 0, translateX: 0 });
    let peak = 0;
    for (let seconds = 0; seconds < AVATAR_FAILED_SHAKE_SECONDS; seconds += 0.02)
      peak = Math.max(peak, Math.abs(avatarFailedShake(seconds).rotate));
    expect(peak).toBeGreaterThan(1);
    expect(avatarFailedShake(AVATAR_FAILED_SHAKE_SECONDS).rotate + 0).toBe(0);
    expect(avatarFailedShake(AVATAR_FAILED_SHAKE_SECONDS).translateX + 0).toBe(0);
    expect(avatarFailedShake(AVATAR_FAILED_SHAKE_SECONDS * 2).rotate + 0).toBe(0);
    expect(avatarFailedShake(AVATAR_FAILED_SHAKE_SECONDS * 2).translateX + 0).toBe(0);
  });

  it("floats the sleeping z up and away", () => {
    let highest = 0;
    for (let seconds = 0; seconds < 7; seconds += 0.1) {
      for (const index of [0, 1]) {
        const z = avatarSleepZ(seconds, index);
        expect(z.opacity).toBeGreaterThanOrEqual(0);
        expect(z.opacity).toBeLessThanOrEqual(1);
        expect(z.y).toBeLessThanOrEqual(0);
        highest = Math.min(highest, z.y);
      }
    }
    expect(highest).toBeLessThan(-0.1);
  });
});

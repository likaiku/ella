import { describe, expect, it } from "vitest";
import { channelMessageTypeFor, unknownConnectionHealth } from "./messaging-channel-contract.js";

describe("channelMessageTypeFor", () => {
  it("treats a message without files as text", () => {
    expect(channelMessageTypeFor(undefined)).toBe("TEXT");
    expect(channelMessageTypeFor([])).toBe("TEXT");
  });

  it("reports the kind of the files a platform attached", () => {
    expect(channelMessageTypeFor([{ mimeType: "image/png" }])).toBe("IMAGE");
    expect(channelMessageTypeFor([{ mimeType: "audio/ogg" }])).toBe("AUDIO");
    expect(channelMessageTypeFor([{ mimeType: "video/mp4" }])).toBe("VIDEO");
    expect(channelMessageTypeFor([{ mimeType: "application/pdf" }])).toBe("FILE");
  });

  it("picks the same kind whatever order the files arrive in", () => {
    const files = [
      { mimeType: "application/pdf" },
      { mimeType: "image/jpeg" },
      { mimeType: "video/mp4" },
    ];
    expect(channelMessageTypeFor(files)).toBe("IMAGE");
    expect(channelMessageTypeFor([...files].reverse())).toBe("IMAGE");
  });

  it("falls back to a file when the platform reports no type", () => {
    expect(channelMessageTypeFor([{}])).toBe("FILE");
    expect(channelMessageTypeFor([{ mimeType: "" }])).toBe("FILE");
  });
});

describe("unknownConnectionHealth", () => {
  it("never reports an unchecked connection as healthy", () => {
    const checkedAt = new Date("2026-01-01T00:00:00.000Z");
    expect(unknownConnectionHealth("timeout", checkedAt)).toEqual({
      status: "unknown",
      reason: "timeout",
      checkedAt,
    });
  });

  it("carries no reason when none is known", () => {
    expect(unknownConnectionHealth()).toMatchObject({ status: "unknown" });
    expect(unknownConnectionHealth()).not.toHaveProperty("reason");
  });
});

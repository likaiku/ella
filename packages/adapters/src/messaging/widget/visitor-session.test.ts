import { describe, expect, it } from "vitest";
import {
  hashVisitorSecret,
  normalizeOrigin,
  originAllowed,
  verifyVisitorToken,
  visitorSessionExpiresAt,
  visitorTokenMatches,
} from "./visitor-session.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const LATER = new Date("2026-12-01T01:00:00.000Z");
const TOKEN = "wv_2f8c1c0d4b6a4c39a3e5f7d9b1c2e4f6";

describe("hashVisitorSecret", () => {
  it("stores only a digest, never the secret itself", () => {
    const digest = hashVisitorSecret(TOKEN);
    expect(digest.startsWith("sha256:")).toBe(true);
    expect(digest).not.toContain(TOKEN);
    expect(digest).toHaveLength("sha256:".length + 64);
  });

  it("is stable for the same input and different for different input", () => {
    expect(hashVisitorSecret(TOKEN)).toBe(hashVisitorSecret(TOKEN));
    expect(hashVisitorSecret(TOKEN)).not.toBe(hashVisitorSecret(`${TOKEN}x`));
  });
});

describe("visitorTokenMatches", () => {
  it("accepts the presented token and rejects another one", () => {
    const stored = hashVisitorSecret(TOKEN);
    expect(visitorTokenMatches(TOKEN, stored)).toBe(true);
    expect(visitorTokenMatches(`${TOKEN}x`, stored)).toBe(false);
    expect(visitorTokenMatches("", stored)).toBe(false);
  });

  it("rejects when the stored hash has an unexpected shape", () => {
    expect(visitorTokenMatches(TOKEN, "not-a-hash")).toBe(false);
  });
});

describe("originAllowed", () => {
  it("matches scheme, host and port exactly", () => {
    const allowed = ["https://shop.example.com"];
    expect(originAllowed("https://shop.example.com", allowed)).toBe(true);
    expect(originAllowed("https://shop.example.com/cart?x=1", allowed)).toBe(true);
    expect(originAllowed("http://shop.example.com", allowed)).toBe(false);
    expect(originAllowed("https://shop.example.com:8443", allowed)).toBe(false);
    expect(originAllowed("https://www.shop.example.com", allowed)).toBe(false);
  });

  it("never accepts a suffix or prefix look-alike", () => {
    const allowed = ["https://example.com"];
    expect(originAllowed("https://evil-example.com", allowed)).toBe(false);
    expect(originAllowed("https://example.com.evil.test", allowed)).toBe(false);
    expect(originAllowed("https://example.co", allowed)).toBe(false);
  });

  it("rejects malformed origins and non-http schemes", () => {
    const allowed = ["https://example.com"];
    expect(originAllowed("", allowed)).toBe(false);
    expect(originAllowed("example.com", allowed)).toBe(false);
    expect(originAllowed("file:///etc/passwd", allowed)).toBe(false);
    expect(originAllowed("javascript:alert(1)", allowed)).toBe(false);
    expect(originAllowed("null", allowed)).toBe(false);
  });

  it("rejects an origin carrying credentials", () => {
    expect(normalizeOrigin("https://user:pass@example.com")).toBeNull();
  });

  it("allows nothing when the allowlist is empty", () => {
    expect(originAllowed("https://example.com", [])).toBe(false);
  });
});

describe("verifyVisitorToken", () => {
  const session = {
    storedHash: hashVisitorSecret(TOKEN),
    expiresAt: LATER,
    sessionOrigin: "https://shop.example.com",
  };

  it("accepts a matching token from the origin that opened the session", () => {
    expect(
      verifyVisitorToken({
        token: TOKEN,
        ...session,
        requestOrigin: "https://shop.example.com",
        now: NOW,
      }),
    ).toEqual({ ok: true });
  });

  it("refuses an unknown token", () => {
    expect(
      verifyVisitorToken({
        token: "wv_unknown",
        ...session,
        requestOrigin: "https://shop.example.com",
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: "unknown" });
  });

  it("refuses an expired session even when the token matches", () => {
    expect(
      verifyVisitorToken({
        token: TOKEN,
        ...session,
        requestOrigin: "https://shop.example.com",
        now: LATER,
      }),
    ).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses the token when it is presented from another origin", () => {
    expect(
      verifyVisitorToken({
        token: TOKEN,
        ...session,
        requestOrigin: "https://evil-example.com",
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: "origin_mismatch" });
  });

  it("reports expiry before origin so a client can tell the two apart", () => {
    expect(
      verifyVisitorToken({
        token: TOKEN,
        ...session,
        requestOrigin: "https://evil-example.com",
        now: LATER,
      }),
    ).toEqual({ ok: false, reason: "expired" });
  });
});

describe("visitorSessionExpiresAt", () => {
  it("adds the ttl to the given instant", () => {
    expect(visitorSessionExpiresAt(NOW, 60_000).toISOString()).toBe("2026-12-01T00:01:00.000Z");
  });
});

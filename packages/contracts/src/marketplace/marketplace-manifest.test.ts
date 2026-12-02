import { describe, expect, it } from "vitest";
import { MarketplaceManifestV1Schema } from "./marketplace-manifest.js";

const manifest = {
  schemaVersion: 1 as const,
  name: "Support pack",
  version: "1.0.0",
  description: "Declares a support skill.",
  packageType: "skill" as const,
  capabilities: [{ id: "ticket.read", description: "Read a ticket" }],
};

describe("MarketplaceManifestV1", () => {
  it("rejects an unknown field", () => {
    const parsed = MarketplaceManifestV1Schema.safeParse({
      ...manifest,
      homepage: "https://example.test",
    });
    expect(parsed.success).toBe(false);
  });

  it("reports a missing required field", () => {
    const { name: _name, ...rest } = manifest;
    const parsed = MarketplaceManifestV1Schema.safeParse(rest);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.path.join(".") === "name")).toBe(true);
    }
  });

  it("treats capabilities as declarations and rejects secret fields", () => {
    const parsed = MarketplaceManifestV1Schema.safeParse(manifest);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.capabilities).toEqual([
        { id: "ticket.read", description: "Read a ticket" },
      ]);
      expect(parsed.data).not.toHaveProperty("granted");
    }
    expect(MarketplaceManifestV1Schema.safeParse({ ...manifest, apiKey: "nope" }).success).toBe(
      false,
    );
    expect(MarketplaceManifestV1Schema.safeParse({ ...manifest, token: "nope" }).success).toBe(
      false,
    );
  });
});

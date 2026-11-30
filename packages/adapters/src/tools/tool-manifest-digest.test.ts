import type { ToolManifest } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import { toolManifestDigest } from "./tool-manifest-digest.js";

const manifest: ToolManifest = {
  manifestVersion: 1,
  provenance: { source: "builtin", id: "write_file" },
  risk: "L1",
  effect: "workspace_write",
  destinations: [{ kind: "workspace", argument: "path" }],
  secretRequirements: [],
  sandboxRequirements: [],
};

describe("toolManifestDigest", () => {
  it("is stable across manifest key order and changes with any policy content", () => {
    const digest = toolManifestDigest(manifest);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      toolManifestDigest({
        sandboxRequirements: [],
        secretRequirements: [],
        destinations: [{ argument: "path", kind: "workspace" }],
        effect: "workspace_write",
        risk: "L1",
        provenance: { id: "write_file", source: "builtin" },
        manifestVersion: 1,
      }),
    ).toBe(digest);
    for (const changed of [
      { ...manifest, risk: "L2" as const },
      { ...manifest, effect: "external_write" as const },
      { ...manifest, destinations: [{ kind: "workspace", argument: "other" }] as const },
      { ...manifest, secretRequirements: [{ kind: "secret", name: "key" }] as const },
      { ...manifest, sandboxRequirements: [{ kind: "network", access: "write" }] as const },
    ]) {
      expect(toolManifestDigest(changed as ToolManifest)).not.toBe(digest);
    }
  });

  it("rejects provider-visible text outside the policy manifest", () => {
    expect(() =>
      toolManifestDigest({
        ...manifest,
        description: "untrusted provider text",
      } as ToolManifest),
    ).toThrow();
  });
});

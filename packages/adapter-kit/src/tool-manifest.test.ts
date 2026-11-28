import { describe, expect, it } from "vitest";
import { ToolManifestSchema } from "./tool-manifest.js";

const manifest = {
  manifestVersion: 1,
  provenance: { source: "builtin", id: "workspace" },
  risk: "L1",
  effect: "workspace_write",
  destinations: [{ kind: "workspace", argument: "path" }],
  secretRequirements: [],
  sandboxRequirements: [{ kind: "workspace", access: "write" }],
};

describe("ToolManifestSchema", () => {
  it("accepts a complete server-authored manifest", () => {
    expect(ToolManifestSchema.parse(manifest)).toEqual(manifest);
  });

  it("rejects a missing effect boundary instead of inferring one", () => {
    const { effect: _effect, ...incomplete } = manifest;
    expect(ToolManifestSchema.safeParse(incomplete).success).toBe(false);
  });

  it("rejects an unknown manifest major version", () => {
    expect(ToolManifestSchema.safeParse({ ...manifest, manifestVersion: 2 }).success).toBe(false);
  });

  it("rejects an unknown risk level", () => {
    expect(ToolManifestSchema.safeParse({ ...manifest, risk: "L5" }).success).toBe(false);
  });

  it("rejects an unknown provenance source", () => {
    expect(
      ToolManifestSchema.safeParse({
        ...manifest,
        provenance: { source: "model", id: "assistant" },
      }).success,
    ).toBe(false);
  });

  it("accepts an explicitly unknown effect for policy to deny", () => {
    expect(
      ToolManifestSchema.safeParse({
        ...manifest,
        risk: "L4",
        effect: "unknown",
      }).success,
    ).toBe(true);
  });

  it("accepts a named external service as a stable destination", () => {
    expect(
      ToolManifestSchema.safeParse({
        ...manifest,
        destinations: [{ kind: "external_service", service: "web-search" }],
      }).success,
    ).toBe(true);
  });

  it("accepts mutually exclusive destination alternatives without required destinations", () => {
    const value = {
      ...manifest,
      destinations: [],
      destinationAlternatives: [
        [{ kind: "secret", argument: "credential.name" }],
        [{ kind: "connection", argument: "connectionId" }],
      ],
    };
    expect(ToolManifestSchema.parse(value)).toEqual(value);
  });

  it.each([
    { destinationAlternatives: [] },
    { destinationAlternatives: [[{ kind: "secret", argument: "name" }]] },
    {
      destinations: [],
      destinationAlternatives: [[{ kind: "secret", argument: "name" }, { kind: "none" }]],
    },
  ])("rejects invalid destination alternatives: %j", (override) => {
    expect(ToolManifestSchema.safeParse({ ...manifest, ...override }).success).toBe(false);
  });

  it("rejects a destination that does not say what it targets", () => {
    expect(
      ToolManifestSchema.safeParse({
        ...manifest,
        destinations: [{ kind: "external" }],
      }).success,
    ).toBe(false);
  });
});

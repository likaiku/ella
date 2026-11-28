import { SandboxPolicyUnsupportedError } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";
import { knownSandboxKinds, sandboxPolicyCapabilities } from "./sandbox-kind-capabilities.js";

describe("sandboxPolicyCapabilities", () => {
  it("records only the boundaries Docker proves and never the strict profile", () => {
    const capabilities = sandboxPolicyCapabilities("docker");
    expect(capabilities.profiles).toEqual(["standard"]);
    expect(capabilities).toMatchObject({
      isolation: "persistent",
      resourceLimits: true,
      executionIdentity: true,
      networkEgressBoundary: false,
      credentialBroker: false,
    });
  });

  it("treats a provider that declares nothing as unproven", () => {
    expect(sandboxPolicyCapabilities("desktop")).toMatchObject({
      profiles: ["standard"],
      isolation: "persistent",
      resourceLimits: false,
      executionIdentity: false,
    });
  });

  it("keeps every shipped provider on the standard profile until one proves strict", () => {
    for (const kind of knownSandboxKinds) {
      const capabilities = sandboxPolicyCapabilities(kind);
      expect(capabilities.profiles, kind).not.toContain("strict");
      expect(capabilities.isolation, kind).not.toBe("run");
    }
  });
});

describe("resolveRunSandboxPolicy", () => {
  it("resolves the default profile from the provider kind, not from caller permissions", () => {
    const policy = resolveRunSandboxPolicy({
      providerKind: "docker",
      capturedAt: new Date("2026-11-28T00:00:00.000Z"),
    });

    expect(policy).toMatchObject({
      profile: "standard",
      providerKind: "docker",
      isolation: "persistent",
      capturedAt: "2026-11-28T00:00:00.000Z",
    });
    expect(policy.credentials.mode).toBe("legacy_env");
  });

  it("fails closed when no provider proves a strict profile", () => {
    expect(() => resolveRunSandboxPolicy({ providerKind: "docker", profile: "strict" })).toThrow(
      SandboxPolicyUnsupportedError,
    );
  });

  it("treats an unknown provider kind as unproven", () => {
    expect(() =>
      resolveRunSandboxPolicy({ providerKind: "not-a-provider", profile: "strict" }),
    ).toThrow(SandboxPolicyUnsupportedError);
    expect(resolveRunSandboxPolicy({ providerKind: "not-a-provider" }).isolation).toBe(
      "persistent",
    );
  });
});

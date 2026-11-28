import { describe, expect, it } from "vitest";
import type { SandboxPolicyCapabilities } from "./sandbox-policy.js";
import {
  resolveSandboxPolicy,
  SandboxPolicySchema,
  SandboxPolicyUnsupportedError,
} from "./sandbox-policy.js";

const capabilities: SandboxPolicyCapabilities = {
  contractVersion: 1,
  profiles: ["standard", "strict"],
  isolation: "run",
  fileRoots: true,
  networkEgressBoundary: true,
  resourceLimits: true,
  executionIdentity: true,
  mountDenylist: true,
  credentialBroker: true,
  providerCapabilityVersion: 7,
};

describe("sandbox policy", () => {
  it("resolves a strict profile without accepting caller permissions", () => {
    const policy = resolveSandboxPolicy({
      profile: "strict",
      providerKind: "isolated-fixture",
      capabilities,
      capturedAt: new Date("2026-11-28T00:00:00.000Z"),
    });

    expect(policy).toMatchObject({
      policyVersion: 1,
      profile: "strict",
      providerKind: "isolated-fixture",
      providerCapabilityVersion: 7,
      isolation: "run",
      network: { default: "deny", allowedTargets: [] },
      credentials: { mode: "broker" },
      files: { denyOutsideRoots: true },
      capturedAt: "2026-11-28T00:00:00.000Z",
    });
  });

  it("rejects a strict profile unless the provider proves every boundary", () => {
    expect(() =>
      resolveSandboxPolicy({
        profile: "strict",
        providerKind: "host",
        capabilities: {
          ...capabilities,
          isolation: "persistent",
          credentialBroker: false,
        },
      }),
    ).toThrow(SandboxPolicyUnsupportedError);
  });

  it("does not treat a missing capability declaration as support", () => {
    expect(() =>
      resolveSandboxPolicy({
        profile: "standard",
        providerKind: "undeclared",
        capabilities: undefined,
      }),
    ).toThrow(SandboxPolicyUnsupportedError);
  });

  it("keeps the standard profile visibly weaker than strict", () => {
    const policy = resolveSandboxPolicy({
      profile: "standard",
      providerKind: "persistent-fixture",
      capabilities: { ...capabilities, isolation: "persistent" },
    });

    expect(policy.isolation).toBe("persistent");
    expect(policy.credentials.mode).toBe("legacy_env");
    expect(policy.resources).toEqual({});
  });

  it("rejects a policy that names an unknown major version or adds permissions", () => {
    expect(
      SandboxPolicySchema.safeParse({
        policyVersion: 2,
        profile: "strict",
      }).success,
    ).toBe(false);
    expect(
      SandboxPolicySchema.safeParse({
        ...resolveSandboxPolicy({
          profile: "standard",
          providerKind: "persistent-fixture",
          capabilities,
        }),
        allowedHostPaths: ["/"],
      }).success,
    ).toBe(false);
  });
});

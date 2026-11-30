import { SandboxPolicyUnsupportedError } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import { provesStrictProfile } from "./policy-enforcing-sandbox.js";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";
import { knownSandboxKinds, sandboxPolicyCapabilities } from "./sandbox-kind-capabilities.js";

describe("sandboxPolicyCapabilities", () => {
  it("records the boundaries enforced by Docker strict computers", () => {
    const capabilities = sandboxPolicyCapabilities("docker");
    expect(capabilities.profiles).toEqual(["standard", "strict"]);
    expect(capabilities).toMatchObject({
      isolation: "run",
      providerCapabilityVersion: 2,
      networkEgressBoundary: true,
      credentialBroker: true,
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

  it("does not prove a strict profile on any shipped provider except Docker", () => {
    for (const kind of knownSandboxKinds.filter((kind) => kind !== "docker")) {
      expect(provesStrictProfile(sandboxPolicyCapabilities(kind)), kind).toBe(false);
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

  it("selects the enforced strict Docker profile", () => {
    expect(resolveRunSandboxPolicy({ providerKind: "docker", profile: "strict" })).toMatchObject({
      profile: "strict",
      isolation: "run",
      providerCapabilityVersion: 2,
      credentials: { mode: "broker" },
    });
  });

  it.each(["desktop", "local-vm", "kubernetes", "incus"])(
    "fails closed on unproven provider %s",
    (providerKind) => {
      expect(() => resolveRunSandboxPolicy({ providerKind, profile: "strict" })).toThrow(
        SandboxPolicyUnsupportedError,
      );
    },
  );

  it("treats an unknown provider kind as unproven", () => {
    expect(() =>
      resolveRunSandboxPolicy({ providerKind: "not-a-provider", profile: "strict" }),
    ).toThrow(SandboxPolicyUnsupportedError);
    expect(resolveRunSandboxPolicy({ providerKind: "not-a-provider" }).isolation).toBe(
      "persistent",
    );
  });
});

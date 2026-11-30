import { createHash } from "node:crypto";
import type { SandboxPolicy } from "@ella/adapter-kit";
import { SandboxPolicyEvidenceSchema } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import { dockerPolicyEvidence, strictEvidenceMatches } from "./docker-policy-evidence.js";
import { unprovenSandboxPolicyEvidence } from "./sandbox-policy-evidence.js";

const policy: SandboxPolicy = {
  policyVersion: 1,
  profile: "standard",
  providerKind: "docker",
  providerCapabilityVersion: 1,
  isolation: "run",
  files: {
    roots: [{ path: "/home/ella", access: "write" }],
    denyOutsideRoots: true,
  },
  network: { default: "deny", allowedTargets: [] },
  resources: {},
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock"],
  credentials: { mode: "none" },
  capturedAt: "2026-01-01T00:00:00.000Z",
};

describe("sandbox policy evidence", () => {
  it("binds unproven evidence to the requesting run with a valid policy digest", () => {
    const evidence = unprovenSandboxPolicyEvidence(
      policy,
      "unsupported",
      { reason: "missing" },
      "run-1",
    );
    expect(SandboxPolicyEvidenceSchema.parse(evidence)).toMatchObject({
      runId: "run-1",
      boundaries: { runScoped: false },
      unsupported: expect.arrayContaining(["runScoped"]),
    });
  });

  it("refuses to issue evidence without a run identity", () => {
    expect(() => unprovenSandboxPolicyEvidence(policy, "unsupported", {}, "")).toThrow(/run id/i);
  });

  it("keeps mismatched Docker evidence bound to the requested run and policy", () => {
    const evidence = dockerPolicyEvidence(
      { runId: "another-run", policyDigest: "0".repeat(64) },
      policy,
      "run-1",
    );
    expect(SandboxPolicyEvidenceSchema.parse(evidence)).toMatchObject({
      runId: "run-1",
      boundaries: { runScoped: false },
      observed: { runId: "another-run", policyDigest: "0".repeat(64) },
    });
  });

  it("binds strict browser trust evidence to the normalized CA delivered by the caller", () => {
    const strictPolicy: SandboxPolicy = {
      ...policy,
      profile: "strict",
      resources: { cpuCount: 1, memoryMb: 512, diskMb: 1024, pids: 100 },
    };
    const caCertificate = "-----BEGIN CERTIFICATE-----\nintended-ca\n-----END CERTIFICATE-----\n";
    const enforcement = {
      profile: "strict",
      runId: "run-1",
      policyDigest: createHash("sha256").update(JSON.stringify(strictPolicy)).digest("hex"),
      internalNetwork: true,
      networkExclusive: true,
      hostNamespacesDenied: true,
      devicesDenied: true,
      proxyEnforced: true,
      browserCaTrusted: true,
      browserCaCertificateDigest: createHash("sha256").update(caCertificate).digest("hex"),
      readOnlyRootfs: true,
      fileRoots: true,
      homeIsTmpfs: true,
      credentialBroker: true,
      uid: "1000",
      gid: "1000",
      noNewPrivileges: true,
      capabilitiesDropped: true,
      forbiddenMountsAbsent: true,
      cpuCount: 1,
      memoryMb: 512,
      diskMb: 1024,
      pids: 100,
    };
    expect(strictEvidenceMatches(enforcement, strictPolicy, "run-1", caCertificate)).toBe(true);
    expect(
      strictEvidenceMatches(
        enforcement,
        strictPolicy,
        "run-1",
        `  ${caCertificate.replaceAll("\n", "\r\n").trimEnd()}\n\n`,
      ),
    ).toBe(true);
    expect(strictEvidenceMatches(enforcement, strictPolicy, "run-1", "different CA")).toBe(false);
    expect(dockerPolicyEvidence(enforcement, strictPolicy, "run-1").observed).toMatchObject({
      browserCaTrusted: true,
      browserCaCertificateDigest: enforcement.browserCaCertificateDigest,
    });
  });
});

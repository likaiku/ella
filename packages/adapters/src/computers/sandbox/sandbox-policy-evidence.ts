import { createHash } from "node:crypto";
import type { SandboxPolicy, SandboxPolicyEvidence } from "@ella/adapter-kit";
import { SandboxPolicyEvidenceSchema, STRICT_POLICY_BOUNDARIES } from "@ella/adapter-kit";

export function sandboxPolicyDigest(policy: SandboxPolicy): string {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}

export function parseSandboxPolicyEvidence(value: unknown): SandboxPolicyEvidence {
  return SandboxPolicyEvidenceSchema.parse(value);
}

/** Honest evidence for a provider that has not implemented every strict boundary. */
export function unprovenSandboxPolicyEvidence(
  policy: SandboxPolicy,
  providerKind: string,
  observed: Record<string, string | number | boolean>,
  runId: string,
): SandboxPolicyEvidence {
  if (!runId) throw new Error("Sandbox policy evidence requires a run id");
  return {
    runId,
    providerKind,
    policyDigest: sandboxPolicyDigest(policy),
    boundaries: {
      runScoped: false,
      fileRoots: false,
      networkEgressBoundary: false,
      resourceLimits: false,
      executionIdentity: false,
      mountDenylist: false,
      credentialBroker: false,
    },
    unsupported: [...STRICT_POLICY_BOUNDARIES],
    observed,
  };
}

import { createHash } from "node:crypto";
import type { SandboxPolicy, SandboxPolicyEvidence } from "@ella/adapter-kit";
import { STRICT_POLICY_BOUNDARIES } from "@ella/adapter-kit";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function policyDigest(policy: SandboxPolicy): string {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}

function caCertificateDigest(certificate: string): string {
  const normalized = `${certificate.trim().replace(/\r?\n/g, "\n")}\n`;
  return createHash("sha256").update(normalized).digest("hex");
}

function boundaries(enforcement: Record<string, unknown> | undefined, policy: SandboxPolicy) {
  return {
    runScoped:
      enforcement?.runId !== undefined &&
      enforcement.runId !== "" &&
      enforcement.policyDigest === policyDigest(policy),
    fileRoots:
      enforcement?.fileRoots === true &&
      enforcement.readOnlyRootfs === true &&
      enforcement.homeIsTmpfs === true,
    networkEgressBoundary:
      enforcement?.internalNetwork === true &&
      enforcement.networkExclusive === true &&
      enforcement.proxyEnforced === true &&
      enforcement.browserCaTrusted === true,
    resourceLimits:
      enforcement?.cpuCount === policy.resources.cpuCount &&
      enforcement?.memoryMb === policy.resources.memoryMb &&
      enforcement?.diskMb === policy.resources.diskMb &&
      enforcement?.pids === policy.resources.pids,
    executionIdentity:
      enforcement?.uid === String(policy.identity.uid) &&
      enforcement?.gid === String(policy.identity.gid) &&
      enforcement?.noNewPrivileges === true &&
      enforcement?.capabilitiesDropped === true,
    mountDenylist: enforcement?.forbiddenMountsAbsent === true,
    credentialBroker: enforcement?.credentialBroker === true,
  };
}

export function dockerPolicyEvidence(
  value: unknown,
  policy: SandboxPolicy,
  runId: string,
): SandboxPolicyEvidence {
  if (!runId) throw new Error("Sandbox policy evidence requires a run id");
  const enforcement = record(value);
  const proven = boundaries(enforcement, policy);
  proven.runScoped =
    enforcement?.runId === runId && enforcement.policyDigest === policyDigest(policy);
  const unsupported = STRICT_POLICY_BOUNDARIES.filter((key) => !proven[key]);
  const keys = [
    "runId",
    "policyDigest",
    "internalNetwork",
    "networkExclusive",
    "hostNamespacesDenied",
    "devicesDenied",
    "proxyEnforced",
    "browserCaTrusted",
    "browserCaCertificateDigest",
    "readOnlyRootfs",
    "fileRoots",
    "credentialBroker",
    "uid",
    "gid",
    "noNewPrivileges",
    "capabilitiesDropped",
    "forbiddenMountsAbsent",
    "homeIsTmpfs",
    "cpuCount",
    "memoryMb",
    "diskMb",
    "pids",
  ] as const;
  const observed = Object.fromEntries(
    keys.flatMap((key) => {
      const observedValue = enforcement?.[key];
      return typeof observedValue === "string" ||
        typeof observedValue === "number" ||
        typeof observedValue === "boolean"
        ? [[key, observedValue]]
        : [];
    }),
  );
  return {
    runId,
    providerKind: "docker",
    policyDigest: policyDigest(policy),
    boundaries: proven,
    unsupported,
    observed,
  };
}

/** The supervisor must prove every frozen strict boundary before provisioning succeeds. */
export function strictEvidenceMatches(
  value: unknown,
  policy: SandboxPolicy,
  runId: string,
  caCertificate?: string,
): boolean {
  const enforcement = record(value);
  if (
    enforcement?.profile !== "strict" ||
    enforcement.hostNamespacesDenied !== true ||
    enforcement.devicesDenied !== true
  ) {
    return false;
  }
  return (
    Object.values(boundaries(enforcement, policy)).every(Boolean) &&
    enforcement.runId === runId &&
    (caCertificate === undefined ||
      enforcement.browserCaCertificateDigest === caCertificateDigest(caCertificate))
  );
}

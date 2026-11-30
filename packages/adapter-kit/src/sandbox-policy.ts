import * as z from "zod";

export const SandboxProfileNameSchema = z.enum(["standard", "strict"]);
export type SandboxProfileName = z.infer<typeof SandboxProfileNameSchema>;

const FileRootSchema = z
  .object({
    path: z.string().min(1).max(1024),
    access: z.enum(["read", "write"]),
  })
  .strict();

const NetworkTargetSchema = z
  .object({
    host: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535).optional(),
  })
  .strict();

/**
 * What a provider proves it can enforce. A profile is usable only on a provider whose declaration
 * covers every boundary that profile requires; a missing declaration is never read as support.
 */
export const SandboxPolicyCapabilitiesSchema = z
  .object({
    contractVersion: z.literal(1),
    profiles: z.array(SandboxProfileNameSchema).min(1),
    isolation: z.enum(["persistent", "run"]),
    fileRoots: z.boolean(),
    networkEgressBoundary: z.boolean(),
    resourceLimits: z.boolean(),
    executionIdentity: z.boolean(),
    mountDenylist: z.boolean(),
    credentialBroker: z.boolean(),
    /** Bumped whenever a provider changes how it enforces these boundaries. */
    providerCapabilityVersion: z.number().int().positive(),
  })
  .strict();

export type SandboxPolicyCapabilities = z.infer<typeof SandboxPolicyCapabilitiesSchema>;

export const STRICT_POLICY_BOUNDARIES = [
  "runScoped",
  "fileRoots",
  "networkEgressBoundary",
  "resourceLimits",
  "executionIdentity",
  "mountDenylist",
  "credentialBroker",
] as const;
export type StrictPolicyBoundary = (typeof STRICT_POLICY_BOUNDARIES)[number];

/**
 * Provider-owned observations for one actual computer. A declaration says what a provider can
 * enforce; this says what this Run's computer currently proves. Unsupported boundaries stay false
 * and are named explicitly, so strict access fails closed instead of trusting a capability claim.
 */
export const SandboxPolicyEvidenceSchema = z
  .object({
    runId: z.string().min(1),
    providerKind: z.string().min(1),
    policyDigest: z.string().length(64),
    boundaries: z
      .object({
        runScoped: z.boolean(),
        fileRoots: z.boolean(),
        networkEgressBoundary: z.boolean(),
        resourceLimits: z.boolean(),
        executionIdentity: z.boolean(),
        mountDenylist: z.boolean(),
        credentialBroker: z.boolean(),
      })
      .strict(),
    /** Stable boundary names the provider cannot prove on this computer. */
    unsupported: z.array(z.string()).max(32),
    /** Non-secret scalar observations, never environment values or mounted source paths. */
    observed: z.record(z.string(), z.union([z.string().max(256), z.number(), z.boolean()])),
  })
  .strict();
export type SandboxPolicyEvidence = z.infer<typeof SandboxPolicyEvidenceSchema>;

export const SandboxPolicySchema = z
  .object({
    policyVersion: z.literal(1),
    profile: SandboxProfileNameSchema,
    providerKind: z.string().min(1).max(128),
    providerCapabilityVersion: z.number().int().positive(),
    isolation: z.enum(["persistent", "run"]),
    files: z
      .object({
        roots: z.array(FileRootSchema).min(1),
        denyOutsideRoots: z.literal(true),
      })
      .strict(),
    network: z
      .object({
        default: z.literal("deny"),
        allowedTargets: z.array(NetworkTargetSchema),
      })
      .strict(),
    resources: z
      .object({
        cpuCount: z.number().int().positive().optional(),
        memoryMb: z.number().int().positive().optional(),
        diskMb: z.number().int().positive().optional(),
        pids: z.number().int().positive().optional(),
      })
      .strict(),
    identity: z
      .object({
        uid: z.number().int().nonnegative(),
        gid: z.number().int().nonnegative(),
        noNewPrivileges: z.literal(true),
      })
      .strict(),
    forbiddenMounts: z.array(z.string().min(1).max(1024)),
    credentials: z
      .object({
        mode: z.enum(["none", "broker", "legacy_env"]),
      })
      .strict(),
    capturedAt: z.string().datetime(),
  })
  .strict();

export type SandboxPolicy = z.infer<typeof SandboxPolicySchema>;

export class SandboxPolicyUnsupportedError extends Error {}

/**
 * A sandbox operation was refused because the Run's frozen policy could not be read, belongs to
 * another provider, or asks for a profile the provider does not prove.
 */
export class SandboxPolicyViolationError extends Error {
  constructor(
    readonly reason:
      | "run_not_found"
      | "policy_missing"
      | "provider_mismatch"
      | "profile_unsupported"
      | "capability_mismatch"
      | "evidence_missing"
      | "evidence_mismatch",
    message: string,
  ) {
    super(message);
  }
}

const STANDARD_POLICY = {
  policyVersion: 1,
  profile: "standard",
  isolation: "persistent",
  files: {
    roots: [
      { path: "workspace", access: "write" },
      { path: "home", access: "write" },
    ],
    denyOutsideRoots: true,
  },
  network: { default: "deny", allowedTargets: [] },
  resources: {},
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock", "/run/containerd/containerd.sock", "/proc/sys", "/sys"],
  credentials: { mode: "legacy_env" },
} as const;

const STRICT_POLICY = {
  policyVersion: 1,
  profile: "strict",
  isolation: "run",
  files: {
    roots: [
      { path: "workspace", access: "write" },
      { path: "home", access: "read" },
    ],
    denyOutsideRoots: true,
  },
  network: { default: "deny", allowedTargets: [] },
  resources: { cpuCount: 2, memoryMb: 2048, diskMb: 8192, pids: 512 },
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: [
    "/var/run/docker.sock",
    "/run/containerd/containerd.sock",
    "/proc/sys",
    "/sys",
    "/dev/kvm",
  ],
  credentials: { mode: "broker" },
} as const;

const REQUIRED_STRICT_CAPABILITIES: Array<keyof SandboxPolicyCapabilities> = [
  "fileRoots",
  "networkEgressBoundary",
  "resourceLimits",
  "executionIdentity",
  "mountDenylist",
  "credentialBroker",
];

/**
 * Resolves a server-owned profile into the immutable policy for one Run. Callers may choose only
 * a profile name; every permission, limit, root and credential mode comes from this function.
 */
export function resolveSandboxPolicy(input: {
  profile: SandboxProfileName;
  providerKind: string;
  capabilities: SandboxPolicyCapabilities | undefined;
  capturedAt?: Date;
}): SandboxPolicy {
  const capabilities = input.capabilities;
  if (!capabilities?.profiles.includes(input.profile)) {
    throw new SandboxPolicyUnsupportedError(
      `Sandbox profile ${input.profile} is not supported by provider ${input.providerKind}`,
    );
  }
  if (input.profile === "strict") {
    const missing = REQUIRED_STRICT_CAPABILITIES.filter((key) => capabilities[key] !== true);
    if (capabilities.isolation !== "run") missing.push("isolation");
    if (missing.length) {
      throw new SandboxPolicyUnsupportedError(
        `Sandbox profile strict cannot be enforced by provider ${input.providerKind}: ${missing.join(", ")}`,
      );
    }
  }
  const policy = input.profile === "strict" ? STRICT_POLICY : STANDARD_POLICY;
  return SandboxPolicySchema.parse({
    ...policy,
    providerKind: input.providerKind,
    providerCapabilityVersion: capabilities.providerCapabilityVersion,
    capturedAt: (input.capturedAt ?? new Date()).toISOString(),
  });
}

import type { SandboxPolicy, SandboxProfileName } from "@ella/adapter-kit";
import { resolveSandboxPolicy } from "@ella/adapter-kit";
import { sandboxPolicyCapabilities } from "./sandbox-kind-capabilities.js";

/**
 * The only place a Run's sandbox permissions are resolved. A caller supplies a profile name; it
 * can never supply roots, targets, limits or credentials.
 */
export function resolveRunSandboxPolicy(input: {
  providerKind: string;
  profile?: SandboxProfileName;
  capturedAt?: Date;
}): SandboxPolicy {
  return resolveSandboxPolicy({
    profile: input.profile ?? "standard",
    providerKind: input.providerKind,
    capabilities: sandboxPolicyCapabilities(input.providerKind),
    capturedAt: input.capturedAt,
  });
}

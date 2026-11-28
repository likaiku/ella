import type {
  AdapterContext,
  ComputerRef,
  SandboxPolicyCapabilities,
  SandboxProvider,
} from "@ella/adapter-kit";
import { SandboxPolicyViolationError } from "@ella/adapter-kit";
import type { RunSandboxPolicyResolver } from "./run-sandbox-policy-resolver.js";
import { SANDBOX_INNER } from "./sandbox-inner.js";
import { sandboxKindCapabilities, sandboxPolicyCapabilities } from "./sandbox-kind-capabilities.js";

/** Every operation that reaches a Run's computer, including reads from its disk. */
const GUARDED: ReadonlySet<string> = new Set([
  "provision",
  "prepare",
  "execute",
  "cancelRunWork",
  "inspectBackgroundWork",
  "connectScreen",
  "connectTerminal",
  "sendInput",
  "observe",
  "act",
  "listFiles",
  "readFile",
  "readStoppedFile",
  "writeFile",
  "exportWorkspace",
  "importWorkspace",
  "snapshot",
  "keepAlive",
  "releaseScreen",
  "stop",
  "pageBrowser",
  "workspaceDirectories",
  "environment",
  "hasMountedHome",
  "isRunning",
  "isStopped",
]);

/** Methods that return an async iterable rather than a promise. */
const STREAMING: ReadonlySet<string> = new Set(["execute", "exportWorkspace"]);

/** Boundaries a Run-scoped disposable computer must prove before a strict policy can land on it. */
const STRICT_BOUNDARIES = [
  "networkEgressBoundary",
  "fileRoots",
  "resourceLimits",
  "executionIdentity",
  "mountDenylist",
  "credentialBroker",
] as const satisfies readonly (keyof SandboxPolicyCapabilities)[];

/**
 * A strict policy needs a disposable run-scoped computer, not a persisted Team Computer, and every
 * boundary the strict promise covers: egress through the host proxy, enforced file roots, resource
 * limits, a non-root execution identity and a mount denylist. A provider that proves only some of
 * them stays on the weaker standard profile.
 */
export function provesStrictProfile(capabilities: SandboxPolicyCapabilities): boolean {
  return (
    capabilities.profiles.includes("strict") &&
    capabilities.isolation === "run" &&
    STRICT_BOUNDARIES.every((boundary) => capabilities[boundary])
  );
}

function adapterContext(args: unknown[]): AdapterContext | undefined {
  for (let index = args.length - 1; index >= 0; index -= 1) {
    const value = args[index];
    if (
      value &&
      typeof value === "object" &&
      "operationId" in value &&
      "spaceId" in value &&
      "signal" in value
    )
      return value as AdapterContext;
  }
  return undefined;
}

async function assertPolicy(
  method: string,
  args: unknown[],
  resolvePolicy: RunSandboxPolicyResolver,
): Promise<void> {
  const context = adapterContext(args);
  // Workspace sync, snapshots and admin probes are not a Run's computer access.
  if (!context?.runId) return;
  const policy = await resolvePolicy(context);
  if (!policy)
    throw new SandboxPolicyViolationError(
      "policy_missing",
      `Run ${context.runId} has no frozen sandbox policy`,
    );
  const computer = method === "provision" ? undefined : (args[0] as Pick<ComputerRef, "kind">);
  if (computer && computer.kind !== policy.providerKind) {
    // The deployment may route a stored computer to the user's own machine; that host is the
    // explicit weaker profile, never a strict one.
    const hostRouted =
      policy.profile === "standard" && sandboxKindCapabilities(computer.kind).runsOnUserMachine;
    if (!hostRouted)
      throw new SandboxPolicyViolationError(
        "provider_mismatch",
        `Run ${context.runId} froze ${policy.providerKind} but reached ${computer.kind}`,
      );
  }
  if (policy.profile === "strict") {
    const capabilities = sandboxPolicyCapabilities(computer?.kind ?? policy.providerKind);
    if (!provesStrictProfile(capabilities))
      throw new SandboxPolicyViolationError(
        "profile_unsupported",
        `Provider ${policy.providerKind} does not prove the strict profile`,
      );
  }
}

/**
 * Refuses a Run's sandbox operation unless the Run's frozen policy allows it on that provider.
 * Operations outside a Run keep their existing behavior.
 */
export function withSandboxPolicy(
  provider: SandboxProvider,
  resolvePolicy: RunSandboxPolicyResolver,
): SandboxProvider {
  const guarded = new Proxy(provider, {
    get(target, property, receiver) {
      if (property === SANDBOX_INNER) return provider;
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      const name = String(property);
      const invoke = value.bind(target);
      if (!GUARDED.has(name)) return invoke;
      if (STREAMING.has(name))
        return (...operationArguments: unknown[]) =>
          (async function* () {
            await assertPolicy(name, operationArguments, resolvePolicy);
            yield* invoke(...operationArguments) as AsyncIterable<unknown>;
          })();
      return async (...args: unknown[]) => {
        await assertPolicy(name, args, resolvePolicy);
        return invoke(...args);
      };
    },
  });
  return guarded as SandboxProvider;
}

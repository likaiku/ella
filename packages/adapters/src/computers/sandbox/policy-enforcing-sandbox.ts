import type {
  AdapterContext,
  ComputerRef,
  SandboxPolicy,
  SandboxPolicyCapabilities,
  SandboxPolicyEvidence,
  SandboxProvider,
} from "@ella/adapter-kit";
import { SandboxPolicyViolationError } from "@ella/adapter-kit";
import type { RunSandboxPolicyResolver } from "./run-sandbox-policy-resolver.js";
import { SANDBOX_INNER } from "./sandbox-inner.js";
import { sandboxKindCapabilities, sandboxPolicyCapabilities } from "./sandbox-kind-capabilities.js";
import { parseSandboxPolicyEvidence, sandboxPolicyDigest } from "./sandbox-policy-evidence.js";

/** Every operation that reaches a Run's computer, including reads from its disk. */
const GUARDED: ReadonlySet<string> = new Set([
  "provision",
  "prepare",
  "execute",
  "cancelRunWork",
  "inspectBackgroundWork",
  "connectScreen",
  "connectTerminal",
  "setScreenControl",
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
  "destroy",
  "deleteMachine",
  "pageBrowser",
  "redeemSecret",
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
  "runScoped",
  "networkEgressBoundary",
  "fileRoots",
  "resourceLimits",
  "executionIdentity",
  "mountDenylist",
  "credentialBroker",
] as const satisfies readonly (keyof SandboxPolicyCapabilities | "runScoped")[];

function missingBoundaries(capabilities: SandboxPolicyCapabilities) {
  return STRICT_BOUNDARIES.filter(
    (boundary) => boundary !== "runScoped" && !capabilities[boundary],
  );
}

/** A capability declaration is necessary, but never substitutes for per-run evidence. */
export function provesStrictProfile(capabilities: SandboxPolicyCapabilities): boolean {
  return (
    capabilities.profiles.includes("strict") &&
    capabilities.isolation === "run" &&
    missingBoundaries(capabilities).length === 0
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

async function frozenPolicy(
  context: AdapterContext | undefined,
  resolvePolicy: RunSandboxPolicyResolver,
): Promise<SandboxPolicy | undefined> {
  // Workspace sync, snapshots and admin probes are not a Run's computer access.
  if (!context?.runId) return undefined;
  const policy = await resolvePolicy(context);
  if (!policy)
    throw new SandboxPolicyViolationError(
      "policy_missing",
      `Run ${context.runId} has no frozen sandbox policy`,
    );
  return policy;
}

async function assertComputerPolicy(
  context: AdapterContext,
  policy: SandboxPolicy,
  kind: string | undefined,
): Promise<void> {
  if (kind !== policy.providerKind) {
    // The deployment may route a stored computer to the user's own machine; that host is the
    // explicit weaker profile, never a strict one.
    const hostRouted =
      policy.profile === "standard" && sandboxKindCapabilities(kind).runsOnUserMachine;
    if (!hostRouted)
      throw new SandboxPolicyViolationError(
        "provider_mismatch",
        `Run ${context.runId} froze ${policy.providerKind} but reached ${kind}`,
      );
  }
  if (policy.profile === "strict") {
    const capabilities = sandboxPolicyCapabilities(kind);
    if (!provesStrictProfile(capabilities))
      throw new SandboxPolicyViolationError(
        "profile_unsupported",
        `Provider ${kind} does not prove the strict profile: ${missingBoundaries(capabilities).join(", ") || "run isolation"}`,
      );
    if (capabilities.providerCapabilityVersion !== policy.providerCapabilityVersion)
      throw new SandboxPolicyViolationError(
        "capability_mismatch",
        `Run ${context.runId} froze ${kind} capability version ${policy.providerCapabilityVersion}, but this deployment enforces ${capabilities.providerCapabilityVersion}`,
      );
  }
}

async function assertEvidence(
  provider: SandboxProvider,
  computer: ComputerRef,
  context: AdapterContext,
  policy: SandboxPolicy,
): Promise<void> {
  if (!provider.inspectPolicy)
    throw new SandboxPolicyViolationError(
      "evidence_missing",
      `Provider ${policy.providerKind} cannot inspect this Run's enforcement evidence`,
    );
  let evidence: SandboxPolicyEvidence;
  try {
    evidence = parseSandboxPolicyEvidence(await provider.inspectPolicy(computer, context, policy));
  } catch {
    throw new SandboxPolicyViolationError(
      "evidence_mismatch",
      `Provider ${policy.providerKind} returned invalid enforcement evidence for Run ${context.runId}`,
    );
  }
  const missing = STRICT_BOUNDARIES.filter((boundary) => !evidence.boundaries[boundary]);
  if (
    evidence.runId !== context.runId ||
    evidence.providerKind !== policy.providerKind ||
    evidence.policyDigest !== sandboxPolicyDigest(policy) ||
    evidence.unsupported.length > 0 ||
    missing.length > 0
  )
    throw new SandboxPolicyViolationError(
      "evidence_mismatch",
      `Provider ${policy.providerKind} does not prove every frozen boundary for Run ${context.runId}: ${[...missing, ...evidence.unsupported].join(", ")}`,
    );
}

async function assertPolicy(
  args: unknown[],
  resolvePolicy: RunSandboxPolicyResolver,
  provider: SandboxProvider,
): Promise<void> {
  const context = adapterContext(args);
  const policy = await frozenPolicy(context, resolvePolicy);
  if (!policy || !context) return;
  const target = args[0] as Pick<ComputerRef, "kind"> | { provider: string } | undefined;
  const kind = target && "provider" in target ? target.provider : target?.kind;
  await assertComputerPolicy(context, policy, kind);
  if (policy.profile === "strict" && target)
    await assertEvidence(provider, target as ComputerRef, context, policy);
}

/**
 * Refuses a Run's sandbox operation unless the Run's frozen policy allows it on that provider.
 * Strict operations additionally inspect the actual computer before every use.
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
      if (name === "provision")
        return async (...args: unknown[]) => {
          const context = adapterContext(args);
          const policy = await frozenPolicy(context, resolvePolicy);
          // Provisioning outside a Run keeps the provider's normal routing unchanged.
          if (!policy || !context) return invoke(...args);
          const request = args[0] as { botId?: string };
          const selectedKind =
            (await provider.provisionKind?.(request.botId)) ?? provider.describe().id;
          await assertComputerPolicy(context, policy, selectedKind);
          const computer = (await invoke(...args)) as ComputerRef;
          // Routing can change while the provider provisions; never hand back an unapproved ref.
          await assertComputerPolicy(context, policy, computer?.kind);
          if (policy.profile === "strict")
            await assertEvidence(provider, computer, context, policy);
          return computer;
        };
      if (STREAMING.has(name))
        return (...operationArguments: unknown[]) =>
          (async function* () {
            await assertPolicy(operationArguments, resolvePolicy, provider);
            yield* invoke(...operationArguments) as AsyncIterable<unknown>;
          })();
      return async (...args: unknown[]) => {
        await assertPolicy(args, resolvePolicy, provider);
        return invoke(...args);
      };
    },
  });
  return guarded as SandboxProvider;
}

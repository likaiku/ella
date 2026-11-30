import type { AdapterContext, SandboxPolicy } from "@ella/adapter-kit";
import { SandboxPolicyViolationError } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { readRunSandboxPolicy, runAsSystem } from "@ella/db";

export type RunSandboxPolicyResolver = (
  context: AdapterContext,
) => Promise<SandboxPolicy | undefined>;

export interface RunSandboxEgressState {
  policy: SandboxPolicy;
  threadId: string;
}

/** Frozen policy plus the live terminal check used to release a Run's proxy sockets. */
export function createRunSandboxEgressStateByIdResolver(
  prisma: PrismaClient,
): (runId: string) => Promise<RunSandboxEgressState | undefined> {
  const frozenPolicies = new Map<string, SandboxPolicy>();
  return async (runId) => {
    const cached = frozenPolicies.get(runId);
    const run = await runAsSystem("read a Run's frozen sandbox policy for egress", () =>
      prisma.run.findUnique({
        where: { id: runId },
        select: { status: true, threadId: true, sandboxPolicySnapshot: true },
      }),
    );
    if (!run || run.status === "completed" || run.status === "failed" || run.status === "cancelled")
      return undefined;
    if (cached) return { policy: cached, threadId: run.threadId };
    if (!run.sandboxPolicySnapshot) return undefined;
    const policy = readRunSandboxPolicy(run.sandboxPolicySnapshot, {
      table: "runs",
      column: "sandboxPolicySnapshot",
      id: runId,
    });
    frozenPolicies.set(runId, policy);
    if (frozenPolicies.size > 2048) {
      const oldest = frozenPolicies.keys().next().value;
      if (oldest !== undefined) frozenPolicies.delete(oldest);
    }
    return { policy, threadId: run.threadId };
  };
}

/**
 * Reads only the policy frozen when the Run was created. A missing snapshot refuses computer
 * access; mutable provider settings and a newly resolved standard profile are never substitutes.
 */
export function createRunSandboxPolicyResolver(
  prisma: PrismaClient,
  _fallbackProviderKind: string,
): RunSandboxPolicyResolver {
  const readSnapshot = (value: unknown, id: string) =>
    readRunSandboxPolicy(value, { table: "runs", column: "sandboxPolicySnapshot", id });
  // A frozen policy never changes, so one read per Run per process is enough.
  const frozenPolicies = new Map<string, SandboxPolicy>();
  const remember = (runId: string, policy: SandboxPolicy) => {
    frozenPolicies.set(runId, policy);
    if (frozenPolicies.size > 2048) {
      const oldest = frozenPolicies.keys().next().value;
      if (oldest !== undefined) frozenPolicies.delete(oldest);
    }
    return policy;
  };
  return async (context) => {
    if (!context.runId) return undefined;
    const cached = frozenPolicies.get(context.runId);
    if (cached) return cached;
    const run = await prisma.run.findFirst({
      where: { id: context.runId, spaceId: context.spaceId },
      select: { id: true, sandboxPolicySnapshot: true },
    });
    if (!run)
      throw new SandboxPolicyViolationError(
        "run_not_found",
        `Run ${context.runId} was not found in Space ${context.spaceId}`,
      );
    if (!run.sandboxPolicySnapshot)
      throw new SandboxPolicyViolationError(
        "policy_missing",
        `Run ${run.id} has no frozen sandbox policy`,
      );
    return remember(run.id, readSnapshot(run.sandboxPolicySnapshot, run.id));
  };
}

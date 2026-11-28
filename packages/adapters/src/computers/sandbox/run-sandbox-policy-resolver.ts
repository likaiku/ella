import type { AdapterContext, SandboxPolicy } from "@ella/adapter-kit";
import { SandboxPolicyViolationError } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { Prisma, readRunSandboxPolicy } from "@ella/db";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";

export type RunSandboxPolicyResolver = (
  context: AdapterContext,
) => Promise<SandboxPolicy | undefined>;

/**
 * Reads the policy frozen when the Run was created. A Run that predates the snapshot, or one an
 * internal system created without it, has the weaker standard profile frozen on first use so it
 * can never widen later.
 */
export function createRunSandboxPolicyResolver(
  prisma: PrismaClient,
  fallbackProviderKind: string,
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
      select: {
        id: true,
        sandboxPolicySnapshot: true,
        bot: { select: { computer: { select: { kind: true } } } },
      },
    });
    if (!run)
      throw new SandboxPolicyViolationError(
        "run_not_found",
        `Run ${context.runId} was not found in Space ${context.spaceId}`,
      );
    if (run.sandboxPolicySnapshot)
      return remember(
        run.id,
        readSnapshot(run.sandboxPolicySnapshot, run.id),
      );
    const policy = resolveRunSandboxPolicy({
      providerKind: run.bot.computer?.kind ?? fallbackProviderKind,
    });
    const updated = await prisma.run.updateMany({
      where: { id: run.id, sandboxPolicySnapshot: { equals: Prisma.DbNull } },
      data: { sandboxPolicySnapshot: policy },
    });
    if (updated.count > 0) return remember(run.id, policy);
    const latest = await prisma.run.findUnique({
      where: { id: run.id },
      select: { sandboxPolicySnapshot: true },
    });
    return latest?.sandboxPolicySnapshot
      ? remember(run.id, readSnapshot(latest.sandboxPolicySnapshot, run.id))
      : undefined;
  };
}

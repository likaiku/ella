import type { AdapterContext } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";
import { createRunSandboxPolicyResolver } from "./run-sandbox-policy-resolver.js";

const context: AdapterContext = {
  operationId: "op",
  traceId: "trace",
  spaceId: "space",
  userId: "user",
  runId: "run",
  signal: new AbortController().signal,
};

function fakeClient(run: unknown) {
  return {
    run: {
      findFirst: vi.fn(async () => run),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  } as unknown as PrismaClient;
}

const storedRun = {
  id: "run",
  sandboxPolicySnapshot: null,
  bot: { computer: { kind: "docker" } },
};

describe("createRunSandboxPolicyResolver", () => {
  it("reads the policy frozen when the Run was created", async () => {
    const frozen = resolveRunSandboxPolicy({
      providerKind: "docker",
      capturedAt: new Date(0),
    });
    const prisma = fakeClient({ ...storedRun, sandboxPolicySnapshot: frozen });
    const policy = await createRunSandboxPolicyResolver(prisma, "kubernetes")(context);
    expect(policy).toMatchObject({ profile: "standard", providerKind: "docker" });
    expect(prisma.run.updateMany).not.toHaveBeenCalled();
  });

  it("refuses to manufacture a standard profile when the Run has no snapshot", async () => {
    const prisma = fakeClient(storedRun);
    await expect(
      createRunSandboxPolicyResolver(prisma, "kubernetes")(context),
    ).rejects.toMatchObject({ reason: "policy_missing" });
    expect(prisma.run.updateMany).not.toHaveBeenCalled();
  });

  it("does not use the deployment provider to replace a missing snapshot", async () => {
    const prisma = fakeClient({ ...storedRun, bot: { computer: null } });
    await expect(
      createRunSandboxPolicyResolver(prisma, "kubernetes")(context),
    ).rejects.toMatchObject({ reason: "policy_missing" });
    expect(prisma.run.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a Run outside the caller's Space", async () => {
    const prisma = fakeClient(null);
    await expect(createRunSandboxPolicyResolver(prisma, "docker")(context)).rejects.toMatchObject({
      reason: "run_not_found",
    });
  });

  it("reads a Run's frozen policy once per process", async () => {
    const frozen = resolveRunSandboxPolicy({ providerKind: "docker", capturedAt: new Date(0) });
    const prisma = fakeClient({ ...storedRun, sandboxPolicySnapshot: frozen });
    const resolve = createRunSandboxPolicyResolver(prisma, "docker");
    await resolve(context);
    await resolve(context);
    expect(prisma.run.findFirst).toHaveBeenCalledTimes(1);
  });

  it("ignores operations that do not belong to a Run", async () => {
    const prisma = fakeClient(storedRun);
    await expect(
      createRunSandboxPolicyResolver(prisma, "docker")({ ...context, runId: undefined }),
    ).resolves.toBeUndefined();
    expect(prisma.run.findFirst).not.toHaveBeenCalled();
  });
});

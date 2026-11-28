import type { AdapterContext } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { createRunSandboxPolicyResolver } from "./run-sandbox-policy-resolver.js";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";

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
      findUnique: vi.fn(async () => ({ sandboxPolicySnapshot: null })),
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

  it("freezes the standard profile on first use when no snapshot exists", async () => {
    const prisma = fakeClient(storedRun);
    const policy = await createRunSandboxPolicyResolver(prisma, "kubernetes")(context);
    expect(policy).toMatchObject({ profile: "standard", providerKind: "docker" });
    expect(prisma.run.updateMany).toHaveBeenCalledWith({
      where: { id: "run", sandboxPolicySnapshot: { equals: expect.anything() } },
      data: { sandboxPolicySnapshot: expect.objectContaining({ providerKind: "docker" }) },
    });
  });

  it("uses the deployment provider when the bot has no computer", async () => {
    const prisma = fakeClient({ ...storedRun, bot: { computer: null } });
    const policy = await createRunSandboxPolicyResolver(prisma, "kubernetes")(context);
    expect(policy?.providerKind).toBe("kubernetes");
  });

  it("refuses a Run outside the caller's Space", async () => {
    const prisma = fakeClient(null);
    await expect(createRunSandboxPolicyResolver(prisma, "docker")(context)).rejects.toMatchObject({
      reason: "run_not_found",
    });
  });

  it("returns nothing when the Run was deleted before a policy could be frozen", async () => {
    const prisma = fakeClient(storedRun);
    vi.mocked(prisma.run.updateMany).mockResolvedValue({ count: 0 } as never);
    await expect(
      createRunSandboxPolicyResolver(prisma, "docker")(context),
    ).resolves.toBeUndefined();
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

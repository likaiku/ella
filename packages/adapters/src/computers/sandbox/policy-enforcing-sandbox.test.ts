import type {
  AdapterContext,
  ComputerRef,
  ProcessEvent,
  SandboxPolicyCapabilities,
  SandboxProvider,
} from "@ella/adapter-kit";
import { resolveSandboxPolicy, SandboxPolicyViolationError } from "@ella/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { provesStrictProfile, withSandboxPolicy } from "./policy-enforcing-sandbox.js";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";
import { sandboxPolicyCapabilities } from "./sandbox-kind-capabilities.js";
import { sandboxPolicyDigest } from "./sandbox-policy-evidence.js";

const context: AdapterContext = {
  operationId: "op",
  traceId: "trace",
  spaceId: "space",
  userId: "user",
  runId: "run",
  signal: new AbortController().signal,
};

function fakeSandbox() {
  return {
    execute: vi.fn(async function* (): AsyncIterable<ProcessEvent> {
      yield { type: "exit", code: 0 } as ProcessEvent;
    }),
    writeFile: vi.fn(async () => undefined),
    exportWorkspace: vi.fn(async function* () {
      yield { path: "a.txt", data: new Uint8Array() };
    }),
    describe: vi.fn(() => ({ id: "fake", capabilities: {} })),
  };
}

function standardPolicy() {
  return resolveRunSandboxPolicy({ providerKind: "docker", capturedAt: new Date(0) });
}

async function drain(iterable: AsyncIterable<unknown>) {
  const events: unknown[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

describe("withSandboxPolicy", () => {
  it("runs a command on the provider the Run froze", async () => {
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    const events = await drain(
      guarded.execute({ kind: "docker" } as never, { command: "true" } as never, context),
    );
    expect(events).toEqual([{ type: "exit", code: 0 }]);
    expect(sandbox.execute).toHaveBeenCalled();
  });

  it("refuses a Run with no frozen policy", async () => {
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => undefined),
    );
    await expect(
      drain(guarded.execute({ kind: "docker" } as never, { command: "true" } as never, context)),
    ).rejects.toMatchObject({ reason: "policy_missing" });
    expect(sandbox.execute).not.toHaveBeenCalled();
  });

  it("refuses a computer another provider owns", async () => {
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    await expect(
      drain(
        guarded.execute({ kind: "kubernetes" } as never, { command: "true" } as never, context),
      ),
    ).rejects.toMatchObject({ reason: "provider_mismatch" });
  });

  it("guards writes the same way as commands", async () => {
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => undefined),
    );
    await expect(
      guarded.writeFile(
        { kind: "docker" } as never,
        { path: "a.txt", data: new Uint8Array() } as never,
        context,
      ),
    ).rejects.toBeInstanceOf(SandboxPolicyViolationError);
    expect(sandbox.writeFile).not.toHaveBeenCalled();
  });

  it("guards opaque secret redemption as Run computer access", async () => {
    const redeemSecret = vi.fn(async () => ({ status: 200 }));
    const sandbox = { ...fakeSandbox(), redeemSecret };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => undefined),
    );
    await expect(
      guarded.redeemSecret!({ kind: "docker" } as never, {}, context),
    ).rejects.toMatchObject({ reason: "policy_missing" });
    expect(redeemSecret).not.toHaveBeenCalled();
  });

  it("leaves operations outside a Run alone", async () => {
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => {
        throw new Error("must not resolve");
      }),
    );
    const outside = { ...context, runId: undefined };
    await expect(
      guarded.writeFile({ kind: "docker" } as never, {} as never, outside),
    ).resolves.toBe(undefined);
  });

  it("allows the deployment to route a standard Run to the user's own machine", async () => {
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    await expect(
      drain(guarded.execute({ kind: "desktop" } as never, { command: "true" } as never, context)),
    ).resolves.toEqual([{ type: "exit", code: 0 }]);
  });

  it.each(["setScreenControl", "destroy"] as const)(
    "refuses %s before it reaches another provider",
    async (method) => {
      const operation = vi.fn(async () => undefined);
      const sandbox = { ...fakeSandbox(), [method]: operation };
      const guarded = withSandboxPolicy(
        sandbox as never,
        vi.fn(async () => standardPolicy()),
      );
      await expect(
        Reflect.apply(guarded[method]!, guarded, [
          { kind: "kubernetes" } as ComputerRef,
          ...(method === "setScreenControl" ? [false] : []),
          context,
        ]),
      ).rejects.toMatchObject({ reason: "provider_mismatch" });
      expect(operation).not.toHaveBeenCalled();
    },
  );

  it("preflights the kind the provider's resolver selects", async () => {
    const provision = vi.fn(async () => ({ kind: "kubernetes" }));
    const sandbox = { ...fakeSandbox(), provision, provisionKind: vi.fn(async () => "kubernetes") };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    await expect(
      guarded.provision({ botId: "bot", homePath: "/home" }, context),
    ).rejects.toMatchObject({ reason: "provider_mismatch" });
    expect(provision).not.toHaveBeenCalled();
  });

  it("preflights the described kind when there is no provision resolver", async () => {
    const provision = vi.fn(async () => ({ kind: "kubernetes" }));
    const sandbox = {
      ...fakeSandbox(),
      provision,
      describe: () => ({ id: "kubernetes", capabilities: {} }),
    };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    await expect(
      guarded.provision({ botId: "bot", homePath: "/home" }, context),
    ).rejects.toMatchObject({ reason: "provider_mismatch" });
    expect(provision).not.toHaveBeenCalled();
  });

  it("does not let a strict Run select an unproven host provider", async () => {
    const strict = resolveSandboxPolicy({
      profile: "strict",
      providerKind: "desktop",
      capabilities: {
        contractVersion: 1,
        profiles: ["strict"],
        isolation: "run",
        fileRoots: true,
        networkEgressBoundary: true,
        resourceLimits: true,
        executionIdentity: true,
        mountDenylist: true,
        credentialBroker: true,
        providerCapabilityVersion: 1,
      },
      capturedAt: new Date(0),
    });
    const provision = vi.fn(async () => ({ kind: "desktop" }));
    const provisionKind = vi.fn(async () => "desktop");
    const sandbox = { ...fakeSandbox(), provision, provisionKind };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => strict),
    );
    await expect(
      guarded.provision({ botId: "bot", homePath: "/home" }, context),
    ).rejects.toMatchObject({ reason: "profile_unsupported" });
    expect(provisionKind).toHaveBeenCalledWith("bot");
    expect(provision).not.toHaveBeenCalled();
  });

  it("validates the kind returned after provisioning", async () => {
    const sandbox = {
      ...fakeSandbox(),
      provision: vi.fn(async () => ({ kind: "kubernetes" })),
      provisionKind: vi.fn(async () => "docker"),
    };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    await expect(
      guarded.provision({ botId: "bot", homePath: "/home" }, context),
    ).rejects.toMatchObject({ reason: "provider_mismatch" });
  });

  it("preserves standard host routing before and after provisioning", async () => {
    const computer = { kind: "desktop" } as ComputerRef;
    const provision = vi.fn(async () => computer);
    const sandbox = { ...fakeSandbox(), provision, provisionKind: vi.fn(async () => "desktop") };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    await expect(guarded.provision({ botId: "bot", homePath: "/home" }, context)).resolves.toBe(
      computer,
    );
    expect(provision).toHaveBeenCalledOnce();
  });

  it("leaves machine cleanup outside a Run unchanged", async () => {
    const deleteMachine = vi.fn(async () => undefined);
    const sandbox = { ...fakeSandbox(), deleteMachine };
    const resolvePolicy = vi.fn(async () => standardPolicy());
    const guarded = withSandboxPolicy(sandbox as unknown as SandboxProvider, resolvePolicy);
    const machine = { provider: "kubernetes", machineId: "machine" };
    const signal = new AbortController().signal;
    await expect(guarded.deleteMachine!(machine, signal)).resolves.toBe(undefined);
    expect(deleteMachine).toHaveBeenCalledWith(machine, signal);
    expect(resolvePolicy).not.toHaveBeenCalled();
  });

  it("checks a machine's provider when a caller supplies Run context", async () => {
    const deleteMachine = vi.fn(async () => undefined);
    const sandbox = { ...fakeSandbox(), deleteMachine };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => standardPolicy()),
    );
    // The current cleanup API has no context; retain the provider check for callers that add one.
    await expect(
      Reflect.apply(guarded.deleteMachine!, guarded, [
        { provider: "kubernetes", machineId: "machine" },
        new AbortController().signal,
        context,
      ]),
    ).rejects.toMatchObject({ reason: "provider_mismatch" });
    expect(deleteMachine).not.toHaveBeenCalled();
  });

  it("refuses strict access when the provider cannot inspect per-run evidence", async () => {
    const capabilities: SandboxPolicyCapabilities = {
      contractVersion: 1,
      profiles: ["standard", "strict"],
      isolation: "run",
      fileRoots: true,
      networkEgressBoundary: true,
      resourceLimits: true,
      executionIdentity: true,
      mountDenylist: true,
      credentialBroker: true,
      providerCapabilityVersion: 2,
    };
    const strict = resolveSandboxPolicy({
      profile: "strict",
      providerKind: "docker",
      capabilities,
      capturedAt: new Date(0),
    });
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => strict),
    );
    await expect(
      drain(guarded.execute({ kind: "docker" } as never, { command: "true" } as never, context)),
    ).rejects.toMatchObject({ reason: "evidence_missing" });
    expect(sandbox.execute).not.toHaveBeenCalled();
  });

  it("allows strict access only with complete matching per-run evidence", async () => {
    const strict = resolveRunSandboxPolicy({
      providerKind: "docker",
      profile: "strict",
      capturedAt: new Date(0),
    });
    const sandbox = {
      ...fakeSandbox(),
      inspectPolicy: vi.fn(async () => ({
        runId: context.runId,
        providerKind: "docker",
        policyDigest: sandboxPolicyDigest(strict),
        boundaries: {
          runScoped: true,
          fileRoots: true,
          networkEgressBoundary: true,
          resourceLimits: true,
          executionIdentity: true,
          mountDenylist: true,
          credentialBroker: true,
        },
        unsupported: [],
        observed: {},
      })),
    };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => strict),
    );
    await expect(
      drain(guarded.execute({ kind: "docker" } as never, { command: "true" } as never, context)),
    ).resolves.toEqual([{ type: "exit", code: 0 }]);
    expect(sandbox.inspectPolicy).toHaveBeenCalledOnce();
  });

  it("refuses strict access when inspected evidence belongs to another Run", async () => {
    const capabilities: SandboxPolicyCapabilities = {
      contractVersion: 1,
      profiles: ["standard", "strict"],
      isolation: "run",
      fileRoots: true,
      networkEgressBoundary: true,
      resourceLimits: true,
      executionIdentity: true,
      mountDenylist: true,
      credentialBroker: true,
      providerCapabilityVersion: 2,
    };
    const strict = resolveSandboxPolicy({
      profile: "strict",
      providerKind: "docker",
      capabilities,
      capturedAt: new Date(0),
    });
    const sandbox = {
      ...fakeSandbox(),
      inspectPolicy: vi.fn(async () => ({
        runId: "another-run",
        providerKind: "docker",
        policyDigest: "wrong",
        boundaries: {},
        unsupported: [],
      })),
    };
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => strict),
    );
    await expect(
      drain(guarded.execute({ kind: "docker" } as never, { command: "true" } as never, context)),
    ).rejects.toMatchObject({ reason: "evidence_mismatch" });
    expect(sandbox.execute).not.toHaveBeenCalled();
  });

  it("refuses a strict snapshot frozen under a different capability version", async () => {
    const capabilities: SandboxPolicyCapabilities = {
      contractVersion: 1,
      profiles: ["standard", "strict"],
      isolation: "run",
      fileRoots: true,
      networkEgressBoundary: true,
      resourceLimits: true,
      executionIdentity: true,
      mountDenylist: true,
      credentialBroker: true,
      providerCapabilityVersion: 1,
    };
    const strict = resolveSandboxPolicy({
      profile: "strict",
      providerKind: "docker",
      capabilities,
      capturedAt: new Date(0),
    });
    const sandbox = fakeSandbox();
    const guarded = withSandboxPolicy(
      sandbox as never,
      vi.fn(async () => strict),
    );
    await expect(
      drain(guarded.execute({ kind: "docker" } as never, { command: "true" } as never, context)),
    ).rejects.toMatchObject({ reason: "capability_mismatch" });
  });
});

describe("provesStrictProfile", () => {
  it.each(["desktop", "kubernetes", "incus", "local-vm", "fake"])(
    "keeps %s out of the strict profile until every boundary is proven",
    (kind) => {
      expect(provesStrictProfile(sandboxPolicyCapabilities(kind))).toBe(false);
    },
  );

  it("accepts Docker's declared strict profile", () => {
    expect(provesStrictProfile(sandboxPolicyCapabilities("docker"))).toBe(true);
  });

  const proven: SandboxPolicyCapabilities = {
    contractVersion: 1,
    profiles: ["standard", "strict"],
    isolation: "run",
    fileRoots: true,
    networkEgressBoundary: true,
    resourceLimits: true,
    executionIdentity: true,
    mountDenylist: true,
    credentialBroker: true,
    providerCapabilityVersion: 1,
  };

  it("accepts a run-scoped computer that proves every boundary", () => {
    expect(provesStrictProfile(proven)).toBe(true);
  });

  it.each([
    "networkEgressBoundary",
    "fileRoots",
    "resourceLimits",
    "executionIdentity",
    "mountDenylist",
    "credentialBroker",
  ] as const)("rejects a provider that cannot prove %s", (boundary) => {
    expect(provesStrictProfile({ ...proven, [boundary]: false })).toBe(false);
  });

  it("rejects a persistent Team Computer", () => {
    expect(provesStrictProfile({ ...proven, isolation: "persistent" })).toBe(false);
  });

  it("rejects a provider that does not offer the strict profile", () => {
    expect(provesStrictProfile({ ...proven, profiles: ["standard"] })).toBe(false);
  });
});

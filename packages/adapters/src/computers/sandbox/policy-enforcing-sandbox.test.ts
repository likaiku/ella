import type { AdapterContext, ProcessEvent, SandboxPolicyCapabilities } from "@ella/adapter-kit";
import { resolveSandboxPolicy, SandboxPolicyViolationError } from "@ella/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { provesStrictProfile, withSandboxPolicy } from "./policy-enforcing-sandbox.js";
import { resolveRunSandboxPolicy } from "./run-sandbox-policy.js";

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

  it("refuses a strict snapshot no provider proves", async () => {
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
    ).rejects.toMatchObject({ reason: "profile_unsupported" });
  });
});

describe("provesStrictProfile", () => {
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

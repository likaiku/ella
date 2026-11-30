import type { AdapterContext, SandboxPolicy } from "@ella/adapter-kit";
import { resolveSandboxPolicy } from "@ella/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { kubernetesComputer } from "./kubernetes-computer.js";
import { providerFor, readyPod } from "./kubernetes-sandbox.test-support.js";

const context: AdapterContext = {
  operationId: "operation",
  traceId: "trace",
  spaceId: "space",
  userId: "user",
  runId: "run-1",
  signal: new AbortController().signal,
};
const policy = {
  profile: "strict",
  providerKind: "kubernetes",
} as SandboxPolicy;

describe("Kubernetes sandbox policy", () => {
  it("declares only the standard profile and rejects strict policy resolution", () => {
    expect(kubernetesComputer.capabilities.sandboxPolicy).toEqual({
      contractVersion: 1,
      profiles: ["standard"],
      isolation: "run",
      fileRoots: false,
      networkEgressBoundary: false,
      resourceLimits: false,
      executionIdentity: false,
      mountDenylist: false,
      credentialBroker: false,
      providerCapabilityVersion: 1,
    });
    expect(() =>
      resolveSandboxPolicy({
        profile: "strict",
        providerKind: "kubernetes",
        capabilities: kubernetesComputer.capabilities.sandboxPolicy,
      }),
    ).toThrow(/strict.*not supported/i);
  });

  it("refuses strict provisioning before making Kubernetes API calls", async () => {
    const readNamespacedPod = vi.fn();
    const createNamespacedPod = vi.fn();
    const provider = providerFor({ readNamespacedPod, createNamespacedPod }, vi.fn(), {
      resolvePolicy: async () => policy,
    });

    await expect(
      provider.provision({ botId: "bot-a", homePath: "/unused" }, context),
    ).rejects.toThrow(/strict.*not supported/i);
    expect(readNamespacedPod).not.toHaveBeenCalled();
    expect(createNamespacedPod).not.toHaveBeenCalled();
  });

  it("reports every strict boundary as unproven without executing a probe", async () => {
    const exec = vi.fn();
    const provider = providerFor({}, exec);
    const evidence = await provider.inspectPolicy(
      { id: "pod", providerRef: "pod", botId: "bot-a", kind: "kubernetes" },
      context,
      policy,
    );

    expect(evidence).toMatchObject({
      providerKind: "kubernetes",
      boundaries: {
        runScoped: false,
        fileRoots: false,
        networkEgressBoundary: false,
        resourceLimits: false,
        executionIdentity: false,
        mountDenylist: false,
        credentialBroker: false,
      },
      unsupported: [
        "runScoped",
        "fileRoots",
        "networkEgressBoundary",
        "resourceLimits",
        "executionIdentity",
        "mountDenylist",
        "credentialBroker",
      ],
      observed: { phase: "Running", owner: "bot-a", networkPolicy: "unproven" },
    });
    expect(exec).not.toHaveBeenCalled();
  });

  it("rejects evidence without the run id required by its contract", async () => {
    const provider = providerFor({ readNamespacedPod: vi.fn().mockResolvedValue(readyPod) });
    await expect(
      provider.inspectPolicy(
        { id: "pod", providerRef: "pod", botId: "bot-a", kind: "kubernetes" },
        { ...context, runId: undefined },
        policy,
      ),
    ).rejects.toThrow(/requires a run id/i);
  });
});

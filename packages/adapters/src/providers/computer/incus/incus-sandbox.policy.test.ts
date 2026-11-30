import type { AdapterContext, SandboxPolicy } from "@ella/adapter-kit";
import { resolveSandboxPolicy, SandboxPolicySchema } from "@ella/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { incusComputer } from "./incus-computer.js";
import { FakeIncus, providerFor, running } from "./incus-sandbox.test-support.js";

const context: AdapterContext = {
  operationId: "operation",
  traceId: "trace",
  spaceId: "space",
  userId: "user",
  runId: "run-1",
  signal: new AbortController().signal,
};
const policy: SandboxPolicy = SandboxPolicySchema.parse({
  policyVersion: 1,
  profile: "strict",
  providerKind: "incus",
  providerCapabilityVersion: 1,
  isolation: "run",
  files: { roots: [{ path: "workspace", access: "write" }], denyOutsideRoots: true },
  network: { default: "deny", allowedTargets: [] },
  resources: { cpuCount: 2, memoryMb: 2048, diskMb: 8192, pids: 512 },
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock"],
  credentials: { mode: "broker" },
  capturedAt: "2026-01-01T00:00:00.000Z",
});

describe("Incus sandbox policy", () => {
  it("does not declare strict support it cannot prove", () => {
    expect(incusComputer.capabilities.sandboxPolicy).toMatchObject({
      profiles: ["standard"],
      isolation: "persistent",
      networkEgressBoundary: false,
      resourceLimits: false,
      credentialBroker: false,
    });
    expect(() =>
      resolveSandboxPolicy({
        profile: "strict",
        providerKind: "incus",
        capabilities: incusComputer.capabilities.sandboxPolicy,
      }),
    ).toThrow(/strict.*not supported/i);
  });

  it("refuses strict provisioning before making Incus API calls", async () => {
    const fake = new FakeIncus();
    const request = vi.spyOn(fake, "request");
    const provider = providerFor(fake, { resolvePolicy: async () => policy });

    await expect(
      provider.provision({ botId: "bot-a", homePath: "/unused" }, context),
    ).rejects.toThrow(/strict.*not supported/i);
    expect(request).not.toHaveBeenCalled();
  });

  it("wires the Run policy resolver through the provider factory", async () => {
    const provider = await incusComputer.create({
      incusUrl: "https://incus.example.test:8443",
      incusClientCert: "certificate",
      incusClientKey: "key",
      resolvePolicy: async () => policy,
    });
    await expect(
      provider.provision({ botId: "bot-a", homePath: "/unused" }, context),
    ).rejects.toThrow(/strict.*not supported/i);
  });

  it("rejects evidence without the run id required by its contract", async () => {
    const fake = new FakeIncus();
    fake.instances.set("instance", running());
    await expect(
      providerFor(fake).inspectPolicy(
        { id: "instance", providerRef: "instance", botId: "bot-a", kind: "incus" },
        { ...context, runId: undefined },
        policy,
      ),
    ).rejects.toThrow(/requires a run id/i);
  });

  it("reports inspected instance settings without claiming strict boundaries", async () => {
    const fake = new FakeIncus();
    fake.instances.set("instance", running());
    const provider = providerFor(fake);
    await expect(
      provider.inspectPolicy(
        { id: "instance", providerRef: "instance", botId: "bot-a", kind: "incus" },
        context,
        policy,
      ),
    ).resolves.toMatchObject({
      providerKind: "incus",
      policyDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      boundaries: {
        runScoped: false,
        fileRoots: false,
        networkEgressBoundary: false,
        resourceLimits: false,
        executionIdentity: false,
        mountDenylist: false,
        credentialBroker: false,
      },
      unsupported: expect.arrayContaining([
        "runScoped",
        "fileRoots",
        "networkEgressBoundary",
        "resourceLimits",
        "executionIdentity",
        "mountDenylist",
        "credentialBroker",
      ]),
    });
  });
});

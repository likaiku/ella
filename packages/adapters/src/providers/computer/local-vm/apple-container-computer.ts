import { DEFAULT_COMPUTER_SCREEN } from "@ella/core";
import type { ComputerProviderDefinition } from "../../../computers/computer-provider-descriptor.js";

export const appleContainerComputer: ComputerProviderDefinition = {
  capabilities: {
    terminal: true,
    inPlaceUpdate: true,
    nativeShell: false,
    runsOnUserMachine: false,
    screen: DEFAULT_COMPUTER_SCREEN,
    serverHomeMount: "never",
    serverOwnsStoredTeamHome: true,
    storedHomeIsBackup: false,
    sandboxPolicy: {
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
    },
  },
  env: {
    localVmCli: { name: "LOCAL_VM_CLI" },
    localVmComputerImage: { name: "LOCAL_VM_COMPUTER_IMAGE" },
    localVmCpus: { name: "LOCAL_VM_CPUS" },
    localVmMemory: { name: "LOCAL_VM_MEMORY" },
  },
  async create(opts) {
    const { AppleContainerSandboxProvider } = await import("./apple-container-sandbox.js");
    return new AppleContainerSandboxProvider({
      cli: opts.localVmCli,
      computerImage: opts.localVmComputerImage,
      cpus: opts.localVmCpus,
      memory: opts.localVmMemory,
      resolvePolicy: opts.resolvePolicy,
    });
  },
};

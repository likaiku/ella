import type * as NodeCrypto from "node:crypto";
import type * as NodeFsPromises from "node:fs/promises";
import path from "node:path";
import { deferred } from "@ella/core/test-async";
import type Docker from "dockerode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPUTER_IMAGE,
  computerNetworkNameFor,
  computerNetworkOwnerFor,
  containerNameFor,
} from "./computer-spec.js";
import { inspectStrictEnforcement, parseStrictPolicy } from "./strict-policy.js";

const mocks = vi.hoisted(() => ({
  version: vi.fn(),
  getImage: vi.fn(),
  getContainer: vi.fn(),
  listContainers: vi.fn(),
  createContainer: vi.fn(),
  createNetwork: vi.fn(),
  getNetwork: vi.fn(),
  listNetworks: vi.fn(),
}));

const testCa = vi.hoisted(
  () => "-----BEGIN CERTIFICATE-----\ntestonlyca\n-----END CERTIFICATE-----\n",
);

vi.mock("dockerode", () => ({
  default: class {
    version = mocks.version;
    getImage = mocks.getImage;
    getContainer = mocks.getContainer;
    listContainers = mocks.listContainers;
    createContainer = mocks.createContainer;
    createNetwork = mocks.createNetwork;
    getNetwork = mocks.getNetwork;
    listNetworks = mocks.listNetworks;
  },
}));
vi.mock("node:crypto", async (original) => ({
  ...(await original<typeof NodeCrypto>()),
  X509Certificate: class {
    ca = true;
    validFrom = "2000-01-01T00:00:00Z";
    validTo = "2100-01-01T00:00:00Z";
  },
}));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof NodeFsPromises>()),
  mkdir: vi.fn(),
}));

const botId = "bot";
const spaceId = "space";
const runId = "run-1";
const dataDir = "/tmp/ella-strict-network-test";
const normalName = "ella-computer-bot-9d74932bdb6f21dc7ab21d6fc5260f47";
const strictName = `${normalName}-strict`;
const owner = "install-owner";
const supervisorId = "supervisor-id";
const token = "strict-network-test-supervisor-token";

const policy = {
  policyVersion: 1,
  profile: "strict",
  providerKind: "docker",
  providerCapabilityVersion: 2,
  isolation: "run",
  files: {
    roots: [
      { path: "workspace", access: "write" },
      { path: "home", access: "read" },
    ],
    denyOutsideRoots: true,
  },
  network: { default: "deny", allowedTargets: [] },
  resources: { cpuCount: 2, memoryMb: 2048, diskMb: 8192, pids: 512 },
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock", "/proc/sys", "/sys"],
  credentials: { mode: "broker" },
  capturedAt: "2026-11-28T00:00:00.000Z",
};

function missingNetwork() {
  return Object.assign(new Error("no such network"), { statusCode: 404 });
}

function labels(overrides: Record<string, string> = {}) {
  return {
    "ella.computerOwner": owner,
    "ella.botId": botId,
    "ella.strict": "true",
    ...overrides,
  };
}

function networkFixture(initial?: {
  Labels?: Record<string, string>;
  Internal?: boolean;
  Containers?: Record<string, Docker.NetworkContainer>;
}) {
  const state: { info?: Docker.NetworkInspectInfo } = {};
  const set = (info: Docker.NetworkInspectInfo | undefined) => {
    state.info = info;
  };
  if (initial) {
    set({
      Id: "network-id",
      Name: strictName,
      Driver: "bridge",
      Internal: initial.Internal ?? true,
      Labels: initial.Labels ?? labels(),
      Containers: initial.Containers ?? {},
    } as Docker.NetworkInspectInfo);
  }
  const network = {
    inspect: vi.fn(async () => {
      if (!state.info) throw missingNetwork();
      return state.info;
    }),
    connect: vi.fn(async ({ Container }: { Container: string }) => {
      if (!state.info) throw missingNetwork();
      state.info.Containers = {
        ...state.info.Containers,
        [Container]: {} as Docker.NetworkContainer,
      };
    }),
    disconnect: vi.fn(async ({ Container }: { Container: string }) => {
      if (!state.info) throw missingNetwork();
      const containers = { ...state.info.Containers };
      delete containers[Container];
      state.info.Containers = containers;
    }),
    remove: vi.fn(async () => {
      if (!state.info) throw missingNetwork();
      if (Object.keys(state.info.Containers ?? {}).length)
        throw new Error("network has active endpoints");
      set(undefined);
    }),
  };
  return {
    network,
    state,
    set,
    create(options: { Name: string; Internal?: boolean; Labels?: Record<string, string> }) {
      set({
        Id: "network-id",
        Name: options.Name,
        Driver: "bridge",
        Internal: options.Internal,
        Labels: options.Labels,
        Containers: {},
      } as Docker.NetworkInspectInfo);
    },
    detach(id: string) {
      if (!state.info) return;
      const containers = { ...state.info.Containers };
      delete containers[id];
      state.info.Containers = containers;
    },
  };
}

function supervisorFixture() {
  return {
    id: supervisorId,
    inspect: vi.fn().mockResolvedValue({
      Id: supervisorId,
      Name: "/supervisor",
      Config: { Labels: { "com.docker.compose.project": "example" } },
      Mounts: [
        {
          Type: "volume",
          Name: "example-data",
          Source: "/var/lib/docker/volumes/example-data/_data",
          Destination: dataDir,
        },
      ],
    }),
  };
}

function existingComputerFixture() {
  return {
    id: "existing-computer",
    inspect: vi.fn().mockResolvedValue({
      Id: "existing-computer",
      Config: {
        Image: COMPUTER_IMAGE,
        Labels: {
          "ella.managed": "true",
          "ella.botId": botId,
          "ella.spaceId": spaceId,
          "ella.strictPolicy": JSON.stringify(policy),
          "ella.runId": "prior-run",
        },
      },
      HostConfig: { NetworkMode: strictName },
      State: { Running: true },
      NetworkSettings: { Networks: { [strictName]: {} } },
    }),
    remove: vi.fn().mockResolvedValue(undefined),
  };
}

function routeFixture(
  configureCreated?: (
    computer: ReturnType<typeof createdComputerFixture>,
    network: ReturnType<typeof networkFixture>,
  ) => void | Promise<void>,
) {
  const supervisor = supervisorFixture();
  const installOwner = computerNetworkOwnerFor(dataDir, {
    Mounts: [
      {
        Type: "volume",
        Name: "example-data",
        Source: "/var/lib/docker/volumes/example-data/_data",
        Destination: dataDir,
      },
    ],
  } as Docker.ContainerInspectInfo);
  const network = networkFixture({
    Labels: labels({ "ella.computerOwner": installOwner }),
    Containers: { [supervisorId]: {} as Docker.NetworkContainer },
  });
  const existing = existingComputerFixture();
  existing.remove.mockImplementation(async () => network.detach(existing.id));
  let created: ReturnType<typeof createdComputerFixture> | undefined;
  mocks.getContainer.mockImplementation((id: string) => {
    if (id === "supervisor" || id === supervisorId) return supervisor;
    if (id === existing.id || (id === containerNameFor(botId) && !created)) return existing;
    if (id === created?.id || id === containerNameFor(botId)) return created;
    return { inspect: vi.fn().mockRejectedValue(missingNetwork()) };
  });
  mocks.listContainers.mockImplementation(
    async ({ filters }: { filters?: { label?: string[]; network?: string[] } }) => {
      if (filters?.label?.includes("com.docker.compose.service=web")) return [{ Id: "web-id" }];
      if (filters?.network) {
        return Object.keys(network.state.info?.Containers ?? {}).map((Id) => ({ Id }));
      }
      if (filters?.label?.includes(`ella.botId=${botId}`)) return [{ Id: existing.id }];
      return [];
    },
  );
  mocks.getImage.mockReturnValue({ inspect: vi.fn().mockResolvedValue({ Id: COMPUTER_IMAGE }) });
  mocks.createNetwork.mockImplementation(async (options: Parameters<typeof network.create>[0]) => {
    network.create(options);
    return network.network;
  });
  mocks.getNetwork.mockReturnValue(network.network);
  mocks.createContainer.mockImplementation(async (options: Docker.ContainerCreateOptions) => {
    created = createdComputerFixture(options, network);
    await configureCreated?.(created, network);
    return created;
  });
  return {
    network,
    existing,
    supervisor,
    get created() {
      return created;
    },
  };
}

function createdComputerFixture(
  options: Docker.ContainerCreateOptions,
  network: ReturnType<typeof networkFixture>,
) {
  const id = "created-computer";
  const mounts = (options.HostConfig?.Mounts ?? []).map((mount) => ({
    ...mount,
    RW: mount.ReadOnly !== true,
  }));
  return {
    id,
    inspect: vi.fn().mockResolvedValue({
      Id: id,
      Config: {
        Image: options.Image,
        User: options.User,
        Env: options.Env,
        Labels: options.Labels,
        WorkingDir: options.WorkingDir,
      },
      HostConfig: { ...options.HostConfig, Mounts: mounts },
      State: { Running: true },
      NetworkSettings: { Networks: { [strictName]: { NetworkID: "network-id" } } },
    }),
    start: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn(async () => network.detach(id)),
  };
}

async function provision() {
  const { supervisorApp } = await import("./routes.js");
  return supervisorApp.request("/computers", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-ella-bot-id": botId,
      "x-ella-space-id": spaceId,
    },
    body: JSON.stringify({
      botId,
      spaceId,
      homePath: path.join(dataDir, "homes", botId),
      policy,
      runId,
      egressProxyUrl: `http://supervisor:7092/?run=${runId}&token=opaque`,
      egressCaCertificate: testCa,
    }),
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv("HOSTNAME", "supervisor");
  vi.stubEnv("DATA_DIR", dataDir);
  vi.stubEnv("SANDBOX_SCREEN_NETWORK", "isolated");
  vi.stubEnv("SANDBOX_COMPUTER_EGRESS", "open");
  vi.stubEnv("SANDBOX_SUPERVISOR_TOKEN", token);
  mocks.version.mockResolvedValue({ ApiVersion: "1.48" });
  mocks.listContainers.mockResolvedValue([]);
  mocks.listNetworks.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("strict network ownership", () => {
  it.each([
    ["owner", labels({ "ella.computerOwner": "another-install" })],
    ["bot", labels({ "ella.botId": "another-bot" })],
    ["strict", labels({ "ella.strict": "false" })],
    ["missing strict", { "ella.computerOwner": owner, "ella.botId": botId }],
  ])("rejects a mismatched %s label before reuse or removal", async (_name, networkLabels) => {
    const fixture = networkFixture({
      Labels: networkLabels,
      Internal: true,
      Containers: { [supervisorId]: {} as Docker.NetworkContainer },
    });
    mocks.getNetwork.mockReturnValue(fixture.network);
    mocks.createNetwork.mockImplementation(
      async (options: Parameters<typeof fixture.create>[0]) => {
        fixture.create(options);
      },
    );
    const { ensureStrictBotNetwork } = await import("./networks.js");

    await expect(
      ensureStrictBotNetwork(botId, owner, { Id: supervisorId } as Docker.ContainerInspectInfo),
    ).rejects.toThrow();
    expect(fixture.network.remove).not.toHaveBeenCalled();
    expect(fixture.network.connect).not.toHaveBeenCalled();
    expect(mocks.createNetwork).not.toHaveBeenCalled();
  });

  it("replaces an owned non-internal network only after its own endpoints are detached", async () => {
    const fixture = networkFixture({
      Internal: false,
      Containers: {
        [supervisorId]: {} as Docker.NetworkContainer,
        "bot-computer": {} as Docker.NetworkContainer,
      },
    });
    mocks.getNetwork.mockReturnValue(fixture.network);
    mocks.getContainer.mockImplementation((id: string) => ({
      inspect: vi.fn().mockResolvedValue({
        Id: id,
        Config: { Labels: { "ella.managed": "true", "ella.botId": botId } },
      }),
    }));
    mocks.listContainers.mockResolvedValue([{ Id: supervisorId }, { Id: "bot-computer" }]);
    mocks.createNetwork.mockImplementation(
      async (options: Parameters<typeof fixture.create>[0]) => {
        fixture.create(options);
      },
    );
    const { ensureStrictBotNetwork } = await import("./networks.js");

    const result = await ensureStrictBotNetwork(botId, owner, {
      Id: supervisorId,
    } as Docker.ContainerInspectInfo).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(mocks.listContainers).toHaveBeenCalledWith({
      all: true,
      filters: { network: [strictName] },
    });
    expect(fixture.network.disconnect.mock.calls).toEqual([
      [{ Container: supervisorId, abortSignal: expect.any(AbortSignal) }],
      [{ Container: "bot-computer", abortSignal: expect.any(AbortSignal) }],
    ]);
    expect(fixture.network.remove).toHaveBeenCalledOnce();
    expect(result).toBeUndefined();
    expect(mocks.createNetwork).toHaveBeenCalledOnce();
    expect(fixture.state.info).toMatchObject({ Internal: true, Labels: labels() });
  });
});

describe("strict network startup reclaim", () => {
  it("reclaims an orphan with only the supervisor, but keeps used and foreign networks", async () => {
    const supervisor = supervisorFixture();
    const runtime = await supervisor.inspect();
    const installOwner = computerNetworkOwnerFor(dataDir, runtime);
    const own = (id: string) => labels({ "ella.botId": id, "ella.computerOwner": installOwner });
    const orphanBot = "orphan";
    const usedBot = "used";
    const orphanName = `${computerNetworkNameFor(orphanBot)}-strict`;
    const usedName = `${computerNetworkNameFor(usedBot)}-strict`;
    const normal = networkFixture();
    const orphan = networkFixture({
      Labels: own(orphanBot),
      Containers: { [supervisorId]: {} as Docker.NetworkContainer },
    });
    const used = networkFixture({
      Labels: own(usedBot),
      Containers: {
        [supervisorId]: {} as Docker.NetworkContainer,
        "running-computer": {} as Docker.NetworkContainer,
      },
    });
    const foreign = networkFixture({
      Labels: own("foreign-bot"),
      Containers: { [supervisorId]: {} as Docker.NetworkContainer },
    });
    foreign.state.info!.Labels = { ...foreign.state.info!.Labels, "ella.computerOwner": "foreign" };
    const mislabeled = networkFixture({
      Labels: own(orphanBot),
      Containers: { [supervisorId]: {} as Docker.NetworkContainer },
    });
    mislabeled.state.info!.Labels = { ...mislabeled.state.info!.Labels, "ella.botId": "other" };
    const networks = { normal: normal, orphan, used, foreign, mislabeled };
    mocks.getContainer.mockImplementation((id: string) =>
      id === "supervisor" ? supervisor : { inspect: vi.fn().mockRejectedValue(missingNetwork()) },
    );
    mocks.getNetwork.mockImplementation((name: string) => {
      if (name === orphanName) return orphan.network;
      if (name === usedName) return used.network;
      if (name === `${computerNetworkNameFor("foreign-bot")}-strict`) return foreign.network;
      if (name === `${computerNetworkNameFor("other")}-strict`) return mislabeled.network;
      return normal.network;
    });
    mocks.listNetworks.mockResolvedValue([
      { Name: computerNetworkNameFor(orphanBot), Labels: { "ella.botId": orphanBot } },
      { Name: orphanName, Labels: own(orphanBot) },
      { Name: usedName, Labels: own(usedBot) },
      {
        Name: `${computerNetworkNameFor("foreign-bot")}-strict`,
        Labels: { ...own("foreign-bot"), "ella.computerOwner": "foreign" },
      },
      { Name: `${computerNetworkNameFor("other")}-strict`, Labels: own(orphanBot) },
    ]);
    mocks.listContainers.mockImplementation(
      async ({ filters }: { filters?: { label?: string[]; network?: string[] } }) => {
        if (filters?.label?.includes("com.docker.compose.service=web")) return [{ Id: "web-id" }];
        if (filters?.network?.[0] === orphanName) return [{ Id: supervisorId }, { Id: "web-id" }];
        if (filters?.network?.[0] === usedName)
          return [{ Id: supervisorId }, { Id: "running-computer" }];
        return [];
      },
    );
    const { reclaimIdleComputerNetworks } = await import("./networks.js");

    await reclaimIdleComputerNetworks();

    expect(orphan.network.disconnect).toHaveBeenCalledWith({ Container: supervisorId });
    expect(orphan.network.remove).toHaveBeenCalledOnce();
    expect(used.network.disconnect).not.toHaveBeenCalled();
    expect(used.network.remove).not.toHaveBeenCalled();
    expect(foreign.network.remove).not.toHaveBeenCalled();
    expect(mislabeled.network.remove).not.toHaveBeenCalled();
    expect(normal.network.remove).toHaveBeenCalledOnce();
    expect(networks.orphan.state.info).toBeUndefined();
  });
});

describe("strict network shutdown", () => {
  it("removes an owned strict network and its supervisor endpoint when deleting a bot", async () => {
    const supervisor = supervisorFixture();
    const runtime = await supervisor.inspect();
    const installOwner = computerNetworkOwnerFor(dataDir, runtime);
    const network = networkFixture({
      Labels: labels({ "ella.computerOwner": installOwner }),
      Containers: { [supervisorId]: {} as Docker.NetworkContainer },
    });
    mocks.getContainer.mockImplementation((id: string) =>
      id === "supervisor" || id === supervisorId
        ? supervisor
        : { inspect: vi.fn().mockRejectedValue(missingNetwork()) },
    );
    mocks.getNetwork.mockReturnValue(network.network);
    mocks.listContainers.mockResolvedValue([{ Id: supervisorId }]);
    const { removeBotNetwork } = await import("./networks.js");

    await removeBotNetwork(botId);

    expect(network.network.disconnect).toHaveBeenCalledWith({
      Container: supervisorId,
      abortSignal: expect.any(AbortSignal),
    });
    expect(network.network.remove).toHaveBeenCalledOnce();
    expect(network.state.info).toBeUndefined();
  });

  it("keeps another install's same-name strict network when deleting a bot", async () => {
    const network = networkFixture({
      Labels: labels({ "ella.computerOwner": "another-install" }),
    });
    const normal = networkFixture();
    mocks.getContainer.mockReturnValue(supervisorFixture());
    mocks.getNetwork.mockImplementation((name: string) =>
      name === strictName ? network.network : normal.network,
    );
    mocks.listContainers.mockResolvedValue([]);
    const { removeBotNetwork } = await import("./networks.js");

    await removeBotNetwork(botId);

    expect(network.network.disconnect).not.toHaveBeenCalled();
    expect(network.network.remove).not.toHaveBeenCalled();
  });

  it("reclaims the strict network, not a same-name normal network, when its computer stops", async () => {
    const supervisor = supervisorFixture();
    const runtime = await supervisor.inspect();
    const installOwner = computerNetworkOwnerFor(dataDir, runtime);
    const normal = networkFixture();
    const strict = networkFixture({
      Labels: labels({ "ella.computerOwner": installOwner }),
      Containers: { [supervisorId]: {} as Docker.NetworkContainer },
    });
    const computer = existingComputerFixture();
    computer.inspect.mockResolvedValue({
      ...(await computer.inspect()),
      State: { Running: false },
    });
    mocks.getContainer.mockImplementation((id: string) =>
      id === "supervisor" || id === supervisorId ? supervisor : computer,
    );
    mocks.getNetwork.mockImplementation((name: string) =>
      name === strictName ? strict.network : normal.network,
    );
    mocks.listContainers.mockResolvedValue([{ Id: supervisorId }]);
    const { reclaimComputerNetwork } = await import("./networks.js");

    await reclaimComputerNetwork(computer as unknown as Docker.Container, botId);

    expect(mocks.getNetwork).toHaveBeenCalledWith(strictName);
    expect(mocks.getNetwork).not.toHaveBeenCalledWith(normalName);
    expect(strict.network.remove).toHaveBeenCalledOnce();
    expect(normal.network.remove).not.toHaveBeenCalled();
  });
});

describe("strict provision rollback", () => {
  it("provisions and verifies a strict computer without reclaiming its live network", async () => {
    let evidence: ReturnType<typeof inspectStrictEnforcement> | undefined;
    let inspected: Docker.ContainerInspectInfo | undefined;
    const fixture = routeFixture(async (computer) => {
      const created = await computer.inspect();
      inspected = created;
      evidence = inspectStrictEnforcement(created, parseStrictPolicy(policy), true, runId);
    });

    const response = await provision();

    expect(inspected?.HostConfig.Mounts).toEqual([
      expect.objectContaining({
        Type: "bind",
        Target: "/tmp/ella-secret-broker.sock",
        RW: false,
      }),
    ]);
    expect(inspected?.Config.Env).toContain(`ELLA_EGRESS_CA_CERTIFICATE=${testCa}`);
    expect(inspected?.Config.Env).not.toContain("ELLA_EGRESS_CA_CERTIFICATE=opaque");
    expect(evidence).toMatchObject({
      internalNetwork: true,
      networkExclusive: true,
      hostNamespacesDenied: true,
      devicesDenied: true,
      runId,
      fileRoots: true,
      credentialBroker: true,
      proxyEnforced: true,
      readOnlyRootfs: true,
      forbiddenMountsAbsent: true,
      homeIsTmpfs: true,
      noNewPrivileges: true,
      capabilitiesDropped: true,
      uid: "1000",
      gid: "1000",
      cpuCount: 2,
      memoryMb: 2048,
      diskMb: 8192,
      pids: 512,
    });
    expect(await response.json()).toMatchObject({ id: "created-computer", resumed: false });
    expect(response.status).toBe(200);
    expect(fixture.network.network.remove).not.toHaveBeenCalled();
    expect(fixture.existing.remove).toHaveBeenCalledWith({ force: true });
    expect(fixture.created?.start).toHaveBeenCalledOnce();
  });

  it("cleans the network when attaching the supervisor fails, before removing the old computer", async () => {
    const { network, existing } = routeFixture();
    const original = new Error("supervisor attach failed");
    network.network.connect.mockRejectedValue(original);
    network.state.info!.Containers = {
      [existing.id]: {} as Docker.NetworkContainer,
    };

    const response = await provision();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: original.message });
    expect(existing.remove).not.toHaveBeenCalled();
    expect(network.network.disconnect).toHaveBeenCalledWith({
      Container: existing.id,
      abortSignal: expect.any(AbortSignal),
    });
    expect(network.network.remove).toHaveBeenCalledOnce();
  });

  it.each(["create", "start"] as const)(
    "cleans the strict network after a container %s failure",
    async (stage) => {
      const original = new Error(`${stage} failed`);
      const { network } = routeFixture(
        stage === "start"
          ? (computer) => {
              computer.start.mockRejectedValue(original);
            }
          : undefined,
      );
      if (stage === "create") mocks.createContainer.mockRejectedValue(original);

      const response = await provision();

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: original.message });
      expect(network.network.disconnect).toHaveBeenCalledWith({
        Container: supervisorId,
        abortSignal: expect.any(AbortSignal),
      });
      expect(network.network.remove).toHaveBeenCalledOnce();
      expect(network.state.info).toBeUndefined();
    },
  );

  it("removes the started computer and network when enforcement verification fails", async () => {
    const fixture = routeFixture((computer, network) => {
      computer.start.mockImplementation(async () => {
        network.state.info!.Internal = false;
      });
    });

    const response = await provision();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "strict computer failed Docker enforcement verification",
    });
    expect(fixture.created?.remove).toHaveBeenCalledWith({
      force: true,
      abortSignal: expect.any(AbortSignal),
    });
    expect(fixture.network.network.remove).toHaveBeenCalledOnce();
    expect(fixture.network.state.info).toBeUndefined();
  });

  it("rejects and removes a computer trusted with a different Run CA", async () => {
    const fixture = routeFixture((computer) => {
      const inspect = computer.inspect.getMockImplementation()!;
      computer.inspect.mockImplementation(async () => {
        const info = await inspect();
        return {
          ...info,
          Config: {
            ...info.Config,
            Env: (info.Config.Env as string[] | undefined)?.map((value) =>
              value.startsWith("ELLA_EGRESS_CA_CERTIFICATE=")
                ? "ELLA_EGRESS_CA_CERTIFICATE=-----BEGIN CERTIFICATE-----\notherca\n-----END CERTIFICATE-----\n"
                : value,
            ),
          },
        };
      });
    });

    const response = await provision();

    expect(response.status).toBe(500);
    expect(fixture.created?.remove).toHaveBeenCalledWith({
      force: true,
      abortSignal: expect.any(AbortSignal),
    });
    expect(fixture.network.state.info).toBeUndefined();
  });

  it("bounds a stuck network cleanup and preserves the container creation error", async () => {
    const { network } = routeFixture();
    const original = new Error("container creation failed");
    const cleanupDeadline = new AbortController();
    const stuck = deferred<void>();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(cleanupDeadline.signal);
    mocks.createContainer.mockRejectedValue(original);
    network.network.remove.mockImplementation(() => stuck.promise);

    const responsePromise = provision();
    await vi.waitFor(() => expect(network.network.remove).toHaveBeenCalledOnce(), {
      timeout: 500,
    });
    cleanupDeadline.abort(new Error("cleanup deadline reached"));

    const response = await responsePromise;
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: original.message });
    stuck.resolve();
  }, 1_000);
});

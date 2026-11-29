import type { BotServerConnectInput } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import { HostKeyUnverifiedError } from "./bot-server-ssh.js";
import type { StoredBotServer } from "./bot-server-store.js";
import { createBotServers, parseBotServerInput } from "./bot-servers.js";

const ORIGIN = "https://ella.example";
const APPROVED = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PRESENTED = "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const OUTPUT = [
  "host=web-1",
  "os=Ubuntu 24.04.1 LTS",
  "cores=4",
  "cpu=12",
  "mem_total=8000000000",
  "mem_used=2000000000",
  "disk_total=100000000000",
  "disk_used=10000000000",
  "load1=0.10",
  "load5=0.20",
  "load15=0.30",
  "uptime=7200",
].join("\n");
const KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----";

function memoryStore() {
  const entries = new Map<string, StoredBotServer>();
  const key = (origin: string, botId: string) => `${origin}\u0000${botId}`;
  return {
    entries,
    get: async (origin: string, botId: string) => entries.get(key(origin, botId)) ?? null,
    save: async (origin: string, botId: string, entry: StoredBotServer) => {
      entries.set(key(origin, botId), entry);
    },
    remove: async (origin: string, botId: string) => {
      entries.delete(key(origin, botId));
    },
  };
}

function input(overrides: Partial<BotServerConnectInput> = {}): BotServerConnectInput {
  return {
    host: "web-1.example",
    port: 22,
    username: "deploy",
    authMethod: "key",
    privateKey: KEY,
    ...overrides,
  };
}

/** Reads as the server would: it presents `presented` and refuses a key nobody approved. */
function reader(presented = APPROVED, output = OUTPUT) {
  return vi.fn(async (target: { fingerprint: string }) => {
    if (target.fingerprint !== presented) throw new HostKeyUnverifiedError(presented);
    return output;
  });
}

describe("bot servers", () => {
  it("reports the host key first and saves nothing until it is approved", async () => {
    const store = memoryStore();
    const read = reader(PRESENTED);
    const servers = createBotServers({ store, read, secureStorage: async () => true });

    const result = await servers.connect(ORIGIN, "bot-a", input());

    expect(result).toEqual({ status: "unverified", fingerprint: PRESENTED, known: null });
    expect(store.entries.size).toBe(0);
    // The credential never went anywhere: the handshake was refused before authentication.
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("saves the connection once the reported key is approved, with its first reading", async () => {
    const store = memoryStore();
    const servers = createBotServers({
      store,
      read: reader(PRESENTED),
      secureStorage: async () => true,
      now: () => new Date("2026-01-02T03:04:05.000Z"),
    });

    const result = await servers.connect(
      ORIGIN,
      "bot-a",
      input({ authMethod: "password", password: "hunter2", fingerprint: PRESENTED }),
    );

    expect(result.status).toBe("connected");
    if (result.status !== "connected") return;
    expect(result.state.config).toMatchObject({
      host: "web-1.example",
      port: 22,
      username: "deploy",
      authMethod: "password",
      fingerprint: PRESENTED,
      savedAt: "2026-01-02T03:04:05.000Z",
    });
    expect(result.state.metrics?.host).toBe("web-1");
    expect(store.entries.get(`${ORIGIN}\u0000bot-a`)?.secret).toEqual({ password: "hunter2" });
  });

  it("reports a changed key against the one trusted before", async () => {
    const store = memoryStore();
    const servers = createBotServers({
      store,
      read: reader(APPROVED),
      secureStorage: async () => true,
    });
    await servers.connect(ORIGIN, "bot-a", input({ fingerprint: APPROVED }));

    const changed = createBotServers({
      store,
      read: reader(PRESENTED),
      secureStorage: async () => true,
    });
    expect(await changed.connect(ORIGIN, "bot-a", input())).toEqual({
      status: "unverified",
      fingerprint: PRESENTED,
      known: APPROVED,
    });
  });

  it("keeps one bot's failure away from another bot's reading", async () => {
    const store = memoryStore();
    store.entries.set(`${ORIGIN}\u0000bot-b`, {
      config: {
        host: "broken.example",
        port: 22,
        username: "broken",
        authMethod: "key",
        fingerprint: APPROVED,
        savedAt: "2026-01-02T03:04:05.000Z",
      },
      secret: { privateKey: KEY },
    });
    const read = vi.fn(async (target: { username: string }) => {
      if (target.username === "broken") throw new Error("The server did not answer in time.");
      return OUTPUT;
    });
    const servers = createBotServers({ store, read, secureStorage: async () => true });
    await servers.connect(ORIGIN, "bot-a", input({ fingerprint: APPROVED }));

    expect((await servers.state(ORIGIN, "bot-a")).error).toBeNull();
    const failed = await servers.state(ORIGIN, "bot-b");
    expect(failed.error).toBe("The server did not answer in time.");
    expect(failed.metrics).toBeNull();
  });

  it("keeps a reading for half a minute and checks again on demand", async () => {
    const store = memoryStore();
    const read = reader();
    let now = new Date("2026-01-02T03:04:05.000Z");
    const servers = createBotServers({
      store,
      read,
      secureStorage: async () => true,
      now: () => now,
    });
    await servers.connect(ORIGIN, "bot-a", input({ fingerprint: APPROVED }));
    expect(read).toHaveBeenCalledTimes(1);

    now = new Date("2026-01-02T03:04:20.000Z");
    await servers.state(ORIGIN, "bot-a");
    expect(read).toHaveBeenCalledTimes(1);

    now = new Date("2026-01-02T03:04:40.000Z");
    await servers.state(ORIGIN, "bot-a");
    expect(read).toHaveBeenCalledTimes(2);

    await servers.refresh(ORIGIN, "bot-a");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("checks a server once while two callers wait for it", async () => {
    const store = memoryStore();
    const read = reader();
    const servers = createBotServers({ store, read, secureStorage: async () => true });
    await servers.connect(ORIGIN, "bot-a", input({ fingerprint: APPROVED }));

    await Promise.all([servers.refresh(ORIGIN, "bot-a"), servers.refresh(ORIGIN, "bot-a")]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("forgets a connection and reads nothing afterwards", async () => {
    const store = memoryStore();
    const servers = createBotServers({ store, read: reader(), secureStorage: async () => true });
    await servers.connect(ORIGIN, "bot-a", input({ fingerprint: APPROVED }));

    await servers.disconnect(ORIGIN, "bot-a");

    expect(await servers.state(ORIGIN, "bot-a")).toEqual({
      config: null,
      metrics: null,
      error: null,
    });
    expect(store.entries.size).toBe(0);
  });

  it("connects to nothing where credentials cannot be sealed", async () => {
    const read = reader();
    const servers = createBotServers({
      store: memoryStore(),
      read,
      secureStorage: async () => false,
    });
    expect(await servers.connect(ORIGIN, "bot-a", input())).toEqual({
      status: "failed",
      message: "This computer cannot store credentials securely.",
    });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("bot server input", () => {
  it("keeps a key with its passphrase", () => {
    expect(parseBotServerInput(input({ passphrase: "unlock" }))).toMatchObject({
      authMethod: "key",
      secret: { privateKey: KEY, passphrase: "unlock" },
    });
  });

  it("refuses a password pasted where a key belongs", () => {
    expect(parseBotServerInput(input({ privateKey: "hunter2" }))).toEqual({
      error: "That does not look like a private key.",
    });
  });

  it("refuses an address, a port or a username a server cannot have", () => {
    expect(parseBotServerInput(input({ host: "" }))).toHaveProperty("error");
    expect(parseBotServerInput(input({ host: "web 1" }))).toHaveProperty("error");
    expect(parseBotServerInput(input({ port: 0 }))).toHaveProperty("error");
    expect(parseBotServerInput(input({ port: 65_536 }))).toHaveProperty("error");
    expect(parseBotServerInput(input({ username: " " }))).toHaveProperty("error");
  });

  it("refuses a fingerprint that is not one", () => {
    expect(parseBotServerInput(input({ fingerprint: "SHA256:short" }))).toEqual({
      error: "That host key fingerprint is not valid.",
    });
  });
});

import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { BotServerAuthMethod, BotServerConfig } from "@ella/contracts";
import type { DeviceTokenCipher } from "../auth/user-device.js";
import { readPrivateFile, writePrivateFile } from "../setup/setup-store.js";
import type { BotServerSecret } from "./bot-server-ssh.js";

/** One bot's server as this computer keeps it: what the page may see, and the secret it may not. */
export interface StoredBotServer {
  config: BotServerConfig;
  secret: BotServerSecret;
}

const MAX_FILE_BYTES = 256 * 1024;
const MAX_SECRET_BYTES = 24 * 1024;
const MAX_BOTS = 200;

/** A file per server the app points at, as paired devices are kept, so switching servers separates them. */
function serverFile(userDataDir: string, origin: string) {
  const key = createHash("sha256").update(origin).digest("hex").slice(0, 32);
  return path.join(userDataDir, "bot-servers", `${key}.json`);
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function parseConfig(value: unknown): BotServerConfig | null {
  if (typeof value !== "object" || value === null) return null;
  const saved = value as Partial<Record<keyof BotServerConfig, unknown>>;
  const { host, port, username, authMethod, fingerprint, savedAt } = saved;
  if (typeof host !== "string" || host === "") return null;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (typeof username !== "string" || username === "") return null;
  if (authMethod !== "key" && authMethod !== "password") return null;
  if (typeof fingerprint !== "string" || !fingerprint.startsWith("SHA256:")) return null;
  if (typeof savedAt !== "string") return null;
  return {
    host,
    port,
    username,
    authMethod: authMethod as BotServerAuthMethod,
    fingerprint,
    savedAt,
  };
}

/**
 * The servers saved for each server the app points at, sealed with the system's own key
 * storage. The page only ever receives the configuration, never what unlocks a connection.
 */
export function createBotServerStore(deps: { userDataDir: string; cipher: DeviceTokenCipher }) {
  const loaded = new Map<string, Map<string, StoredBotServer>>();
  const loading = new Map<string, Promise<Map<string, StoredBotServer>>>();
  const writes = new Map<string, Promise<void>>();

  async function seal(secret: BotServerSecret): Promise<string> {
    const sealed = await deps.cipher.encrypt(JSON.stringify(secret));
    if (sealed.byteLength > MAX_SECRET_BYTES) throw new Error("That key is too large to save.");
    return sealed.toString("base64");
  }

  async function readOrigin(origin: string) {
    const map = new Map<string, StoredBotServer>();
    const raw = await readPrivateFile(serverFile(deps.userDataDir, origin), MAX_FILE_BYTES);
    if (raw === null) return map;
    let saved: unknown;
    try {
      saved = JSON.parse(raw);
    } catch {
      return map;
    }
    const bots = (saved as { origin?: unknown; bots?: unknown } | null)?.bots;
    if (
      (saved as { origin?: unknown } | null)?.origin !== origin ||
      typeof bots !== "object" ||
      bots === null
    )
      return map;
    for (const [botId, entry] of Object.entries(bots as Record<string, unknown>)) {
      const config = parseConfig(entry);
      const sealed = optionalText((entry as { secret?: unknown } | null)?.secret);
      if (!config || sealed === null) continue;
      try {
        const secret = JSON.parse(
          await deps.cipher.decrypt(Buffer.from(sealed, "base64")),
        ) as BotServerSecret;
        map.set(botId, { config, secret });
      } catch {
        // A secret this key storage cannot open is gone; the server still reads as saved.
        map.set(botId, { config, secret: {} });
      }
    }
    return map;
  }

  function load(origin: string) {
    const cached = loaded.get(origin);
    if (cached) return Promise.resolve(cached);
    const pending = loading.get(origin);
    if (pending) return pending;
    const promise = readOrigin(origin)
      .then((map) => {
        loaded.set(origin, map);
        return map;
      })
      .finally(() => loading.delete(origin));
    loading.set(origin, promise);
    return promise;
  }

  async function persist(origin: string) {
    const map = loaded.get(origin) ?? new Map<string, StoredBotServer>();
    const bots: Record<string, unknown> = {};
    for (const [botId, entry] of map) {
      bots[botId] = { ...entry.config, secret: await seal(entry.secret) };
    }
    const file = serverFile(deps.userDataDir, origin);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writePrivateFile(file, JSON.stringify({ origin, bots }));
  }

  /** Writes in the order calls were made, so two quick saves cannot lose one another. */
  function write(origin: string) {
    const previous = writes.get(origin) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => persist(origin));
    writes.set(
      origin,
      next.catch(() => undefined),
    );
    return next;
  }

  return {
    async get(origin: string, botId: string) {
      return (await load(origin)).get(botId) ?? null;
    },
    async save(origin: string, botId: string, entry: StoredBotServer) {
      const map = await load(origin);
      if (!map.has(botId) && map.size >= MAX_BOTS)
        throw new Error("This computer has too many servers saved. Remove one first.");
      map.set(botId, entry);
      await write(origin);
    },
    async remove(origin: string, botId: string) {
      const map = await load(origin);
      if (!map.delete(botId)) return;
      await write(origin);
    },
  };
}

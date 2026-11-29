import type {
  BotServerAuthMethod,
  BotServerConfig,
  BotServerConnectInput,
  BotServerConnectResult,
  BotServerMetrics,
  BotServerState,
} from "@ella/contracts";
import type { BotServerSecret, BotServerTarget } from "./bot-server-ssh.js";
import { HostKeyUnverifiedError, runBotServerScript } from "./bot-server-ssh.js";
import { BOT_SERVER_STATUS_SCRIPT, parseBotServerStatus } from "./bot-server-status.js";
import type { StoredBotServer } from "./bot-server-store.js";

export type BotServerStore = {
  get(origin: string, botId: string): Promise<StoredBotServer | null>;
  save(origin: string, botId: string, entry: StoredBotServer): Promise<void>;
  remove(origin: string, botId: string): Promise<void>;
};

export interface ParsedBotServerInput {
  target: BotServerTarget;
  authMethod: BotServerAuthMethod;
  secret: BotServerSecret;
}

export const EMPTY_BOT_SERVER_STATE: BotServerState = {
  config: null,
  metrics: null,
  error: null,
};

const DEFAULT_FRESH_FOR_MS = 30_000;
const MAX_KEY_BYTES = 16 * 1024;
const MAX_PASSPHRASE_LENGTH = 1_024;
const MAX_PASSWORD_LENGTH = 1_024;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
/** A SHA-256 digest in base64 without padding, as `ssh-keygen -lf` prints it. */
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

function cleanHost(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const host = value.trim();
  if (host === "" || host.length > 255 || /[\s/@\\]/.test(host)) return null;
  return host;
}

function cleanUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const username = value.trim();
  if (username === "" || username.length > 128 || /\s|\p{Cc}/u.test(username)) return null;
  return username;
}

/**
 * Checks what the page sent before any of it is used. A key must look like a key, so a
 * password pasted into the wrong field fails here rather than on the server.
 */
export function parseBotServerInput(
  input: BotServerConnectInput,
): ParsedBotServerInput | { error: string } {
  const host = cleanHost(input.host);
  if (host === null) return { error: "Enter the server's address." };
  if (input.authMethod !== "key" && input.authMethod !== "password")
    return { error: "Choose how to sign in." };
  const username = cleanUsername(input.username);
  if (username === null) return { error: "Enter the username to sign in as." };
  const port = input.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535)
    return { error: "Enter a port between 1 and 65535." };
  const fingerprint = input.fingerprint ?? "";
  if (fingerprint !== "" && !FINGERPRINT.test(fingerprint))
    return { error: "That host key fingerprint is not valid." };
  if (input.authMethod === "key") {
    const privateKey = input.privateKey?.trim() ?? "";
    if (privateKey === "" || Buffer.byteLength(privateKey) > MAX_KEY_BYTES)
      return { error: "Paste the private key to sign in with." };
    if (!PRIVATE_KEY.test(privateKey)) return { error: "That does not look like a private key." };
    const passphrase = input.passphrase ?? "";
    if (passphrase.length > MAX_PASSPHRASE_LENGTH) return { error: "That passphrase is too long." };
    return {
      target: { host, port, username, fingerprint },
      authMethod: "key",
      secret: { privateKey, ...(passphrase === "" ? {} : { passphrase }) },
    };
  }
  const password = input.password ?? "";
  if (password === "" || password.length > MAX_PASSWORD_LENGTH)
    return { error: "Enter the password to sign in with." };
  return {
    target: { host, port, username, fingerprint },
    authMethod: "password",
    secret: { password },
  };
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return message === "" ? "Could not reach the server." : message.slice(0, 200);
}

/**
 * One bot's own server. Each bot has its own connection and its own last reading, so a server
 * that fails to answer never changes what another bot shows. A reading is kept for half a
 * minute and shared between callers, so opening a panel twice checks the server once.
 */
export function createBotServers(options: {
  store: BotServerStore;
  /** Whether this computer can keep a credential sealed; false pauses connecting. */
  secureStorage: () => Promise<boolean>;
  now?: () => Date;
  /** Runs one script on the server; replaced in tests and kept here for that reason. */
  read?: (
    target: BotServerTarget,
    authMethod: BotServerAuthMethod,
    secret: BotServerSecret,
  ) => Promise<string>;
  freshForMs?: number;
}) {
  const now = options.now ?? (() => new Date());
  const freshForMs = options.freshForMs ?? DEFAULT_FRESH_FOR_MS;
  const cache = new Map<
    string,
    { metrics: BotServerMetrics | null; error: string | null; at: number }
  >();
  const running = new Map<string, Promise<BotServerState>>();

  async function read(
    target: BotServerTarget,
    authMethod: BotServerAuthMethod,
    secret: BotServerSecret,
  ) {
    const output =
      options.read !== undefined
        ? await options.read(target, authMethod, secret)
        : await runBotServerScript({
            target,
            authMethod,
            secret,
            script: BOT_SERVER_STATUS_SCRIPT,
          });
    return parseBotServerStatus(output, now().toISOString());
  }

  function key(origin: string, botId: string) {
    return `${origin}\u0000${botId}`;
  }

  function check(origin: string, botId: string, saved: StoredBotServer): Promise<BotServerState> {
    const id = key(origin, botId);
    const pending = running.get(id);
    if (pending) return pending;
    const checking = (async (): Promise<BotServerState> => {
      const previous = cache.get(id);
      try {
        const metrics = await read(saved.config, saved.config.authMethod, saved.secret);
        cache.set(id, { metrics, error: null, at: now().getTime() });
        return { config: saved.config, metrics, error: null };
      } catch (error) {
        const message = messageOf(error);
        cache.set(id, {
          metrics: previous?.metrics ?? null,
          error: message,
          at: now().getTime(),
        });
        return { config: saved.config, metrics: previous?.metrics ?? null, error: message };
      } finally {
        running.delete(id);
      }
    })();
    running.set(id, checking);
    return checking;
  }

  return {
    /** The saved connection and its last reading, checked again once it is half a minute old. */
    async state(origin: string, botId: string): Promise<BotServerState> {
      const saved = await options.store.get(origin, botId);
      if (saved === null) return EMPTY_BOT_SERVER_STATE;
      const cached = cache.get(key(origin, botId));
      if (cached !== undefined && now().getTime() - cached.at < freshForMs)
        return { config: saved.config, metrics: cached.metrics, error: cached.error };
      return check(origin, botId, saved);
    },
    /** Reads the server again now, whatever the last reading's age. */
    async refresh(origin: string, botId: string): Promise<BotServerState> {
      const saved = await options.store.get(origin, botId);
      return saved === null ? EMPTY_BOT_SERVER_STATE : check(origin, botId, saved);
    },
    async connect(
      origin: string,
      botId: string,
      input: BotServerConnectInput,
    ): Promise<BotServerConnectResult> {
      const parsed = parseBotServerInput(input);
      if ("error" in parsed) return { status: "failed", message: parsed.error };
      if (!(await options.secureStorage()))
        return { status: "failed", message: "This computer cannot store credentials securely." };
      // The key trusted before, unless the person just approved this one.
      const known = (await options.store.get(origin, botId))?.config.fingerprint ?? null;
      const trusted = input.fingerprint ?? known ?? "";
      const target = { ...parsed.target, fingerprint: trusted };
      let metrics: BotServerMetrics;
      try {
        metrics = await read(target, parsed.authMethod, parsed.secret);
      } catch (error) {
        if (error instanceof HostKeyUnverifiedError)
          return {
            status: "unverified",
            fingerprint: error.fingerprint,
            known: known !== null && known !== error.fingerprint ? known : null,
          };
        return { status: "failed", message: messageOf(error) };
      }
      const config: BotServerConfig = {
        host: target.host,
        port: target.port,
        username: target.username,
        authMethod: parsed.authMethod,
        fingerprint: target.fingerprint,
        savedAt: now().toISOString(),
      };
      try {
        await options.store.save(origin, botId, { config, secret: parsed.secret });
      } catch (error) {
        return { status: "failed", message: messageOf(error) };
      }
      cache.set(key(origin, botId), { metrics, error: null, at: now().getTime() });
      return { status: "connected", state: { config, metrics, error: null } };
    },
    /** Forgets the saved connection; the server itself is left untouched. */
    async disconnect(origin: string, botId: string): Promise<void> {
      cache.delete(key(origin, botId));
      await options.store.remove(origin, botId);
    },
  };
}

export type BotServers = ReturnType<typeof createBotServers>;

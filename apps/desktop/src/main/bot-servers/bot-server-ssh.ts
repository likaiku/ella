import { createHash } from "node:crypto";
import type { BotServerAuthMethod } from "@ella/contracts";

/** The parts of a connection only the person who set it up knows. Never returned to the page. */
export interface BotServerSecret {
  privateKey?: string;
  passphrase?: string;
  password?: string;
}

/** Where to connect, and the host key the person trusted for it. */
export interface BotServerTarget {
  host: string;
  port: number;
  username: string;
  /** `SHA256:…` of the host key. A connection never offers a credential to any other key. */
  fingerprint: string;
}

/** The server presented a host key that is not the one trusted for it. */
export class HostKeyUnverifiedError extends Error {
  constructor(
    readonly fingerprint: string,
    options?: ErrorOptions,
  ) {
    super("The server did not present the host key this computer trusts.", options);
    this.name = "HostKeyUnverifiedError";
  }
}

/** The server stopped answering, so the reading is empty rather than wrong. */
export class ServerTimeoutError extends Error {
  constructor() {
    super("The server did not answer in time.");
    this.name = "ServerTimeoutError";
  }
}

/** `SHA256:…` of a host key, in the form `ssh-keygen -lf` prints. */
export function hostKeyFingerprint(key: Uint8Array): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

/** A server's own error text can be long or empty; the page shows one short sentence. */
export function describeSshError(error: Error): string {
  const message = error.message;
  if (/authentication methods failed|authentication failure/i.test(message))
    return "The server did not accept that username with this key or password.";
  if (/timed out|timeout|ETIMEDOUT/i.test(message)) return "The server did not answer in time.";
  if (/ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH/i.test(message))
    return "Could not reach that address.";
  if (/ECONNREFUSED/i.test(message)) return "Nothing is listening on that port.";
  if (/handshake|kex|algorithm/i.test(message))
    return "The server does not support a connection this app can make.";
  return "Could not connect to the server.";
}

const READY_TIMEOUT_MS = 15_000;
const RUN_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

/**
 * Runs one script over SSH and returns its standard output. The handshake is refused unless the
 * server presents the trusted key, so a password or key never reaches an impostor. The connection
 * is one shot: nothing stays open between readings.
 */
export async function runBotServerScript(input: {
  target: BotServerTarget;
  authMethod: BotServerAuthMethod;
  secret: BotServerSecret;
  script: string;
  signal?: AbortSignal;
}): Promise<string> {
  // Loaded here so the app's startup bundle does not carry the SSH client.
  const { Client } = await import("ssh2");
  return new Promise<string>((resolve, reject) => {
    const client = new Client();
    let settled = false;
    let unverified: string | null = null;
    let output = "";
    const finish = (error: Error | null, stdout?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", stop);
      client.end();
      if (error === null) resolve(stdout ?? "");
      else reject(error);
    };
    const stop = () => finish(new Error("The server check was stopped."));
    const timer = setTimeout(() => finish(new ServerTimeoutError()), RUN_TIMEOUT_MS);
    timer.unref();
    input.signal?.addEventListener("abort", stop, { once: true });
    if (input.signal?.aborted) {
      stop();
      return;
    }
    client.on("error", (error: Error) => {
      finish(
        unverified === null
          ? new Error(describeSshError(error), { cause: error })
          : new HostKeyUnverifiedError(unverified, { cause: error }),
      );
    });
    client.on("ready", () => {
      client.exec("sh", (error, stream) => {
        if (error) {
          finish(new Error("The server refused to run a command."));
          return;
        }
        stream.on("data", (chunk: Buffer | string) => {
          if (output.length <= MAX_OUTPUT_BYTES) output += chunk.toString();
        });
        // Drained so a chatty server cannot stall the channel; nothing it says is shown.
        stream.stderr.on("data", () => undefined);
        stream.on("close", () => finish(null, output.slice(0, MAX_OUTPUT_BYTES)));
        stream.end(input.script);
      });
    });
    try {
      client.connect({
        host: input.target.host,
        port: input.target.port,
        username: input.target.username,
        readyTimeout: READY_TIMEOUT_MS,
        // Vanilla hashing keeps the verifier on the raw key, whose digest is the fingerprint.
        hostVerifier: (key: Buffer) => {
          const fingerprint = hostKeyFingerprint(key);
          if (fingerprint === input.target.fingerprint) return true;
          unverified = fingerprint;
          return false;
        },
        ...(input.authMethod === "key"
          ? { privateKey: input.secret.privateKey, passphrase: input.secret.passphrase }
          : { password: input.secret.password }),
      });
    } catch (error) {
      finish(new Error(describeSshError(error as Error), { cause: error }));
    }
  });
}

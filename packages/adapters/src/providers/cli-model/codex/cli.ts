import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { withAbort } from "@ella/core";
import { bestEffort } from "@ella/logging/best-effort";
import { attachProcessTree, stopProcessTree } from "../../../process-tree/process-tree.js";

export const CODEX_CLI_COMMAND = "codex";
export const CODEX_CLI_MIN_VERSION = "0.156.0";
export const CODEX_CLI_NOT_INSTALLED_ERROR =
  "Codex is not installed on this server. Install it for the user that runs the Ella worker, then run `codex login`.";
export const CODEX_CLI_SIGNED_OUT_ERROR =
  "Codex API error (401): Codex on this server is not signed in. Run `codex login` as the user that runs the Ella worker.";

const PASSTHROUGH_ENV = new Set([
  "PATH",
  "Path",
  "PATHEXT",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TZ",
  "TMPDIR",
  "TEMP",
  "TMP",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
  "CODEX_HOME",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
]);

/** Codex may use its operator's sign-in, but never credentials belonging to Ella's server. */
export function codexCliEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && PASSTHROUGH_ENV.has(key)) env[key] = value;
  }
  return env;
}

export interface CodexProcess {
  nextLine(): Promise<string | undefined>;
  write(message: unknown): Promise<void>;
  stop(): void;
  stderrTail(): string;
  exitCode(): Promise<number | null>;
}

export function startCodex(args: string[], options: { cwd: string }): CodexProcess {
  const child = spawn(CODEX_CLI_COMMAND, args, {
    cwd: options.cwd,
    env: codexCliEnv(),
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  const tree = attachProcessTree(child);
  const lines = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY })[
    Symbol.asyncIterator
  ]();
  let stderr = "";
  let spawnError: Error | undefined;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-2_000);
  });
  const exited = new Promise<number | null>((resolve) => child.once("close", resolve));
  child.once("error", (error) => {
    spawnError = error;
  });
  child.stdin.on("error", () => {});
  return {
    async nextLine() {
      if (spawnError) throw spawnError;
      let onError: (error: Error) => void = () => {};
      const failed = new Promise<never>((_, reject) => {
        onError = reject;
        child.once("error", onError);
      });
      try {
        const next = await Promise.race([lines.next(), failed]);
        return next.done ? undefined : next.value;
      } finally {
        child.off("error", onError);
      }
    },
    write(message) {
      if (spawnError) return Promise.reject(spawnError);
      return new Promise((resolve, reject) => {
        if (child.stdin.destroyed || !child.stdin.writable) {
          reject(spawnError ?? new Error("Codex stopped reading its input."));
          return;
        }
        child.stdin.write(`${JSON.stringify(message)}\n`, (error) =>
          error ? reject(spawnError ?? error) : resolve(),
        );
      });
    },
    stop() {
      lines.return?.();
      stopProcessTree(child, tree);
    },
    stderrTail: () => stderr.trim(),
    exitCode: () => exited,
  };
}

function versionAtLeast(version: string, minimum: string): boolean {
  const actual = version.split(".").map(Number);
  const floor = minimum.split(".").map(Number);
  for (let index = 0; index < floor.length; index += 1) {
    const part = actual[index] ?? 0;
    const expected = floor[index] ?? 0;
    if (part !== expected) return part > expected;
  }
  return true;
}

const PROBE_TIMEOUT_MS = 10_000;
async function capture(args: string[], cwd: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<{ stdout: string; missing: boolean; timedOut: boolean }>((resolve, reject) => {
    const child = spawn(CODEX_CLI_COMMAND, args, {
      cwd,
      env: codexCliEnv(),
      stdio: ["ignore", "pipe", "ignore"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const tree = attachProcessTree(child);
    let stdout = "";
    let timedOut = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      tree?.close();
    };
    const onAbort = () => {
      stopProcessTree(child, tree);
      cleanup();
      reject(signal?.reason ?? new Error("Request was aborted"));
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stopProcessTree(child, tree);
    }, PROBE_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 64 * 1024) stdout += chunk;
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      cleanup();
      resolve({ stdout, missing: error.code === "ENOENT", timedOut });
    });
    child.once("close", () => {
      cleanup();
      resolve({ stdout, missing: false, timedOut });
    });
  });
}

export interface RpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export function rpcError(message: RpcMessage): Error {
  const detail = message.error?.message ?? "unknown error";
  const data = JSON.stringify(message.error?.data ?? {});
  if (
    message.error?.code === 401 ||
    /unauthori[sz]ed|not signed in|sign in|login required|invalid api key/i.test(
      `${detail} ${data}`,
    )
  ) {
    return new Error(CODEX_CLI_SIGNED_OUT_ERROR);
  }
  const status = message.error?.code;
  return new Error(status ? `Codex API error (${status}): ${detail}` : `Codex error: ${detail}`);
}

/** One sequential request reader; responses may be interleaved with notifications and server requests. */
export class CodexRpc {
  private nextId = 1;
  private readonly pending = new Map<
    number | string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  private readFailure?: Error;

  constructor(
    private readonly child: CodexProcess,
    private readonly handlers: {
      serverRequest: (message: RpcMessage) => void | Promise<void>;
      notification: (message: RpcMessage) => void | Promise<void>;
      failure?: (error: Error) => void;
    } = {
      serverRequest: (message) => {
        throw new Error(`Codex sent an unknown server request: ${message.method}`);
      },
      notification: () => {},
    },
  ) {}

  /** Pump stdout independently of request waits, so tool handoff works while a request is pending. */
  async read(signal?: AbortSignal): Promise<void> {
    for (;;) {
      const line = await this.child.nextLine();
      if (signal?.aborted) throw signal.reason;
      if (line === undefined) {
        const code = await this.child.exitCode();
        const stderr = this.child.stderrTail();
        const error = new Error(
          `Codex exited unexpectedly (exit code ${code ?? "unknown"}).${stderr ? ` ${stderr}` : ""}`,
        );
        for (const pending of this.pending.values()) pending.reject(error);
        this.pending.clear();
        throw error;
      }
      let message: RpcMessage;
      try {
        message = JSON.parse(line) as RpcMessage;
      } catch {
        throw new Error("Codex printed output that is not JSON-RPC.");
      }
      if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") {
        throw new Error("Codex printed a message that is not JSON-RPC 2.0.");
      }
      if (message.id !== undefined && message.id !== null) {
        if (message.method) {
          await this.handlers.serverRequest(message);
        } else {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) pending?.reject(rpcError(message));
          else pending?.resolve(message.result);
        }
      } else if (message.method) {
        await this.handlers.notification(message);
      } else {
        throw new Error("Codex printed a JSON-RPC message without a method or id.");
      }
    }
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    if (this.readFailure) return Promise.reject(this.readFailure);
    const result = new Promise<unknown>((resolve, reject) =>
      this.pending.set(id, { resolve, reject }),
    );
    void this.child.write({ jsonrpc: "2.0", id, method, params }).catch((error) => {
      this.pending.get(id)?.reject(error);
      this.pending.delete(id);
    });
    return result;
  }

  notify(method: string, params: Record<string, unknown> = {}): Promise<void> {
    return this.child.write({ jsonrpc: "2.0", method, params });
  }

  fail(error: Error): void {
    this.readFailure = error;
    this.handlers.failure?.(error);
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  /** Used only for fire-and-forget interruption. Dynamic tool requests are never added here. */
  async interrupt(threadId: string, turnId: string): Promise<void> {
    const id = this.nextId++;
    const response = new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve: () => resolve(), reject });
    });
    void this.child
      .write({
        jsonrpc: "2.0",
        id,
        method: "turn/interrupt",
        params: { threadId, turnId },
      })
      .catch((error) => {
        this.pending.get(id)?.reject(error);
        this.pending.delete(id);
      });
    await bestEffort("interrupt Codex turn", response);
  }

  stop(): void {
    for (const pending of this.pending.values()) pending.reject(new Error("Codex stopped."));
    this.pending.clear();
    this.child.stop();
  }
}

export async function openCodex(
  cwd: string,
  signal?: AbortSignal,
  handlers?: ConstructorParameters<typeof CodexRpc>[1],
): Promise<CodexRpc> {
  signal?.throwIfAborted();
  const child = startCodex(["app-server"], { cwd });
  const rpc = new CodexRpc(child, handlers);
  const stop = () => rpc.stop();
  signal?.addEventListener("abort", stop, { once: true });
  const reading = rpc.read().catch((error) => {
    rpc.fail(error instanceof Error ? error : new Error(String(error)));
  });
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "ella", title: "Ella", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    await rpc.notify("initialized", {});
    signal?.throwIfAborted();
    return rpc;
  } catch (error) {
    rpc.stop();
    await reading;
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

export async function checkCodexVersion(cwd: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const version = await capture(["--version"], cwd, signal);
  if (version.missing) throw new Error(CODEX_CLI_NOT_INSTALLED_ERROR);
  const installed = /(\d+\.\d+\.\d+)/.exec(version.stdout)?.[1];
  if (installed && !versionAtLeast(installed, CODEX_CLI_MIN_VERSION)) {
    throw new Error(
      `Codex ${installed} is older than ${CODEX_CLI_MIN_VERSION}. Run \`codex update\`.`,
    );
  }
}

/** Checks the installed version and the CLI's own account, without reading or copying sign-in data. */
export async function checkCodexCli(cwd: string, signal?: AbortSignal): Promise<void> {
  await checkCodexVersion(cwd, signal);
  signal?.throwIfAborted();
  const rpc = await openCodex(cwd, signal);
  try {
    const request = rpc.request("account/read", { refreshToken: false });
    const account = (await (signal ? withAbort(request, signal) : request)) as {
      account?: unknown;
      requiresOpenaiAuth?: boolean;
    };
    if (!account.account && account.requiresOpenaiAuth !== false)
      throw new Error(CODEX_CLI_SIGNED_OUT_ERROR);
  } finally {
    rpc.stop();
  }
}

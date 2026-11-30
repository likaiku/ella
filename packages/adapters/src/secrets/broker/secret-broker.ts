import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import { createServer } from "node:http";
import type { SandboxPolicy, SecretStore } from "@ella/adapter-kit";
import type { BotSecretDestination } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { RunSandboxPolicyError, readRunSandboxPolicy, runAsSystem, runAsTenant } from "@ella/db";
import { z } from "zod";
import { normalizeSecretDestination } from "../bot-secret-destination.js";
import { requestWithBotSecret } from "../bot-secret-request.js";
import type { BotSecretScope, VaultItemUse } from "../vault/vault-access.js";
import { usableVaultFields } from "../vault/vault-access.js";

const HANDLE_LIFETIME_MS = 60_000;
const MAX_REQUEST_BYTES = 64_000;

const envelope = z.object({
  handle: z.string().min(1).max(512),
  request: z.unknown(),
});

export type SecretBrokerHandle = {
  token: string;
  name: string;
  origin: string;
  expiresAt: string;
};

type RedeemOptions = {
  registerRedactions?: (values: string[]) => void;
};

const INVALID_HANDLE = "Secret handle is invalid, expired, or already used.";
const WRONG_DESTINATION = "This credential cannot be sent to that destination.";

/**
 * Host-side, destination-bound credential access. A sandbox receives only a random handle;
 * the value is opened inside the same HTTP boundary as request_secret, never in the broker.
 */
type SecretBrokerDeps = {
  prisma: PrismaClient;
  secretStore: SecretStore;
  recordUse: (
    item: VaultItemUse,
    site: string,
    subject: string,
    scope: BotSecretScope,
  ) => Promise<void>;
};

export class SecretBroker {
  readonly #deps: SecretBrokerDeps;

  constructor(deps: SecretBrokerDeps) {
    this.#deps = deps;
  }

  /** The handle is only as useful as the immutable network policy of the Run that requested it. */
  async #runAllows(scope: BotSecretScope, subject: string, url: URL): Promise<boolean> {
    if (!scope.botId || !subject || (url.protocol !== "https:" && url.protocol !== "http:"))
      return false;
    const run = await runAsSystem("read a broker handle's originating Run policy", () =>
      this.#deps.prisma.run.findUnique({
        where: { id: subject, userId: scope.userId, spaceId: scope.spaceId, botId: scope.botId },
        select: { status: true, completedAt: true, sandboxPolicySnapshot: true },
      }),
    );
    if (!run?.sandboxPolicySnapshot || run.status !== "running" || run.completedAt) return false;
    let policy: SandboxPolicy;
    try {
      policy = readRunSandboxPolicy(run.sandboxPolicySnapshot, {
        table: "runs",
        column: "sandboxPolicySnapshot",
        id: subject,
      });
    } catch (error) {
      if (error instanceof RunSandboxPolicyError) return false;
      throw error;
    }
    if (
      policy.profile !== "strict" ||
      policy.credentials.mode !== "broker" ||
      policy.network.default !== "deny"
    )
      return false;
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    return policy.network.allowedTargets.some(
      (target) =>
        target.host === url.hostname && (target.port === undefined || target.port === port),
    );
  }

  /** Metadata only: no value is decrypted when a handle is issued. */
  async issue(input: {
    scope: BotSecretScope;
    name: string;
    origin: string;
    /** Run or routine id, recorded with use but never accepted from the sandbox. */
    subject: string;
  }): Promise<SecretBrokerHandle | null> {
    const row = await this.#deps.prisma.vaultCredential.findFirst({
      where: { ...(await usableVaultFields(this.#deps.prisma, input.scope)), name: input.name },
      select: { name: true, origin: true, auth: true },
    });
    if (!row) return null;
    let destination: BotSecretDestination;
    try {
      destination = normalizeSecretDestination(row);
    } catch {
      return null;
    }
    // A siteless command variable has no destination to bind. It must never be turned into a
    // generic reveal API; strict command execution refuses it until a safe CLI transport exists.
    if (
      !destination.origin ||
      destination.origin !== input.origin ||
      !["bearer", "header", "basic"].includes(destination.auth.type)
    )
      return null;
    const botId = input.scope.botId;
    if (!botId) return null;
    const origin = destination.origin;
    if (!origin || !(await this.#runAllows(input.scope, input.subject, new URL(origin))))
      return null;
    const token = `sb_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + HANDLE_LIFETIME_MS);
    await runAsSystem("issue a one-time vault broker handle", async () => {
      await this.#deps.prisma.secretBrokerHandle.deleteMany({
        where: { expiresAt: { lte: new Date() } },
      });
      await this.#deps.prisma.secretBrokerHandle.create({
        data: {
          tokenHash: handleDigest(token),
          userId: input.scope.userId,
          spaceId: input.scope.spaceId,
          botId,
          name: row.name,
          origin,
          subject: input.subject,
          expiresAt,
        },
      });
    });
    return {
      token,
      name: row.name,
      origin: destination.origin,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** Opaque handles for HTTP credentials a shell command may explicitly redeem. */
  async issueAvailable(input: {
    scope: BotSecretScope;
    subject: string;
  }): Promise<SecretBrokerHandle[]> {
    const rows = await this.#deps.prisma.vaultCredential.findMany({
      where: await usableVaultFields(this.#deps.prisma, input.scope),
      select: { name: true, origin: true, auth: true },
      orderBy: { name: "asc" },
    });
    const handles: SecretBrokerHandle[] = [];
    for (const row of rows) {
      let destination: BotSecretDestination;
      try {
        destination = normalizeSecretDestination(row);
      } catch {
        continue;
      }
      if (!destination.origin || !["bearer", "header", "basic"].includes(destination.auth.type))
        continue;
      const handle = await this.issue({ ...input, name: row.name, origin: destination.origin });
      if (handle) handles.push(handle);
    }
    return handles;
  }

  /** Consumes before any vault read or network operation, including a refused request. */
  async redeem(
    token: string,
    body: unknown,
    remote: Parameters<typeof requestWithBotSecret>[0]["remote"],
    options: RedeemOptions = {},
  ): Promise<unknown> {
    if (!/^sb_[\w-]{43}$/.test(token)) return { error: INVALID_HANDLE };
    const handle = await runAsSystem("consume a one-time vault broker handle", async () => {
      const claimed = await this.#deps.prisma.secretBrokerHandle.updateMany({
        where: { tokenHash: handleDigest(token), consumedAt: null, expiresAt: { gt: new Date() } },
        data: { consumedAt: new Date() },
      });
      if (claimed.count !== 1) return null;
      return this.#deps.prisma.secretBrokerHandle.findUnique({
        where: { tokenHash: handleDigest(token) },
        select: {
          userId: true,
          spaceId: true,
          botId: true,
          name: true,
          origin: true,
          subject: true,
        },
      });
    });
    if (!handle) return { error: INVALID_HANDLE };
    const parsed = envelope.safeParse(body);
    if (!parsed.success || parsed.data.handle !== token)
      return { error: "Invalid secret request." };
    const request = parsed.data.request as { name?: unknown; url?: unknown } | null;
    if (request?.name !== handle.name) return { error: WRONG_DESTINATION };
    let url: URL;
    try {
      url = new URL(String(request.url));
    } catch {
      return { error: WRONG_DESTINATION };
    }
    if (
      url.origin !== handle.origin ||
      url.username ||
      url.password ||
      url.hash ||
      !(await this.#runAllows(
        { userId: handle.userId, spaceId: handle.spaceId, botId: handle.botId },
        handle.subject,
        url,
      ))
    )
      return { error: WRONG_DESTINATION };
    try {
      return await runAsTenant({ userId: handle.userId, spaceId: handle.spaceId }, () =>
        requestWithBotSecret({
          prisma: this.#deps.prisma,
          secretStore: this.#deps.secretStore,
          scope: { userId: handle.userId, spaceId: handle.spaceId, botId: handle.botId },
          request: parsed.data.request,
          signal: AbortSignal.timeout(30_000),
          remote,
          registerRedactions: options.registerRedactions,
          recordUse: (item, site) =>
            this.#deps.recordUse(item, site, handle.subject, {
              userId: handle.userId,
              spaceId: handle.spaceId,
              botId: handle.botId,
            }),
        }),
      );
    } catch {
      // Never reflect vault, transport, parser, or request details to the sandbox.
      return { error: "Authenticated request failed. Check the destination and credential." };
    }
  }
}

function handleDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export type SecretBrokerServerOptions = {
  broker: SecretBroker;
  transport: Parameters<typeof requestWithBotSecret>[0]["remote"];
  /** A separate per-computer capability. It is never a vault handle. */
  authorization: string;
  host?: string;
  port?: number;
};

/** Small authenticated host API; callers supply the provider-specific route to it. */
export class SecretBrokerServer {
  readonly url: string;
  readonly #server: Server;

  private constructor(server: Server, url: string) {
    this.#server = server;
    this.url = url;
  }

  static async listen(options: SecretBrokerServerOptions): Promise<SecretBrokerServer> {
    if (!options.authorization || options.authorization.length < 32)
      throw new Error("Secret broker authorization must have at least 32 characters");
    const server = createServer((request, response) => {
      void (async () => {
        response.setHeader("cache-control", "no-store");
        if (request.method !== "POST" || request.url !== "/secret-requests") {
          response.writeHead(404).end();
          return;
        }
        if (!authorized(request.headers.authorization, options.authorization)) {
          response.writeHead(401).end();
          return;
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        try {
          for await (const chunk of request) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bytes += buffer.length;
            if (bytes > MAX_REQUEST_BYTES) {
              response.writeHead(413).end();
              return;
            }
            chunks.push(buffer);
          }
          const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const token =
            typeof body === "object" && body !== null && "handle" in body ? body.handle : undefined;
          if (typeof token !== "string") {
            response.writeHead(400).end();
            return;
          }
          const result = await options.broker.redeem(token, body, options.transport);
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify(result));
        } catch {
          response.writeHead(400).end();
        }
      })();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Secret broker did not bind a TCP port");
    return new SecretBrokerServer(server, `http://127.0.0.1:${address.port}`);
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.#server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function authorized(header: string | undefined, expected: string): boolean {
  const value = header?.startsWith("Bearer ") ? header.slice(7) : "";
  return timingSafeEqual(
    createHash("sha256").update(value).digest(),
    createHash("sha256").update(expected).digest(),
  );
}

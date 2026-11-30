import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { isIP } from "node:net";
import type { TLSSocket } from "node:tls";
import { createSecureContext, createServer as createTlsServer } from "node:tls";
import type { RealtimeFanout, SandboxPolicy } from "@ella/adapter-kit";
import { deadlineSignal } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { bestEffort } from "@ella/logging";
import {
  AuthorityKeyIdentifierExtension,
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  SubjectKeyIdentifierExtension,
  X509CertificateGenerator,
} from "@peculiar/x509";
import { fetchSafeHttpRequest } from "../../web/web-ssrf.js";
import type { RunSandboxEgressState } from "./run-sandbox-policy-resolver.js";
import { createRunSandboxEgressStateByIdResolver } from "./run-sandbox-policy-resolver.js";

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const EGRESS_TIMEOUT_MS = 15_000;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

class EgressResponseTooLargeError extends Error {}

interface EgressAuthority {
  url: URL;
  hostname: string;
  port: number;
  runId: string;
  finishHandshake?: () => void;
}

interface EgressTlsAuthority {
  caCertificate: string;
  certificateFor(hostname: string): Promise<{ cert: string; key: string }>;
}

export interface SandboxEgressProxy {
  url: string;
  caCertificate: string;
  closeRun(runId: string): Promise<void>;
  close(): Promise<void>;
}

/** The process-wide proxy shared by every strict Run in this API or worker. */
export async function createRunSandboxEgressProxy(input: {
  prisma: PrismaClient;
  secret: string;
  url: string;
  realtime?: Pick<RealtimeFanout, "subscribe">;
}): Promise<SandboxEgressProxy> {
  if (!input.secret) throw new Error("strict Docker computers require an egress proxy secret");
  let advertised: URL;
  try {
    advertised = new URL(input.url);
  } catch {
    throw new Error("SANDBOX_EGRESS_PROXY_URL must be an absolute HTTP URL");
  }
  if (
    advertised.protocol !== "http:" ||
    !advertised.hostname ||
    advertised.username ||
    advertised.password ||
    advertised.search ||
    advertised.hash ||
    (advertised.pathname !== "/" && advertised.pathname !== "")
  ) {
    throw new Error(
      "SANDBOX_EGRESS_PROXY_URL must be an HTTP origin without credentials or a path",
    );
  }
  const requestedPort = Number(advertised.port || 80);
  const resolveRun = createRunSandboxEgressStateByIdResolver(input.prisma);
  const proxy = await createSandboxEgressProxy({
    port: requestedPort,
    secret: input.secret,
    policy: async (runId) => (await resolveRun(runId))?.policy,
    resolveRun,
    realtime: input.realtime,
  });
  if (requestedPort === 0) advertised.port = new URL(proxy.url).port;
  return { ...proxy, url: advertised.href };
}

export function sandboxEgressToken(secret: string, computerId: string): string {
  return createHash("sha256").update(`ella-egress\0${secret}\0${computerId}`).digest("base64url");
}

function validToken(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function authenticatedRun(secret: string, authorization: string | undefined, query: URL): string {
  if (authorization?.startsWith("Basic ")) {
    try {
      const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
      const separator = decoded.indexOf(":");
      const runId = decoded.slice(0, separator);
      const token = decoded.slice(separator + 1);
      if (separator > 0 && validToken(token, sandboxEgressToken(secret, runId))) return runId;
    } catch {
      return "";
    }
    return "";
  }
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
  const runId = query.searchParams.get("run") ?? "";
  const token = bearer ?? query.searchParams.get("token") ?? "";
  return runId && validToken(token, sandboxEgressToken(secret, runId)) ? runId : "";
}

async function strictPolicy(
  resolve: (runId: string) => Promise<SandboxPolicy | undefined> | SandboxPolicy | undefined,
  runId: string,
): Promise<SandboxPolicy | undefined> {
  const policy = await resolve(runId);
  return policy?.profile === "strict" && policy.credentials.mode === "broker" ? policy : undefined;
}

function policyAllows(policy: SandboxPolicy, url: URL): boolean {
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  return policy.network.allowedTargets.some(
    (target) => target.host === url.hostname && (target.port === undefined || target.port === port),
  );
}

function allowedPorts(policy: SandboxPolicy, protocol: "http:" | "https:"): number[] {
  const fallback = protocol === "https:" ? 443 : 80;
  return [
    ...new Set(
      policy.network.allowedTargets.flatMap((target) =>
        target.port === undefined ? [fallback] : [target.port],
      ),
    ),
  ];
}

function authority(value: string): EgressAuthority {
  if (!value || /[\s/@?#]/.test(value)) throw new Error("CONNECT authority is invalid");
  const url = new URL(`https://${value}`);
  if (!url.hostname || url.username || url.password || url.pathname !== "/") {
    throw new Error("CONNECT authority is invalid");
  }
  const port = Number(url.port || 443);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("CONNECT port is invalid");
  }
  return { url, hostname: url.hostname.replace(/^\[|\]$/g, ""), port, runId: "" };
}

async function requestBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > MAX_REQUEST_BYTES) throw new Error("Request body is too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function requestHeaders(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headersDistinct)) {
    const key = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP_HEADERS.has(key) || key === "host") continue;
    headers[key] = value.join(", ");
  }
  return headers;
}

function responseHeaders(
  result: Awaited<ReturnType<typeof fetchSafeHttpRequest>>,
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of result.headers) {
    if (!HOP_BY_HOP_HEADERS.has(name)) headers[name] = value;
  }
  const cookies = result.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  return headers;
}

function writeResponse(
  response: ServerResponse,
  result: Awaited<ReturnType<typeof fetchSafeHttpRequest>>,
  policy: SandboxPolicy,
) {
  if (result.truncated) throw new EgressResponseTooLargeError();
  const headers = responseHeaders(result);
  const location = result.headers.get("location");
  if (location) {
    try {
      const target = new URL(location, result.url);
      if (target.username || target.password || !policyAllows(policy, target))
        delete headers.location;
    } catch {
      delete headers.location;
    }
  }
  response.writeHead(result.status, { ...headers, "content-length": result.body.byteLength });
  response.end(result.body);
}

async function createTlsAuthority(): Promise<EgressTlsAuthority> {
  const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const now = Date.now();
  const issuer = "CN=Ella Sandbox Egress CA";
  const ca = await X509CertificateGenerator.createSelfSigned({
    name: issuer,
    keys,
    notBefore: new Date(now - 60_000),
    notAfter: new Date(now + 7 * 24 * 60 * 60_000),
    extensions: [
      new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  });
  const cache = new Map<string, { cert: string; key: string }>();
  return {
    caCertificate: ca.toString("pem"),
    async certificateFor(hostname) {
      const cached = cache.get(hostname);
      if (cached) return cached;
      const leafKeys = (await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      )) as CryptoKeyPair;
      const leaf = await X509CertificateGenerator.create({
        subject: `CN=${hostname}`,
        issuer,
        publicKey: leafKeys.publicKey,
        signingKey: keys.privateKey,
        notBefore: new Date(Date.now() - 60_000),
        notAfter: new Date(Date.now() + 24 * 60 * 60_000),
        extensions: [
          new BasicConstraintsExtension(false, undefined, true),
          new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
          new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth], false),
          new SubjectAlternativeNameExtension([
            { type: isIP(hostname) ? "ip" : "dns", value: hostname },
          ]),
          await SubjectKeyIdentifierExtension.create(leafKeys.publicKey),
          await AuthorityKeyIdentifierExtension.create(ca),
        ],
      });
      const encoded = Buffer.from(
        await crypto.subtle.exportKey("pkcs8", leafKeys.privateKey),
      ).toString("base64");
      const issued = {
        cert: leaf.toString("pem"),
        key: `-----BEGIN PRIVATE KEY-----\n${encoded.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----\n`,
      };
      if (cache.size >= 512) cache.delete(cache.keys().next().value!);
      cache.set(hostname, issued);
      return issued;
    },
  };
}

export function createSandboxEgressProxy(input: {
  port?: number;
  secret: string;
  policy: (computerId: string) => Promise<SandboxPolicy | undefined> | SandboxPolicy | undefined;
  resolveRun?: (runId: string) => Promise<RunSandboxEgressState | undefined>;
  realtime?: Pick<RealtimeFanout, "subscribe">;
}): Promise<SandboxEgressProxy> {
  return new Promise((resolve, reject) => {
    void (async () => {
      const tlsAuthority = await createTlsAuthority();
      const sockets = new Set<Socket>();
      const socketsByRun = new Map<string, Set<Socket>>();
      const trackedSockets = new WeakSet<Socket>();
      const closedRuns = new Set<string>();
      const tunnels = new Map<number, EgressAuthority>();
      const runSubscriptions = new Map<string, Promise<() => Promise<void>>>();
      const unsubscribeRun = async (runId: string) => {
        const pending = runSubscriptions.get(runId);
        runSubscriptions.delete(runId);
        if (!pending) return;
        const unsubscribe = await pending;
        await bestEffort("unsubscribe Run egress cancellation signal", unsubscribe());
      };
      const closeRun = async (runId: string) => {
        closedRuns.add(runId);
        if (closedRuns.size > 4096) {
          const oldest = closedRuns.values().next().value;
          if (oldest !== undefined) closedRuns.delete(oldest);
        }
        for (const socket of socketsByRun.get(runId) ?? []) socket.destroy();
        socketsByRun.delete(runId);
        await unsubscribeRun(runId);
      };
      const trackRunSocket = (runId: string, socket: Socket) => {
        if (closedRuns.has(runId)) {
          socket.destroy();
          return;
        }
        if (trackedSockets.has(socket)) return;
        trackedSockets.add(socket);
        const owned = socketsByRun.get(runId) ?? new Set<Socket>();
        owned.add(socket);
        socketsByRun.set(runId, owned);
        socket.once("close", () => {
          owned.delete(socket);
          if (owned.size === 0 && socketsByRun.get(runId) === owned) {
            socketsByRun.delete(runId);
            void bestEffort("remove idle Run egress cancellation signal", unsubscribeRun(runId));
          }
        });
      };
      const resolveState = async (runId: string): Promise<RunSandboxEgressState | undefined> => {
        if (input.resolveRun) {
          const state = await input.resolveRun(runId);
          return state?.policy.profile === "strict" && state.policy.credentials.mode === "broker"
            ? state
            : undefined;
        }
        const policy = await strictPolicy(input.policy, runId);
        return policy ? { policy, threadId: "" } : undefined;
      };
      const subscribeRun = async (runId: string, state: RunSandboxEgressState) => {
        if (!input.realtime || !state.threadId || runSubscriptions.has(runId)) return;
        const pending = input.realtime.subscribe(`thread:${state.threadId}`, () => {
          void bestEffort(
            "check Run egress cancellation signal",
            (async () => {
              if (!input.resolveRun || (await input.resolveRun(runId))) return;
              await closeRun(runId);
            })(),
          );
        });
        runSubscriptions.set(runId, pending);
        const unsubscribe = await pending;
        if (closedRuns.has(runId)) {
          runSubscriptions.delete(runId);
          await bestEffort("unsubscribe cancelled Run egress signal", unsubscribe());
        }
      };
      const handleRequest = async (
        request: IncomingMessage,
        response: ServerResponse,
        target: URL,
        tunnel?: EgressAuthority,
      ) => {
        const signal = AbortSignal.timeout(EGRESS_TIMEOUT_MS);
        const socket = request.socket;
        const abort = () => socket.destroy();
        signal.addEventListener("abort", abort, { once: true });
        try {
          const runId =
            tunnel?.runId ??
            authenticatedRun(input.secret, request.headers["proxy-authorization"], target);
          if (!runId || closedRuns.has(runId)) {
            response.writeHead(407).end();
            return;
          }
          trackRunSocket(runId, socket);
          const state = await resolveState(runId);
          const policy = state?.policy;
          if (state) await subscribeRun(runId, state);
          if (
            !policy ||
            !policyAllows(policy, target) ||
            (tunnel &&
              (target.hostname !== tunnel.hostname ||
                Number(target.port || 443) !== tunnel.port ||
                target.protocol !== "https:"))
          ) {
            response.writeHead(403).end();
            return;
          }
          if (request.method !== "GET" && request.method !== "POST") {
            response.writeHead(405, { allow: "GET, POST" }).end();
            return;
          }
          target.searchParams.delete("run");
          target.searchParams.delete("token");
          const result = await fetchSafeHttpRequest(
            target.href,
            {
              method: request.method,
              headers: requestHeaders(request),
              ...(request.method === "POST" ? { body: await requestBody(request) } : {}),
            },
            {
              maxBytes: MAX_RESPONSE_BYTES,
              timeoutMs: EGRESS_TIMEOUT_MS,
              allowedPorts: allowedPorts(policy, target.protocol as "http:" | "https:"),
              signal,
            },
          );
          writeResponse(response, result, policy);
        } catch (error) {
          if (!response.headersSent) {
            response.writeHead(error instanceof EgressResponseTooLargeError ? 413 : 400).end();
          } else response.destroy();
        } finally {
          signal.removeEventListener("abort", abort);
        }
      };

      const inner: Server = createServer((request, response) => {
        const host = request.headers.host ?? "";
        let target: URL;
        try {
          target = new URL(`https://${host}${request.url ?? "/"}`);
        } catch {
          response.writeHead(400).end();
          return;
        }
        void handleRequest(
          request,
          response,
          target,
          request.socket.remotePort === undefined
            ? undefined
            : tunnels.get(request.socket.remotePort),
        );
      });
      const tlsServer = createTlsServer({
        minVersion: "TLSv1.2",
        ALPNProtocols: ["http/1.1"],
        SNICallback: (hostname, done) => {
          void tlsAuthority.certificateFor(hostname).then(
            (issued) => {
              try {
                done(null, createSecureContext({ cert: issued.cert, key: issued.key }));
              } catch (error) {
                done(error instanceof Error ? error : new Error("certificate context failed"));
              }
            },
            () => done(new Error("certificate issuance failed")),
          );
        },
      });
      tlsServer.on("secureConnection", (socket: TLSSocket) => {
        const tunnel = socket.remotePort === undefined ? undefined : tunnels.get(socket.remotePort);
        const sni = socket.servername;
        if (
          !tunnel ||
          typeof sni !== "string" ||
          sni.toLowerCase() !== tunnel.hostname.toLowerCase()
        ) {
          socket.destroy();
          return;
        }
        sockets.add(socket);
        socket.setTimeout(0);
        tunnel?.finishHandshake?.();
        socket.once("close", () => sockets.delete(socket));
        inner.emit("connection", socket);
      });
      tlsServer.on("tlsClientError", () => undefined);

      const server: Server = createServer((request, response) => {
        let target: URL;
        try {
          target = new URL(request.url ?? "/", "http://sandbox-egress");
          if (target.origin === "http://sandbox-egress") throw new Error("absolute URL required");
        } catch {
          response.writeHead(400).end();
          return;
        }
        void handleRequest(request, response, target);
      });
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => {
          sockets.delete(socket);
          if (socket.remotePort !== undefined) tunnels.delete(socket.remotePort);
        });
      });
      server.on("connect", (request, socket, head) => {
        const client = socket as Socket;
        client.resume();
        client.setTimeout(EGRESS_TIMEOUT_MS, () => client.destroy());
        void (async () => {
          try {
            const target = authority(request.url ?? "");
            const runId = authenticatedRun(
              input.secret,
              request.headers["proxy-authorization"],
              target.url,
            );
            const state = runId ? await resolveState(runId) : undefined;
            const policy = state?.policy;
            if (state) await subscribeRun(runId, state);
            if (!runId || closedRuns.has(runId)) {
              client.end(
                'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Ella"\r\n\r\n',
              );
              return;
            }
            if (!policy || !policyAllows(policy, target.url) || target.port !== 443) {
              client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
              return;
            }
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            client.setTimeout(0);
            target.runId = runId;
            trackRunSocket(runId, client);
            const handshakeSignal = deadlineSignal(EGRESS_TIMEOUT_MS);
            const abortHandshake = () => client.destroy();
            target.finishHandshake = () =>
              handshakeSignal.removeEventListener("abort", abortHandshake);
            handshakeSignal.addEventListener("abort", abortHandshake, { once: true });
            client.once("close", target.finishHandshake);
            if (client.remotePort !== undefined) tunnels.set(client.remotePort, target);
            if (head.length > 0) client.unshift(head);
            tlsServer.emit("connection", client);
          } catch {
            client.destroy();
          }
        })();
      });
      server.once("error", reject);
      server.listen(input.port ?? 7092, "0.0.0.0", () => {
        server.off("error", reject);
        const address = server.address();
        if (!address || typeof address === "string") {
          server.close();
          reject(new Error("sandbox egress proxy did not bind a TCP port"));
          return;
        }
        resolve({
          url: `http://127.0.0.1:${address.port}`,
          caCertificate: tlsAuthority.caCertificate,
          closeRun,
          close: async () => {
            for (const socket of sockets) socket.destroy();
            for (const runId of [...runSubscriptions.keys()]) await unsubscribeRun(runId);
            await new Promise<void>((done, fail) => {
              server.close((error) => (error ? fail(error) : done()));
              tlsServer.close();
              inner.close();
            });
          },
        });
      });
    })().catch(reject);
  });
}

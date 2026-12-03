import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AdapterContext,
  ConnectorCall,
  ConnectorEvent,
  ConnectorProvider,
  ConnectorTool,
  SecretStore,
} from "@ella/adapter-kit";
import { SecretStoreUnavailableError } from "@ella/adapter-kit";
import type { McpOAuthEnvField, McpServerHealthIssue } from "@ella/contracts";
import {
  isLocalhostOrLoopbackIp,
  mcpOAuthEnvReferences,
  resolveMcpOAuthEnv,
  resolveMcpOAuthFileTemplate,
} from "@ella/contracts";
import type { OrganizationIntegrationRelease } from "@ella/core";
import {
  effectiveOrganizationIntegrationCredentialStatus,
  organizationIntegrationModeFor,
} from "@ella/core";
import type { McpServer, mcpHttpRateLimitStore, PrismaClient, ThreadEvents } from "@ella/db";
import {
  availableInSpace,
  itemSecretIn,
  resolveOrganizationIntegrationGrantForSubject,
} from "@ella/db";
import { getLogger } from "@ella/logging";
import { sanitizedError } from "@ella/logging/monitoring";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  OAuthError,
  ServerError,
  TemporarilyUnavailableError,
  TooManyRequestsError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { catalogToolPrefix } from "../approvals/approval-effect.js";
import {
  ConnectorConnectionBusyError,
  withConnectorConnectionPermit,
} from "../integrations/connector-concurrency.js";
import {
  connectorFailureFromError,
  connectorFailureFromStatus,
} from "../integrations/connector-failure.js";
import type { createConnectorRequestAdmission } from "../integrations/connector-request-limits.js";
import {
  combineSignals,
  redactConnectorPayload,
  sanitizeConnectorError,
} from "../integrations/connector-safety.js";
import { appendToolCompletionAudit } from "../runs/turn/tool-completion-audit.js";
import { credentialDigest } from "../secrets/credential-digest.js";
import type { CatalogEntry } from "../tools/lazy-tool-catalog.js";
import {
  CATALOG_EXECUTE,
  CATALOG_SEARCH,
  catalogEntries,
  DIRECT_TOOL_LIMIT,
  executeLazyCatalogControl,
  isLazyCatalogControlRoute,
  lazyCatalogTools,
  loadCatalogEntry,
  resolveCatalogCall,
  UnknownCatalogToolError,
} from "../tools/lazy-tool-catalog.js";
import { isAdvertisedTool } from "../tools/tool-advertisement.js";
import { mcpToolAppResourceUri, readMcpApp } from "./mcp-app.js";
import type { McpCircuitBreaker, McpCircuitErrorKind } from "./mcp-circuit-breaker.js";
import { McpCircuitOpenError } from "./mcp-circuit-breaker.js";
import { closeMcpResource } from "./mcp-close.js";
import { UNAVAILABLE_TOOL, unavailableTool } from "./mcp-connector.tool-definition.js";
import { McpHttpRateLimitError, McpHttpRateLimits } from "./mcp-http-rate-limit.js";
import type { McpOAuthBroker, OAuthMaterial } from "./mcp-oauth.js";
import {
  accessTokenExpiresAt,
  launchArgSecrets,
  looksLikeSecretValue,
  McpReauthorizationRequiredError,
  oauthMaterialSecrets,
  TOKEN_REFRESH_SKEW_MS,
} from "./mcp-oauth.js";
import type { InstalledMcpBin } from "./mcp-package-installer.js";
import {
  DEFAULT_MCP_INSTALL_TIMEOUT_MS,
  defaultMcpPackagesRoot,
  ensureMcpPackage,
  isNpxCommand,
  parseNpxLaunch,
} from "./mcp-package-installer.js";
import type { McpServerHealthUpdate } from "./mcp-server-health.js";
import {
  MCP_DYNAMIC_REGISTRATION_UNSUPPORTED,
  needsMcpOAuthClient,
  recordMcpServerHealth,
} from "./mcp-server-health.js";
import { mcpToolAllowed } from "./mcp-tool-permissions.js";
import { McpSession, mcpStdioRefusal } from "./mcp-transport.js";
import { organizationCredentialMaterial } from "./organization-credential.js";
import type { RemoteTransportDependencies } from "./remote-mcp.js";
import { ConnectorRedirectError, isMcpSessionGoneError, mcpToolFields } from "./remote-mcp.js";

type SessionEntry = {
  session: McpSession;
  revision: number;
  material: OAuthMaterial;
  digest?: string;
  ref?: string;
  recordId?: string;
  /** For a process holding a renewable access token: when to replace it. */
  accessTokenExpiresAt?: number;
  organizationCredentialExpiresAt?: Date;
  /** Private directory holding the process's credential files; removed with the session. */
  credentialDir?: string;
  /** A local process, reaped after {@link McpConnectorOptions.idleMs} without use. */
  stdio: boolean;
  lastUsedAt: number;
  /** Resolved credential values the child may echo in errors or tool output. */
  launchSecrets?: string[];
};
class McpSecretChangedError extends Error {
  /** `missing`: the server's current secret record could not be read, which a retry rarely fixes. */
  constructor(readonly missing = false) {
    super("Secret changed during MCP connection; retry");
  }
}

type PendingSession = {
  revision: number;
  promise: Promise<McpSession>;
  invalidated?: boolean;
  ref?: string;
};

export const DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS = 30_000;
export const DEFAULT_MCP_STDIO_IDLE_MS = 15 * 60_000;
/** How long a run waits for one server's tool list before going on without it. */
export const DEFAULT_MCP_DISCOVERY_TIMEOUT_MS = 20_000;
/** After a failed discovery, runs skip the server for this long, doubling up to the max. */
const DISCOVERY_BACKOFF_MS = 30_000;
const DISCOVERY_BACKOFF_MAX_MS = 5 * 60_000;
/** A server that needs new credentials or a new address waits longer: retrying rarely
 * helps, but a failure that was only brief still gets another try. */
const RECONNECT_BACKOFF_MS = 60 * 60_000;

/** A server that did not list its tools within the discovery deadline. */
class McpDiscoveryTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`did not list its tools within ${Math.round(timeoutMs / 1000)}s`);
    this.name = "McpDiscoveryTimeoutError";
  }
}

/** Reject after `timeoutMs` without cancelling `promise`, which may finish in the background. */
function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new McpDiscoveryTimeoutError(timeoutMs)), timeoutMs);
  });
  // The losing side must not surface as an unhandled rejection.
  promise.catch(() => undefined);
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
/**
 * A failure the user resolves rather than a bug: `reconnect` needs new credentials or
 * config (each of which bumps the server's revision), including a host name that no
 * longer resolves, such as an expired tunnel; `unreachable` a host that is down. Both are
 * logged as warnings, so they stay out of error reporting.
 */
type ExpectedFailure = "reconnect" | "unreachable";
const UNREACHABLE_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function expectedFailure(error: unknown, depth = 0): ExpectedFailure | undefined {
  if (depth > 5 || !(error instanceof Error)) return undefined;
  if (error instanceof McpConnectFailure) return error.expected;
  // The credential changed again after the one reconnect; the next try reads the new one.
  if (
    error instanceof McpDiscoveryTimeoutError ||
    (error instanceof McpSecretChangedError && !error.missing)
  )
    return "unreachable";
  if (error instanceof McpReauthorizationRequiredError || error instanceof UnauthorizedError)
    return "reconnect";
  if (error instanceof StreamableHTTPError || error instanceof SseError) {
    // A timeout, rate limit or server error is the server's own outage.
    if (error.code === 408 || error.code === 429 || (error.code ?? 0) >= 500) return "unreachable";
    // A 4xx or a non-MCP body (often an HTML page) means the endpoint is not an MCP server.
    if (error.code === -1 || (error.code !== undefined && error.code >= 400 && error.code < 500))
      return "reconnect";
  }
  // On a live session the next connect renews the token, so only wait briefly.
  if (isRejectedTokenError(error)) return "unreachable";
  // JSON-RPC reserves -32000 to -32099 for server errors, such as a proxy's failed upstream.
  if (error instanceof McpError && error.code <= -32000 && error.code >= -32099)
    return "unreachable";
  if (error instanceof ConnectorRedirectError) return "reconnect";
  // The server's own OAuth endpoint failed or is overloaded; it usually recovers by itself.
  if (
    error instanceof ServerError ||
    error instanceof TemporarilyUnavailableError ||
    error instanceof TooManyRequestsError
  )
    return "unreachable";
  // The authorization server refused our client or grant, or cannot register a client at
  // all; the user signs in again or enters a pre-registered client.
  if (error instanceof OAuthError || needsMcpOAuthClient(error)) return "reconnect";
  const code = (error as { code?: unknown }).code;
  if (code === "ENOTFOUND") return "reconnect";
  if (typeof code === "string" && UNREACHABLE_CODES.has(code)) return "unreachable";
  const inner = error instanceof AggregateError ? error.errors : [error.cause];
  for (const cause of inner) {
    const kind = expectedFailure(cause, depth + 1);
    if (kind) return kind;
  }
  return undefined;
}

/** JSON-RPC codes a server answers with HTTP 200, not 401, for an access token it no longer
 * accepts before its stated expiry, so the SDK never refreshes it (RingCentral: -32302). */
const REJECTED_TOKEN_CODES = new Set([-32302]);

function isRejectedTokenError(error: unknown): boolean {
  return error instanceof McpError && REJECTED_TOKEN_CODES.has(error.code);
}

/** Whether a failed call left its session usable: the connection is still up and the
 * failure came from the server's own JSON-RPC error or the run's cancellation, not from the
 * transport or a token the server stopped accepting. A server silent for the whole tool
 * timeout is treated as hung and restarted. */
function keepsMcpSession(
  session: McpSession | undefined,
  error: unknown,
  signal: AbortSignal,
): boolean {
  if (!session?.open) return false;
  if (signal.aborted || error instanceof McpHttpRateLimitError) return true;
  return (
    error instanceof McpError &&
    error.code !== ErrorCode.RequestTimeout &&
    !isRejectedTokenError(error)
  );
}

/** A redacted connect failure that keeps whether it was expected, which its message loses. */
class McpConnectFailure extends Error {
  constructor(
    message: string,
    readonly expected: ExpectedFailure | undefined,
    readonly issue?: McpServerHealthIssue,
    readonly circuitKind?: McpCircuitErrorKind,
  ) {
    super(message);
    this.name = "McpConnectFailure";
  }
}

function circuitErrorKind(error: unknown, depth = 0): McpCircuitErrorKind {
  if (depth > 5 || !(error instanceof Error)) return "ignore";
  if (error instanceof McpConnectFailure) return error.circuitKind ?? "ignore";
  if (error instanceof McpHttpRateLimitError)
    return error.source === "upstream" ? "reachable" : "ignore";
  if (error instanceof StreamableHTTPError || error instanceof SseError) {
    const code = error.code ?? 0;
    if (code === 408 || code >= 500) return "outage";
    if (code >= 400) return "reachable";
  }
  if (error instanceof UnauthorizedError || error instanceof TooManyRequestsError)
    return "reachable";
  if (error instanceof McpError) {
    return error.code <= -32000 && error.code >= -32099 ? "outage" : "reachable";
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && UNREACHABLE_CODES.has(code)) return "outage";
  const causes = error instanceof AggregateError ? error.errors : [error.cause];
  for (const cause of causes) {
    const kind = circuitErrorKind(cause, depth + 1);
    if (kind !== "ignore") return kind;
  }
  return "ignore";
}

function healthIssue(error: unknown, depth = 0): McpServerHealthIssue | undefined {
  if (depth > 5 || !(error instanceof Error)) return undefined;
  if (error instanceof McpConnectFailure && error.issue) return error.issue;
  if (error instanceof McpCircuitOpenError) return "unavailable";
  if (error instanceof TooManyRequestsError) return "rate_limited";
  if (error instanceof StreamableHTTPError || error instanceof SseError) {
    if (error.code === 429) return "rate_limited";
    if (error.code === 401 || error.code === 403) return "auth_required";
    return expectedFailure(error) === "unreachable" ? "unavailable" : "degraded";
  }
  if (
    error instanceof McpReauthorizationRequiredError ||
    error instanceof UnauthorizedError ||
    (error instanceof McpSecretChangedError && error.missing) ||
    isRejectedTokenError(error) ||
    needsMcpOAuthClient(error) ||
    (error instanceof OAuthError && expectedFailure(error) === "reconnect")
  )
    return "auth_required";
  return (
    healthIssue(error.cause, depth + 1) ??
    (error.name === "TimeoutError" || expectedFailure(error) === "unreachable"
      ? "unavailable"
      : undefined)
  );
}

const remoteHealthMessages = {
  auth_required: connectorFailureFromStatus(401).message,
  rate_limited: connectorFailureFromStatus(429).message,
  unavailable: connectorFailureFromStatus(503).message,
  degraded: "Could not check this MCP server",
} satisfies Record<McpServerHealthIssue, string>;

function failedHealth(
  error: unknown,
  transport: string,
  diagnostic: string,
): McpServerHealthUpdate {
  const issue = healthIssue(error) ?? "degraded";
  const message =
    issue === "auth_required" && needsMcpOAuthClient(error)
      ? MCP_DYNAMIC_REGISTRATION_UNSUPPORTED
      : transport === "stdio"
        ? diagnostic
        : remoteHealthMessages[issue];
  return { status: "error", issue, message };
}

/** Whether a check after `since` (by this or another process) found the server working. */
function recoveredSince(
  server: { healthStatus?: string | null; healthCheckedAt?: Date | null },
  since: number,
): boolean {
  return server.healthStatus === "ok" && (server.healthCheckedAt?.getTime() ?? 0) > since;
}

/** Skip rewriting an unchanged health observation more often than this. */
const HEALTH_REWRITE_MS = 60_000;

export type McpConnectorOptions = {
  stdioEnabled?: boolean;
  allowedCommands?: string[];
  network?: RemoteTransportDependencies;
  httpRateLimitStore?: ReturnType<typeof mcpHttpRateLimitStore>;
  httpRequestAdmission?: ReturnType<typeof createConnectorRequestAdmission>;
  maxConcurrentOperations?: number;
  circuit?: McpCircuitBreaker;
  /** Audit sink for failed discovery. Without it the log line stays the only trace. */
  events?: Pick<ThreadEvents, "append" | "publishSpaceChange">;
  allowPrivateEndpoint?: boolean;
  /** The deployment's organization integration switch, so discovery hides what it refuses. */
  integrationHub?: OrganizationIntegrationRelease;
  /** Where `npx` packages are installed; see `defaultMcpPackagesRoot`. */
  packagesDir?: string;
  /** Upper bound for installing an `npx` package. */
  installTimeoutMs?: number;
  /** Upper bound for a stdio process to answer the MCP handshake, after any install. */
  startupTimeoutMs?: number;
  /** Stop a stdio process unused for this long; 0 keeps processes until the connector closes. */
  idleMs?: number;
  /** Parent for private per-process credential directories; defaults to the OS temp directory. */
  credentialTempRoot?: string;
  /** How long a run waits for one server's tool list; 0 waits for the transport's own timeouts. */
  discoveryTimeoutMs?: number;
};

function positiveInteger(value: string | undefined, allowZero = false): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && (allowZero ? parsed >= 0 : parsed > 0) ? parsed : undefined;
}

/** Stdio launch settings shared by the API and worker composition roots. */
export function mcpStdioOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Pick<
  McpConnectorOptions,
  "packagesDir" | "installTimeoutMs" | "startupTimeoutMs" | "idleMs" | "discoveryTimeoutMs"
> {
  return {
    packagesDir: defaultMcpPackagesRoot(env),
    installTimeoutMs:
      positiveInteger(env.MCP_STDIO_INSTALL_TIMEOUT_MS) ?? DEFAULT_MCP_INSTALL_TIMEOUT_MS,
    startupTimeoutMs:
      positiveInteger(env.MCP_STDIO_STARTUP_TIMEOUT_MS) ?? DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS,
    idleMs: positiveInteger(env.MCP_STDIO_IDLE_MS, true) ?? DEFAULT_MCP_STDIO_IDLE_MS,
    discoveryTimeoutMs:
      positiveInteger(env.MCP_DISCOVERY_TIMEOUT_MS, true) ?? DEFAULT_MCP_DISCOVERY_TIMEOUT_MS,
  };
}

/** Runtime MCP connector. Authorization is re-checked against the bot assignment on every call. */
/**
 * Stale allowlist entries are filtered out below with no error. Discovery already has the
 * live tool list, so compare once and warn when string allowlist names are missing from the
 * server. Non-string JSON values are ignored for both the missing list and the ratio.
 */
export function allowlistDrift(
  allowedTools: unknown,
  offered: Array<{ name: string }>,
): { missing: string[]; offered: number; stringAllowedCount: number } {
  const names = new Set(offered.map((tool) => tool.name));
  const allowed = Array.isArray(allowedTools) ? allowedTools : [];
  const stringAllowed = allowed.filter((name): name is string => typeof name === "string");
  return {
    missing: stringAllowed.filter((name) => !names.has(name)),
    offered: names.size,
    stringAllowedCount: stringAllowed.length,
  };
}

/** A server every agent may use acts as an assignment that allows all its tools. */
function sharedAssignment<Server extends { id: string }>(server: Server) {
  return { serverId: server.id, allowAllTools: true, allowedTools: [] as unknown, server };
}

function reportAllowlistDrift(
  assignment: { allowAllTools: boolean; allowedTools: unknown; server: { slug: string } },
  offered: Array<{ name: string }>,
  context: { spaceId: string; botId?: string },
): void {
  if (assignment.allowAllTools) return;
  const drift = allowlistDrift(assignment.allowedTools, offered);
  if (drift.missing.length === 0) return;
  getLogger().warn(
    `mcp allowlist drift on ${assignment.server.slug}: ${drift.missing.length}/${drift.stringAllowedCount} allowed tools are not offered (server offers ${drift.offered})`,
    {
      spaceId: context.spaceId,
      botId: context.botId,
      // Cap the list: the point is to name the drift, not to print an allowlist.
      missing: drift.missing.slice(0, 10),
    },
  );
}

/** Redact complete credential documents and values a process may quote separately. */
function credentialContentSecrets(content: string): string[] {
  const values = content.length >= 8 ? [content] : [];
  const visit = (value: unknown, key = ""): void => {
    if (typeof value === "string") {
      if (
        value.length >= 8 &&
        (/(secret|token|key|password|private|credential)/i.test(key) ||
          (value.length >= 16 && looksLikeSecretValue(value)))
      )
        values.push(value);
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) visit(child, key);
    }
  };
  try {
    visit(JSON.parse(content));
  } catch {
    for (const line of content.split(/\r?\n/).map((line) => line.trim())) {
      if (line.length >= 16 && looksLikeSecretValue(line)) values.push(line);
    }
  }
  return values;
}

/** Stop the process, then remove the credential files it was launched with. */
async function closeEntry(entry: { session: McpSession; credentialDir?: string }): Promise<void> {
  await closeMcpResource(() =>
    entry.session.close(async () => {
      if (entry.credentialDir)
        await rm(entry.credentialDir, { recursive: true, force: true }).catch(() => {
          // Filesystem errors can include credential paths; report only the failure.
          getLogger().warn("MCP credential file cleanup failed");
        });
    }),
  );
}

/**
 * Sessions are only valid for the identity they connected as. An organization server
 * also names its integration, so a personal row and a shared row that happen to share an
 * id can never address one session.
 */
export function mcpSessionKey(
  server: { id: string; integrationId?: string | null },
  context: { spaceId: string; userId: string },
): string {
  return `${server.id} ${server.integrationId ?? "personal"} ${context.spaceId} ${context.userId}`;
}

export class McpConnector implements ConnectorProvider {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly connecting = new Map<string, PendingSession>();
  private readonly probes = new Map<string, Promise<McpServerHealthUpdate>>();
  private readonly httpRateLimits: McpHttpRateLimits;
  /** Last discovery failure per session key, returned by the unavailable stand-in tool. */
  private readonly unavailable = new Map<string, string>();
  private readonly healthWrites = new Map<string, { value: string; at: number }>();
  /** Servers whose last discovery failed; runs skip them until `until`, per revision. */
  private readonly discoveryBackoff = new Map<
    string,
    { revision: number; since: number; until: number; delayMs: number; reason: string }
  >();
  /** Session keys whose npx package is being installed right now. */
  private readonly installing = new Set<string>();
  /** Organization grant decisions, one set per run so discovery does not re-resolve them. */
  private readonly organizationAccessByRun = new WeakMap<AbortSignal, Map<string, boolean>>();
  private reaper?: ReturnType<typeof setInterval>;
  private resolvedPackagesRoot?: string;
  private readonly inFlight = new WeakMap<McpSession, number>();
  private readonly expired = new WeakSet<McpSession>();
  // Discovery runs more than once per run: once up front, then again on every lazy
  // catalog access. Each attempt needs its own executionId.
  private discoverySeq = 0;
  private readonly unsubscribe: () => void;
  constructor(
    private readonly prisma: PrismaClient,
    private readonly secrets: SecretStore,
    private readonly options: McpConnectorOptions = {},
    private readonly oauth?: McpOAuthBroker,
  ) {
    this.httpRateLimits = new McpHttpRateLimits(options.httpRateLimitStore);
    this.unsubscribe =
      this.secrets.onChange?.((ref) => {
        for (const [key, entry] of this.sessions)
          if (entry.ref === ref) void this.evict(key).catch(() => undefined);
        for (const entry of this.connecting.values())
          if (entry.ref === ref) entry.invalidated = true;
      }) ?? (() => {});
  }

  describe() {
    return {
      id: "mcp",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: {
        discover: true,
        oauth: true,
        secretsBrokered: true,
        organizationSharing: "supported" as const,
      },
    };
  }

  async discoverTools(context: AdapterContext): Promise<ConnectorTool[]> {
    const startedAt = Date.now();
    let tools: ConnectorTool[];
    try {
      tools = await this.authorizedTools(context);
    } catch (error) {
      // The registry logs and drops a connector that throws, so the run would lose every
      // assigned server's tools with nothing in the thread to say so.
      await this.recordDiscoveryFailure(undefined, error, context, startedAt, []);
      throw error;
    }
    if (tools.length <= DIRECT_TOOL_LIMIT) return tools;
    // Keep wrappers off "mcp_": see lazyCatalogTools.
    return lazyCatalogTools(catalogToolPrefix("mcp"), "mcp", "MCP", catalogEntries(tools));
  }

  async resolveCall(
    call: ConnectorCall,
    context: AdapterContext,
  ): Promise<{ call: ConnectorCall; tool: ConnectorTool } | undefined> {
    if (!call.route && call.tool.startsWith("mcp__")) {
      const args = { id: call.tool, arguments: call.args };
      return resolveCatalogCall({ ...call, args }, await this.catalogFor(context, args));
    }
    // Wrappers have no resourceId; real tools always do.
    if (call.route?.resourceId || call.route?.toolName !== CATALOG_EXECUTE) return undefined;
    return resolveCatalogCall(call, await this.catalogFor(context, call.args));
  }

  /** Servers re-listed for a missing tool, per run (keyed by the run's signal). */
  private readonly relistedInRun = new WeakMap<AbortSignal, Set<string>>();

  /** The bot's catalog. Tool lists are cached per session, so a tool the cached lists lack
   * (added or renamed on the server since) lists its server again once per run before failing. */
  private async catalogFor(
    context: AdapterContext,
    lookup?: Record<string, unknown>,
  ): Promise<CatalogEntry[]> {
    const entries = catalogEntries(await this.authorizedTools(context));
    if (!lookup) return entries;
    try {
      loadCatalogEntry(entries, lookup);
      return entries;
    } catch (error) {
      if (!(error instanceof UnknownCatalogToolError)) return entries;
      // Only the server the id names re-lists, once per run, so typos and repeated guesses
      // never spend a server's rate limit on more listings.
      const id = String(lookup.id ?? "");
      const relisted = this.relistedInRun.get(context.signal) ?? new Set<string>();
      this.relistedInRun.set(context.signal, relisted);
      return catalogEntries(
        await this.authorizedTools(context, (serverId, slug) => {
          if (relisted.has(serverId)) return false;
          if (!id.startsWith(`${serverId}:`) && !id.startsWith(`mcp__${slug}__`)) return false;
          relisted.add(serverId);
          return true;
        }),
      );
    }
  }

  private async authorizedTools(
    context: AdapterContext,
    refresh: (serverId: string, slug: string) => boolean = () => false,
  ): Promise<ConnectorTool[]> {
    if (!context.botId) return [];
    const usable = { enabled: true, integrationId: null, ...availableInSpace(context) };
    const [assigned, shared, organizationAssigned] = await Promise.all([
      this.prisma.botMcpServer.findMany({
        where: {
          botId: context.botId,
          spaceId: context.spaceId,
          userId: context.userId,
          // A server no longer available in this space stays assigned but unused until it is again.
          server: usable,
        },
        include: { server: true },
      }),
      this.prisma.mcpServer.findMany({
        where: { ...usable, allBots: true, assignments: { none: { botId: context.botId } } },
      }),
      // Organization servers reach every member of the organization, so the assignment
      // is matched by agent and space, and the organization grant decides the rest.
      this.prisma.botMcpServer.findMany({
        where: {
          botId: context.botId,
          spaceId: context.spaceId,
          server: { enabled: true, integrationId: { not: null } },
        },
        include: {
          server: { include: { integration: { select: { organizationId: true } } } },
        },
      }),
    ]);
    const permitted = await Promise.all(
      organizationAssigned.map((assignment) => {
        const organizationId = assignment.server.integration?.organizationId;
        return organizationId
          ? this.organizationAccess(assignment.server, organizationId, context)
          : false;
      }),
    );
    const assignments = [
      ...assigned,
      ...shared.map(sharedAssignment),
      ...organizationAssigned.filter((_, index) => permitted[index]),
    ];
    const groups = await Promise.all(
      assignments.map(async (assignment): Promise<ConnectorTool[]> => {
        const startedAt = Date.now();
        const server = assignment.server;
        const key = this.sessionKey(server, context);
        const live = this.sessions.get(key)?.revision === server.revision;
        // As an idle connection that is closed and reopened would, a session nobody used for
        // `idleMs` lists again, so tools added without `list_changed` reach the next conversation.
        const idleMs = this.options.idleMs ?? DEFAULT_MCP_STDIO_IDLE_MS;
        const lastUsedAt = this.sessions.get(key)?.lastUsedAt;
        const idle = idleMs > 0 && lastUsedAt !== undefined && Date.now() - lastUsedAt >= idleMs;
        // A package still installing finishes in the background; this run goes on without it.
        if (!live && this.installing.has(key))
          return [
            unavailableTool(
              server,
              "it is still installing its package; its tools will be available on a later turn",
            ),
          ];
        // A server that just failed is not retried on every turn; a live session, a new
        // revision (the user changed it), or a later successful check recorded by any
        // process (e.g. Test connection in the API) ends the wait early.
        const backoff = this.discoveryBackoff.get(key);
        if (
          !live &&
          backoff?.revision === server.revision &&
          Date.now() < backoff.until &&
          !recoveredSince(server, backoff.since)
        )
          return [unavailableTool(server, backoff.reason)];
        let entry: SessionEntry | undefined;
        // Past the deadline this run stops waiting for its own tools/list request only;
        // the session and other calls on it carry on.
        const listing = new AbortController();
        try {
          const listed = await withDeadline(
            this.withSession(
              server,
              context,
              (session, signal) => {
                entry = this.sessions.get(key);
                return session.listTools({
                  signal: AbortSignal.any([signal, listing.signal]),
                  refresh: idle || refresh(assignment.serverId, server.slug),
                });
              },
              (result) => !result.cached,
            ),
            this.options.discoveryTimeoutMs ?? DEFAULT_MCP_DISCOVERY_TIMEOUT_MS,
          );
          this.discoveryBackoff.delete(key);
          this.unavailable.delete(key);
          // Only a listing the server answered says it is healthy; a cached one says nothing.
          if (!listed.cached)
            void this.recordHealth(
              assignment.server.id,
              { status: "ok", message: null, toolCount: listed.tools.length },
              { revision: server.revision },
            );
          reportAllowlistDrift(assignment, listed.tools, context);
          return listed.tools
            .filter((tool) => mcpToolAllowed(assignment, tool.name))
            .map((tool) => ({
              name: `mcp__${assignment.server.slug}__${tool.name}`,
              description: tool.description ?? tool.name,
              ...mcpToolFields(
                tool,
                server.transport === "stdio" ? undefined : server.endpoint,
                assignment.serverId,
              ),
              route: {
                connectorId: "mcp",
                resourceId: assignment.serverId,
                resourceRevision: assignment.server.revision,
                toolName: tool.name,
                catalogGroup: assignment.server.slug,
                appResourceUri: mcpToolAppResourceUri(tool),
              },
            }));
        } catch (error) {
          if (error instanceof McpDiscoveryTimeoutError) listing.abort(error);
          // Capture material before eviction so the audited reason stays redacted, the
          // same reason execute() captures it before callTool.
          const material = (entry ?? this.sessions.get(key))?.material;
          const secrets = [
            ...(material ? oauthMaterialSecrets(material) : []),
            ...((entry ?? this.sessions.get(key))?.launchSecrets ?? []),
          ];
          const reason = this.installing.has(key)
            ? "it is still installing its package; its tools will be available on a later turn"
            : sanitizeConnectorError(error, secrets);
          if (error instanceof ConnectorConnectionBusyError || error instanceof McpCircuitOpenError)
            return [unavailableTool(server, error.message)];
          // A single unavailable server must not hide tools from other connectors.
          // A cancelled run says nothing about the server.
          const expected = context.signal.aborted ? "unreachable" : expectedFailure(error);
          if (expected)
            getLogger().warn(`mcp discovery failed for server ${assignment.server.slug}`, {
              reason,
            });
          else
            getLogger().error(
              "mcp.discovery.failed",
              sanitizedError(error, (text) => sanitizeConnectorError(new Error(text), secrets)),
              {
                "connector.id": assignment.server.id,
              },
            );
          // Cleanup must not turn one server's failure into losing every server's tools.
          await this.evict(key).catch(() => undefined);
          this.unavailable.set(key, reason);
          // A cancelled run says nothing about the server, and an install that outlived the
          // deadline is still on its way.
          if (!context.signal.aborted && !this.installing.has(key)) {
            void this.recordHealth(
              assignment.server.id,
              failedHealth(error, server.transport, reason),
              { revision: server.revision },
            );
            const delayMs = Math.min(
              (backoff?.revision === server.revision ? backoff.delayMs * 2 : 0) ||
                DISCOVERY_BACKOFF_MS,
              DISCOVERY_BACKOFF_MAX_MS,
            );
            if (!this.options.circuit || circuitErrorKind(error) !== "outage")
              this.discoveryBackoff.set(key, {
                revision: server.revision,
                since: Date.now(),
                // Reconnecting or editing the server bumps its revision, and Test connection
                // records a recovery, so either ends this wait early.
                until:
                  error instanceof McpHttpRateLimitError
                    ? error.retryAt
                    : Date.now() + (expected === "reconnect" ? RECONNECT_BACKOFF_MS : delayMs),
                delayMs,
                reason,
              });
          }
          await this.recordDiscoveryFailure(
            assignment.server.slug,
            error,
            context,
            startedAt,
            secrets,
          );
          return [unavailableTool(assignment.server, reason)];
        }
      }),
    );
    return groups.flat().filter(isAdvertisedTool);
  }

  /**
   * Leave a failed discovery where every other tool outcome is already visible, as an
   * `agent.tool.completed` event with `outcome: "error"`. Losing a server's tools is
   * otherwise invisible: the run still ends `completed` and the model simply never sees
   * them. Discovery outside a run (settings, tool pickers) has no thread to attach to, so
   * there the log line stays the only trace.
   */
  private async recordDiscoveryFailure(
    slug: string | undefined,
    error: unknown,
    context: AdapterContext,
    startedAt: number,
    secrets: string[],
  ): Promise<void> {
    const events = this.options.events;
    if (!events || !context.runId || !context.botId) return;
    const run = await this.prisma.run
      .findUnique({ where: { id: context.runId }, select: { threadId: true } })
      .catch(() => null);
    if (!run) return;
    await appendToolCompletionAudit(
      { events },
      {
        spaceId: context.spaceId,
        threadId: run.threadId,
        botId: context.botId,
        runId: context.runId,
      },
      {
        name: slug ? `mcp__${slug}__discovery` : "mcp__discovery",
        executionId: `mcp-discovery-${slug ?? "all"}-${context.runId}-${this.discoverySeq++}`,
        durationMs: Date.now() - startedAt,
        error,
      },
      secrets,
    );
  }

  private async currentAssignment(serverId: string, context: AdapterContext) {
    const usable = { enabled: true, integrationId: null, ...availableInSpace(context) };
    const personal =
      (await this.prisma.botMcpServer.findFirst({
        where: {
          botId: context.botId,
          serverId,
          spaceId: context.spaceId,
          userId: context.userId,
          server: usable,
        },
        include: { server: true },
      })) ??
      (await this.prisma.mcpServer
        .findFirst({ where: { ...usable, id: serverId, allBots: true } })
        .then((server) => (server ? sharedAssignment(server) : null)));
    if (personal) return personal;
    const organizationAssigned = await this.prisma.botMcpServer.findFirst({
      where: {
        botId: context.botId,
        serverId,
        spaceId: context.spaceId,
        server: { enabled: true, integrationId: { not: null } },
      },
      include: {
        server: { include: { integration: { select: { organizationId: true } } } },
      },
    });
    const organizationId = organizationAssigned?.server.integration?.organizationId;
    if (
      organizationAssigned &&
      organizationId &&
      (await this.organizationAccess(organizationAssigned.server, organizationId, context))
    )
      return organizationAssigned;
    return null;
  }

  private async assertCurrentAssignment(
    serverId: string,
    toolName: string,
    expectedRevision: string | number | undefined,
    context: AdapterContext,
  ) {
    const live = await this.currentAssignment(serverId, context);
    if (!live || !mcpToolAllowed(live, toolName)) {
      throw new Error("MCP tool is not assigned to this bot");
    }
    if (expectedRevision !== undefined && expectedRevision !== live.server.revision) {
      throw new Error("MCP server changed; approve the tool request again");
    }
  }

  async *execute(call: ConnectorCall, context: AdapterContext): AsyncIterable<ConnectorEvent> {
    if (call.route?.connectorId !== "mcp") {
      yield { type: "error", message: `MCP route required for ${call.tool}` };
      return;
    }
    if (isLazyCatalogControlRoute(call.route)) {
      try {
        yield* executeLazyCatalogControl(
          call,
          await this.catalogFor(
            context,
            call.route.toolName === CATALOG_SEARCH ? undefined : call.args,
          ),
          (resolved) => this.execute(resolved, context),
        );
      } catch (error) {
        yield { type: "error", message: sanitizeConnectorError(error) };
      }
      return;
    }
    if (!call.route.resourceId) {
      yield { type: "error", message: `MCP route required for ${call.tool}` };
      return;
    }
    if (!context.botId) {
      yield { type: "error", message: "MCP tools require a bot context" };
      return;
    }
    const resourceId = call.route.resourceId;
    const expectedRevision = call.route.resourceRevision;
    const assignment = await this.currentAssignment(resourceId, context);
    if (assignment && call.route.toolName === UNAVAILABLE_TOOL) {
      const reason =
        this.unavailable.get(this.sessionKey(assignment.server, context)) ??
        "it could not be started";
      yield {
        type: "error",
        message: `MCP server "${assignment.server.name}" is unavailable: ${reason}`,
      };
      return;
    }
    if (!assignment || !mcpToolAllowed(assignment, call.route.toolName)) {
      yield { type: "error", message: "MCP tool is not assigned to this bot" };
      return;
    }
    if (
      call.route.resourceRevision !== undefined &&
      call.route.resourceRevision !== assignment.server.revision
    ) {
      yield { type: "error", message: "MCP server changed; approve the tool request again" };
      return;
    }
    // Capture material before callTool so a concurrent eviction/replace cannot
    // drop this call's OAuth secrets from model-visible redaction. Recompute via
    // oauthMaterialSecrets(material) so in-place token refresh stays covered.
    let material: OAuthMaterial | undefined;
    let launchSecrets: string[] = [];
    const sessionKey = this.sessionKey(assignment.server, context);
    let used: McpSession | undefined;
    try {
      const toolName = call.route.toolName;
      const result = await this.withSession(assignment.server, context, async (session, signal) => {
        used = session;
        material = this.sessions.get(sessionKey)?.material;
        launchSecrets = this.sessions.get(sessionKey)?.launchSecrets ?? [];
        await this.assertCurrentAssignment(resourceId, toolName, expectedRevision, context);
        return session.callTool(toolName, call.args, {
          signal,
          asker: {
            owner: context.runId ?? context.operationId,
            source: assignment.server.name,
            ask: context.askPerson,
          },
        });
      });
      const secrets = [...(material ? oauthMaterialSecrets(material) : []), ...launchSecrets];
      yield { type: "result", data: redactConnectorPayload(result, secrets) };
      const app = await readMcpApp(
        assignment.server.name,
        call.withApp ? call.route.appResourceUri : undefined,
        result,
        (uri) =>
          this.withSession(assignment.server, context, async (session, signal) => {
            await this.assertCurrentAssignment(resourceId, toolName, expectedRevision, context);
            return session.readResource(uri, { signal });
          }),
        secrets,
      );
      if (app) yield { type: "app", app };
    } catch (error) {
      const secrets = [...(material ? oauthMaterialSecrets(material) : []), ...launchSecrets];
      // Drop a broken, hung or unauthorized connection, so the next call reconnects. A
      // cancelled run or the server's own error leaves a stdio process and the server's
      // session state in place. A session another call already replaced stays replaced:
      // evicting the key then would close the fresh one.
      const replaced = used !== undefined && this.sessions.get(sessionKey)?.session !== used;
      if (
        !replaced &&
        !(error instanceof ConnectorConnectionBusyError) &&
        !(error instanceof McpCircuitOpenError) &&
        !keepsMcpSession(used, error, context.signal)
      )
        await this.evict(sessionKey);
      yield {
        type: "error",
        message: sanitizeConnectorError(error, secrets),
        ...(error instanceof McpHttpRateLimitError ||
        error instanceof ConnectorConnectionBusyError ||
        error instanceof McpCircuitOpenError
          ? { failure: connectorFailureFromError(error, false) }
          : {}),
      };
    }
  }

  /**
   * Launch (or reuse) a server once and list its tools, for the settings "Test connection"
   * and the check after a save. A live session in this process is reused; otherwise an
   * isolated session is started and stopped again. Concurrent probes of one server share a
   * result. The outcome is recorded as the server's health and returned.
   */
  probe(
    server: McpServer,
    context: { spaceId: string; userId: string; signal?: AbortSignal },
  ): Promise<McpServerHealthUpdate> {
    const timeoutMs =
      (this.options.installTimeoutMs ?? DEFAULT_MCP_INSTALL_TIMEOUT_MS) +
      (this.options.startupTimeoutMs ?? DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS) +
      30_000;
    const adapterContext: AdapterContext = {
      operationId: `mcp-probe-${server.id}`,
      traceId: `mcp-probe-${server.id}`,
      spaceId: context.spaceId,
      userId: context.userId,
      signal: combineSignals(context.signal, AbortSignal.timeout(timeoutMs)),
    };
    const key = this.sessionKey(server, adapterContext);
    const probeKey = `${key} ${server.revision}`;
    const pending = this.probes.get(probeKey);
    if (pending) return pending;
    const promise = this.runProbe(server, adapterContext, key).finally(() => {
      if (this.probes.get(probeKey) === promise) this.probes.delete(probeKey);
    });
    this.probes.set(probeKey, promise);
    return promise;
  }

  private async runProbe(
    server: McpServer,
    context: AdapterContext,
    key: string,
  ): Promise<McpServerHealthUpdate> {
    let secrets: string[] = [];
    let update: McpServerHealthUpdate;
    // A process this one already runs (or is starting) answers; never launch a second.
    const shared =
      this.sessions.get(key)?.revision === server.revision ||
      this.connecting.get(key)?.revision === server.revision;
    try {
      const toolCount = await this.withOperation(
        server,
        context,
        async (active) => {
          if (!shared)
            return this.freshToolCount(server, active, (values) => {
              secrets = values;
            });
          const listed = await this.useSession(server, active, (session, signal) => {
            const entry = this.sessions.get(key);
            secrets = [
              ...(entry ? oauthMaterialSecrets(entry.material) : []),
              ...(entry?.launchSecrets ?? []),
            ];
            return session.listTools({ signal, refresh: true });
          });
          return listed.tools.length;
        },
        { isProbe: true },
      );
      this.unavailable.delete(key);
      this.discoveryBackoff.delete(key);
      update = { status: "ok", message: null, toolCount };
    } catch (error) {
      if (error instanceof ConnectorConnectionBusyError) {
        return { status: "error", message: error.message, issue: "rate_limited" };
      }
      // Like discovery: a shared session that cannot list its tools is dropped.
      if (
        shared &&
        !(error instanceof McpHttpRateLimitError) &&
        !(error instanceof McpCircuitOpenError)
      )
        await this.evict(key).catch(() => undefined);
      update = failedHealth(error, server.transport, sanitizeConnectorError(error, secrets));
    }
    await this.recordHealth(server.id, update, { force: true, revision: server.revision });
    return update;
  }

  private async freshToolCount(
    server: McpServer,
    context: AdapterContext,
    onSecrets?: (values: string[]) => void,
  ): Promise<number> {
    const connected = await this.connectSession(server, context, () => undefined);
    onSecrets?.([...oauthMaterialSecrets(connected.material), ...(connected.launchSecrets ?? [])]);
    try {
      return (await connected.session.listTools({ signal: context.signal })).tools.length;
    } finally {
      await closeEntry(connected).catch(() => undefined);
    }
  }

  /**
   * Persist a health observation without ever failing the caller. Unchanged observations
   * are rewritten at most once a minute, so discovery on every turn is not a write each.
   * `revision` is the one observed: a sign-in or edit bumps it, and a slower observation of
   * the old revision must not replace the new one's health.
   */
  private async recordHealth(
    serverId: string,
    update: McpServerHealthUpdate,
    options: { force?: boolean; revision?: number } = {},
  ): Promise<void> {
    const value = JSON.stringify([
      update.status,
      update.issue ?? null,
      update.message ?? null,
      update.toolCount ?? null,
      options.revision ?? null,
    ]);
    const last = this.healthWrites.get(serverId);
    const now = Date.now();
    if (!options.force && last?.value === value && now - last.at < HEALTH_REWRITE_MS) return;
    this.healthWrites.set(serverId, { value, at: now });
    try {
      await recordMcpServerHealth(
        this.prisma,
        serverId,
        update,
        options.revision,
        this.options.events,
      );
    } catch {
      // Health is advisory; the recorder already logs.
    }
  }

  async close(): Promise<void> {
    this.unsubscribe();
    if (this.reaper) clearInterval(this.reaper);
    this.reaper = undefined;
    await Promise.allSettled([...this.probes.values()]);
    await Promise.allSettled([...this.connecting.values()].map(({ promise }) => promise));
    await Promise.all([...this.sessions.values()].map((entry) => closeEntry(entry)));
    this.sessions.clear();
    this.connecting.clear();
  }

  private packagesRoot(): string {
    this.resolvedPackagesRoot ??= this.options.packagesDir ?? defaultMcpPackagesRoot();
    return this.resolvedPackagesRoot;
  }

  private sessionKey(server: McpServer, context: AdapterContext): string {
    return mcpSessionKey(server, context);
  }

  /**
   * Whether this run's agent may reach an organization server. Grants are resolved once
   * per run: a revoked grant takes effect on the next run and on every new connection.
   */
  private async organizationAccess(
    server: McpServer,
    organizationId: string,
    context: AdapterContext,
  ): Promise<boolean> {
    if (!context.botId || !server.integrationId) return false;
    // A switch that is off hides the tools instead of failing them one by one.
    const mode = organizationIntegrationModeFor(this.options.integrationHub, organizationId);
    if (mode === "off") return false;
    if (mode === "shadow") return true;
    const key = `${server.integrationId} ${context.botId} ${context.spaceId} ${context.userId}`;
    const known = this.organizationAccessByRun.get(context.signal)?.get(key);
    if (known !== undefined) return known;
    let allowed = false;
    try {
      const decision = await resolveOrganizationIntegrationGrantForSubject(this.prisma, {
        organizationId,
        integrationId: server.integrationId,
        userId: context.userId,
        spaceId: context.spaceId,
        agentId: context.botId,
      });
      allowed = decision.allowed;
    } catch {
      // Not a member of that organization, or authorization could not be resolved: deny.
      getLogger().warn("mcp organization grant check failed", { "connector.id": server.id });
    }
    const decisions =
      this.organizationAccessByRun.get(context.signal) ?? new Map<string, boolean>();
    this.organizationAccessByRun.set(context.signal, decisions);
    decisions.set(key, allowed);
    return allowed;
  }

  /** Stop stdio processes nobody used for `idleMs`. Returns how many were stopped. */
  async reapIdle(now = Date.now()): Promise<number> {
    const idleMs = this.options.idleMs ?? DEFAULT_MCP_STDIO_IDLE_MS;
    if (idleMs <= 0) return 0;
    const idle = [...this.sessions].filter(
      ([, entry]) =>
        entry.stdio &&
        (this.inFlight.get(entry.session) ?? 0) === 0 &&
        now - entry.lastUsedAt >= idleMs,
    );
    for (const [key, entry] of idle) {
      if (
        this.sessions.get(key) === entry &&
        (this.inFlight.get(entry.session) ?? 0) === 0 &&
        now - entry.lastUsedAt >= idleMs
      )
        await this.evict(key).catch(() => undefined);
    }
    return idle.length;
  }

  private startReaper(): void {
    const idleMs = this.options.idleMs ?? DEFAULT_MCP_STDIO_IDLE_MS;
    if (this.reaper || idleMs <= 0) return;
    this.reaper = setInterval(
      () => void this.reapIdle().catch(() => undefined),
      Math.max(1_000, Math.min(idleMs / 2, 60_000)),
    );
    this.reaper.unref?.();
  }

  /**
   * Stop reusing a session. A session other calls are still using is closed by the last of
   * them (see withSession), so one failure never cuts off another bot's running call.
   */
  private async evict(sessionKey: string): Promise<void> {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return;
    this.sessions.delete(sessionKey);
    if ((this.inFlight.get(entry.session) ?? 0) > 0) {
      this.expired.add(entry.session);
      return;
    }
    await closeEntry(entry);
  }

  /**
   * Streamable HTTP servers answer 404 for a session they expired or lost on restart; many
   * (including the SDK's own "Server not initialized") answer 400 naming the session instead.
   * The request never ran there, so it is sent once more on a fresh session instead of failing.
   * While `use` runs, the session counts as active so the idle reaper leaves it alone.
   */
  /** The row fields a retried connection re-reads; an organization row is visible by organization. */
  private currentCredentialWhere(server: McpServer, context: AdapterContext) {
    return server.integrationId
      ? { id: server.id, revision: server.revision }
      : {
          id: server.id,
          revision: server.revision,
          integrationId: null,
          ...availableInSpace(context),
        };
  }

  private withSession<T>(
    server: McpServer,
    context: AdapterContext,
    use: (session: McpSession, signal: AbortSignal) => Promise<T>,
    didReach?: (result: T) => boolean,
  ): Promise<T> {
    return this.withOperation(server, context, (active) => this.useSession(server, active, use), {
      didReach,
    });
  }

  private withOperation<T>(
    server: McpServer,
    context: AdapterContext,
    operation: (active: AdapterContext) => Promise<T>,
    options: { isProbe?: boolean; didReach?: (result: T) => boolean } = {},
  ): Promise<T> {
    return withConnectorConnectionPermit(
      this.prisma,
      "mcp",
      server.id,
      this.options.maxConcurrentOperations,
      context.signal,
      (signal) => {
        const run = (currentSignal: AbortSignal) =>
          operation({ ...context, signal: currentSignal });
        const circuit = server.transport === "stdio" ? undefined : this.options.circuit;
        if (!circuit) return run(signal);
        return circuit.run(server, signal, circuitErrorKind, run, {
          didReach: options.didReach,
          recoveryProbe: options.isProbe
            ? undefined
            : {
                check: (currentSignal) =>
                  this.freshToolCount(server, { ...context, signal: currentSignal }),
                checked: async (toolCount) => {
                  await this.recordHealth(
                    server.id,
                    { status: "ok", toolCount },
                    { force: true, revision: server.revision },
                  );
                  this.discoveryBackoff.delete(this.sessionKey(server, context));
                },
              },
        });
      },
    );
  }

  private async useSession<T>(
    server: McpServer,
    context: AdapterContext,
    use: (session: McpSession, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const sessionKey = this.sessionKey(server, context);
    let retriedRotation = false;
    let retriedSessionLoss = false;
    for (;;) {
      let session: McpSession;
      try {
        session = await this.sessionFor(server, context);
        if (retriedRotation) {
          // A further rotation may have happened before this connection registered its ref.
          // Verify the adopted record once; a mismatch exhausts the existing retry budget.
          const current = await this.prisma.mcpServer.findFirst({
            where: this.currentCredentialWhere(server, context),
            select: { secretId: true, integrationId: true },
          });
          if (
            !current ||
            (current.integrationId === null &&
              (current.secretId ?? undefined) !== this.sessions.get(sessionKey)?.recordId)
          ) {
            await this.evict(sessionKey);
            throw new McpSecretChangedError();
          }
          server.secretId = current.secretId;
        }
      } catch (error) {
        // No tool has run yet: reconnect once with the current credentials.
        context.signal.throwIfAborted();
        if (retriedRotation || !(error instanceof McpSecretChangedError)) throw error;
        retriedRotation = true;
        // Cleanup may leave the old secret row readable after the server moved on.
        // Retry from its current pointer, rather than reconnecting with that old row.
        const current = await this.prisma.mcpServer.findFirst({
          where: this.currentCredentialWhere(server, context),
          select: { secretId: true },
        });
        if (!current) throw error;
        // Keep the caller's snapshot current too: execute reads the app resource
        // with this same object after the tool call has recovered its session.
        server.secretId = current.secretId;
        continue;
      }
      this.inFlight.set(session, (this.inFlight.get(session) ?? 0) + 1);
      // A session in use is never reaped as idle.
      const entry = this.sessions.get(sessionKey);
      const tracked = entry?.session === session ? entry : undefined;
      try {
        return await use(session, context.signal);
      } catch (error) {
        context.signal.throwIfAborted();
        if (retriedSessionLoss || !isMcpSessionGoneError(error)) throw error;
        retriedSessionLoss = true;
        // Stop reusing the expired session immediately, but let its other requests
        // receive their own responses before closing the shared SDK client.
        if (this.sessions.get(sessionKey)?.session === session) this.sessions.delete(sessionKey);
        this.expired.add(session);
      } finally {
        if (tracked) {
          tracked.lastUsedAt = Date.now();
        }
        const remaining = (this.inFlight.get(session) ?? 1) - 1;
        this.inFlight.set(session, remaining);
        if (remaining === 0 && this.expired.has(session))
          await closeEntry({ session, credentialDir: entry?.credentialDir });
      }
    }
  }

  private async sessionFor(server: McpServer, context: AdapterContext): Promise<McpSession> {
    const sessionKey = this.sessionKey(server, context);
    const existing = this.sessions.get(sessionKey);
    if (existing && existing.revision === server.revision) {
      if (
        existing.organizationCredentialExpiresAt &&
        effectiveOrganizationIntegrationCredentialStatus(
          "active",
          existing.organizationCredentialExpiresAt,
        ) === "expired"
      ) {
        await this.evict(sessionKey);
        return this.sessionFor(server, context);
      }
      existing.lastUsedAt = Date.now();
      // A stdio process reads its access token once at launch; relaunch it before the
      // token lapses so it starts with the renewed one.
      if (
        existing.accessTokenExpiresAt !== undefined &&
        Date.now() >= existing.accessTokenExpiresAt - TOKEN_REFRESH_SKEW_MS &&
        (this.inFlight.get(existing.session) ?? 0) === 0
      )
        await this.evict(sessionKey);
      // Every credential write stores a new record without bumping the revision, so a
      // different record means another process (an API or worker) changed the grant.
      else if (server.secretId && server.secretId !== existing.recordId)
        await this.evict(sessionKey);
      else if (existing.ref && existing.recordId) {
        try {
          const plaintext = await this.secrets.load(existing.ref, {
            recordId: existing.recordId,
            signal: context.signal,
          });
          if (credentialDigest(plaintext) !== existing.digest) await this.evict(sessionKey);
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof SecretStoreUnavailableError)) {
            await this.evict(sessionKey);
            throw error;
          }
          // Keep live sessions usable during a store outage. Never log the error:
          // provider errors can contain credential values or private response data.
          getLogger().warn("MCP secret revalidation failed; retaining the live session");
        }
      }
      // A fresh read can detect rotation and synchronously evict this entry.
      if (this.sessions.get(sessionKey) === existing) return existing.session;
      return this.sessionFor(server, context);
    }
    const pending = this.connecting.get(sessionKey);
    if (pending?.revision === server.revision) return pending.promise;
    if (pending) {
      await pending.promise.catch(() => undefined);
      await this.evict(sessionKey);
      return this.sessionFor(server, context);
    }
    if (existing) await this.evict(sessionKey);

    let connected: SessionEntry | undefined;
    const promise = this.connectSession(server, context, (ref, recordId, digest) => {
      const entry = this.connecting.get(sessionKey);
      if (entry?.promise === promise) entry.ref = ref;
      const live = this.sessions.get(sessionKey);
      if (live && live === connected) {
        live.ref = ref;
        live.recordId = recordId;
        live.digest = digest;
      }
    }).then(
      async ({
        session,
        material,
        ref,
        digest,
        recordId,
        accessTokenExpiresAt,
        organizationCredentialExpiresAt,
        credentialDir,
        launchSecrets,
      }) => {
        if (this.connecting.get(sessionKey)?.invalidated) {
          await closeEntry({ session, credentialDir });
          throw new McpSecretChangedError();
        }
        connected = {
          session,
          revision: server.revision,
          material,
          ref,
          digest,
          recordId,
          accessTokenExpiresAt,
          organizationCredentialExpiresAt,
          credentialDir,
          stdio: server.transport === "stdio",
          lastUsedAt: Date.now(),
          launchSecrets,
        };
        this.sessions.set(sessionKey, connected);
        if (connected.stdio) this.startReaper();
        return session;
      },
      (error: unknown) => {
        // connectSession has already closed the failed connection and sanitized its error.
        // Share the rotation result with every caller waiting on this connection.
        if (this.connecting.get(sessionKey)?.invalidated) throw new McpSecretChangedError();
        throw error;
      },
    );
    this.connecting.set(sessionKey, { revision: server.revision, promise });
    try {
      return await promise;
    } finally {
      if (this.connecting.get(sessionKey)?.promise === promise) this.connecting.delete(sessionKey);
    }
  }

  private async connectSession(
    server: McpServer,
    context: AdapterContext,
    onRef: (ref: string, recordId: string, digest?: string) => void,
  ): Promise<{
    session: McpSession;
    material: OAuthMaterial;
    ref?: string;
    digest?: string;
    recordId?: string;
    accessTokenExpiresAt?: number;
    organizationCredentialExpiresAt?: Date;
    credentialDir?: string;
    launchSecrets?: string[];
  }> {
    let session = new McpSession({ name: `ella-${server.slug}`, elicitation: true });
    let credentialDir: string | undefined;
    const launchSecrets: string[] = [];
    // Hoisted so a throw after the secret is decoded can still hand the material out.
    let material: OAuthMaterial | undefined;
    // What the process was handed; its stderr can echo any of it.
    try {
      // An organization server never holds a personal secret; it reads the active
      // credential of its integration, which the E2 lifecycle rotates and revokes.
      // The stored status stays "active" after expiresAt. That row is expired, the
      // same read the credential DTO uses, so the secret is not unsealed.
      const loadedOrganizationCredential = server.integrationId
        ? await this.prisma.organizationIntegrationCredential.findFirst({
            where: {
              integrationId: server.integrationId,
              status: "active",
              ciphertext: { not: null },
            },
            orderBy: { version: "desc" },
            select: { id: true, ciphertext: true, expiresAt: true },
          })
        : null;
      const organizationCredential =
        loadedOrganizationCredential?.ciphertext &&
        effectiveOrganizationIntegrationCredentialStatus(
          "active",
          loadedOrganizationCredential.expiresAt,
        ) === "active"
          ? loadedOrganizationCredential
          : null;
      if (server.integrationId && !organizationCredential?.ciphertext)
        throw new McpConnectFailure(
          "This integration has no active credential",
          "reconnect",
          "auth_required",
        );
      let secret = server.secretId
        ? await this.prisma.secret.findFirst({
            where: { id: server.secretId, ...itemSecretIn(context) },
          })
        : null;
      if (server.secretId && !secret) {
        // OAuth refresh replaces the secret without updating this run's server snapshot.
        const current = await this.prisma.mcpServer.findFirst({
          where: { id: server.id, revision: server.revision, ...availableInSpace(context) },
          select: { secretId: true },
        });
        // The server was edited, reconnected or removed from the space after this run read it.
        // Re-adding it keeps its revision, so only wait briefly.
        if (!current)
          throw new McpConnectFailure("MCP server changed while connecting", "unreachable");
        if (current.secretId) {
          secret = await this.prisma.secret.findFirst({
            where: { id: current.secretId, ...itemSecretIn(context) },
          });
        }
        if (!secret) throw new McpSecretChangedError(true);
      }
      const credential = secret
        ? { ref: secret.ciphertext, recordId: secret.id }
        : organizationCredential?.ciphertext
          ? { ref: organizationCredential.ciphertext, recordId: organizationCredential.id }
          : undefined;
      let ref = credential?.ref;
      let recordId = credential?.recordId;
      if (credential) onRef(credential.ref, credential.recordId);
      const plaintext = credential
        ? await this.secrets.load(credential.ref, {
            recordId: credential.recordId,
            signal: context.signal,
          })
        : undefined;
      let digest = plaintext === undefined ? undefined : credentialDigest(plaintext);
      material =
        plaintext === undefined
          ? {}
          : organizationCredential
            ? organizationCredentialMaterial(plaintext)
            : (JSON.parse(plaintext) as OAuthMaterial);
      const loaded = { material, ...(secret ? { secretId: secret.id } : {}) };
      // Rows saved before arguments moved into the secret still hold them in plaintext.
      const args = material.args ?? (Array.isArray(server.args) ? server.args.map(String) : []);
      launchSecrets.push(...launchArgSecrets(args));
      const env = { ...(material.env ?? {}) };
      const onPersisted = (record: { id: string; ref: string; material: OAuthMaterial }) => {
        ref = record.ref;
        recordId = record.id;
        digest = credentialDigest(JSON.stringify(record.material));
        onRef(ref, recordId, digest);
      };
      let accessTokenExpiresAtMs: number | undefined;
      if (server.transport === "stdio") {
        const command = String(server.command ?? "");
        // The allowlist names the configured launcher (`npx`), checked before any install.
        // Only a deployment change or an edit to the server fixes a refusal, so wait for one.
        const refusal = mcpStdioRefusal(command, this.options);
        if (refusal) throw new McpConnectFailure(refusal, "reconnect");
        const npx = parseNpxLaunch(command, args);
        if (!npx && isNpxCommand(command))
          throw new McpConnectFailure("This npx command isn't supported here", "reconnect");
        let installedBin: InstalledMcpBin | undefined;
        if (npx) {
          // Install outside the startup timeout, once per package, into the shared volume.
          // npm sees the server's literal settings (e.g. NPM_CONFIG_*), never a grant.
          const installEnv = Object.fromEntries(
            Object.entries(env).filter(
              ([, value]) => mcpOAuthEnvReferences(value).fields.length === 0,
            ),
          );
          const installKey = this.sessionKey(server, context);
          let installHealth: { value: string; at: number } | undefined;
          try {
            installedBin = await ensureMcpPackage(npx.spec, {
              root: this.packagesRoot(),
              binName: npx.binName,
              timeoutMs: this.options.installTimeoutMs,
              signal: context.signal,
              env: installEnv,
              onSettled: async () => {
                if (installHealth && this.healthWrites.get(server.id) === installHealth)
                  await this.recordHealth(
                    server.id,
                    { status: "unknown", message: null },
                    { force: true, revision: server.revision },
                  );
              },
              onInstall: () => {
                this.installing.add(installKey);
                const installing = { status: "installing", message: null } as const;
                void this.recordHealth(server.id, installing, {
                  force: true,
                  revision: server.revision,
                });
                installHealth = this.healthWrites.get(server.id);
              },
            });
          } finally {
            this.installing.delete(installKey);
          }
        }
        let launchEnv = env;
        const files = material.files ?? {};
        const references = [...Object.values(env), ...Object.values(files)].map(
          (value) => mcpOAuthEnvReferences(value).fields,
        );
        let values: Partial<Record<McpOAuthEnvField, string>> = {};
        if (references.some((fields) => fields.length > 0)) {
          // The host holds the OAuth grant; the process only sees the values it asks for.
          const provider = await this.oauth?.providerFor(server, context, loaded, onPersisted);
          const tokens = await provider?.tokens();
          const expiresAt = accessTokenExpiresAt(material.oauth);
          if (!tokens || (expiresAt !== undefined && Date.now() >= expiresAt))
            throw new McpReauthorizationRequiredError(server.id);
          values = {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            client_id: material.oauthClient?.client_id,
            client_secret: material.oauthClient?.client_secret,
            expires_at: expiresAt === undefined ? undefined : String(expiresAt),
            scope: tokens.scope ?? material.oauthClient?.scope,
            token_type: tokens.token_type,
          };
          launchEnv = resolveMcpOAuthEnv(env, values);
          if (
            tokens.refresh_token &&
            references.some(
              (fields) => fields.includes("access_token") || fields.includes("expires_at"),
            )
          )
            accessTokenExpiresAtMs = expiresAt;
        }
        const resolvedFiles = Object.entries(files).map(
          ([key, template]) => [key, resolveMcpOAuthFileTemplate(template, values, key)] as const,
        );
        for (const [key, template] of Object.entries(env)) {
          const value = launchEnv[key];
          if (mcpOAuthEnvReferences(template).fields.length > 0 && value && value.length >= 8)
            launchSecrets.push(value);
        }
        for (const [key, content] of resolvedFiles) {
          if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error("Invalid MCP credential file name");
          launchSecrets.push(...credentialContentSecrets(content));
        }
        if (resolvedFiles.length > 0) {
          // One private directory per launched process. A file path replaces an env value of
          // the same name; the API rejects such overlaps, so this is only a safe fallback.
          credentialDir = await mkdtemp(
            join(this.options.credentialTempRoot ?? tmpdir(), "ella-mcp-"),
          );
          const dir = credentialDir;
          const previousOnClose = session.client.onclose;
          session.client.onclose = () => {
            try {
              previousOnClose?.();
            } finally {
              void rm(dir, { recursive: true, force: true }).catch(() => undefined);
            }
          };
          launchEnv = { ...launchEnv };
          for (const [key, content] of resolvedFiles) {
            const path = join(credentialDir, key);
            await writeFile(path, content, { mode: 0o600 });
            launchEnv[key] = path;
          }
        }
        await session.connectStdio({
          command,
          args: npx ? npx.binArgs : args,
          installedBin,
          env: launchEnv,
          allowedCommands: this.options.allowedCommands ?? [],
          signal: context.signal,
          timeoutMs: this.options.startupTimeoutMs ?? DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS,
        });
      } else {
        const url = server.endpoint;
        if (!url) throw new Error("MCP endpoint is required");
        const endpoint = new URL(url);
        const localHttp =
          endpoint.protocol === "http:" && isLocalhostOrLoopbackIp(endpoint.hostname);
        const allowPrivateEndpoint = this.options.allowPrivateEndpoint === true;
        const authProvider =
          !localHttp && this.oauth
            ? await this.oauth.providerFor(server, context, loaded, onPersisted)
            : undefined;
        const staticToken = material.secret
          ? material.secret.startsWith("Bearer ")
            ? material.secret
            : `Bearer ${material.secret}`
          : undefined;
        const headers = {
          ...(material.headers ?? {}),
          ...(staticToken ? { Authorization: staticToken } : {}),
        };
        const beforeEndpointSend = await this.options.httpRequestAdmission?.(server);
        const connect = () =>
          session.connectRemote({
            url,
            urlPolicy: {
              allowHttpLocalhost: localHttp,
              allowLocalHttpCredentials: localHttp,
              allowPrivateEndpoint,
            },
            transport: server.transport === "sse" ? "sse" : "streamable-http",
            allowLegacySse: server.transport === "sse",
            headerPolicy: { headers },
            fallbackToSse: false,
            authProvider,
            wrapEndpointFetch: (fetch, origin) => this.httpRateLimits.wrap(fetch, origin, server),
            beforeEndpointSend,
            network: this.options.network,
            signal: context.signal,
          });
        try {
          await connect();
        } catch (error) {
          if (!authProvider || !isRejectedTokenError(error)) throw error;
          await authProvider.replaceRejectedToken();
          await closeMcpResource(() => session.close());
          session = new McpSession({ name: `ella-${server.slug}`, elicitation: true });
          await connect();
        }
      }
      return {
        session,
        material,
        ref,
        digest,
        recordId,
        accessTokenExpiresAt: accessTokenExpiresAtMs,
        organizationCredentialExpiresAt: organizationCredential?.expiresAt ?? undefined,
        credentialDir,
        launchSecrets,
      };
    } catch (error) {
      await closeEntry({ session, credentialDir }).catch(() => undefined);
      // Redact here, while the material is still in hand. This one rejection is handed
      // to every caller waiting on the same pending connect, and none of them can see
      // the secrets: the session never reached `sessions`. Sanitizing per caller would
      // cover only whoever looked first.
      if (!material) throw error;
      if (
        error instanceof McpReauthorizationRequiredError ||
        error instanceof McpHttpRateLimitError
      )
        throw error;
      throw new McpConnectFailure(
        sanitizeConnectorError(error, [...oauthMaterialSecrets(material), ...launchSecrets]),
        isRejectedTokenError(error) ? "reconnect" : expectedFailure(error),
        healthIssue(error),
        circuitErrorKind(error),
      );
    }
  }
}

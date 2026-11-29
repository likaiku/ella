import type { AuditEvent } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import {
  auditEventDto,
  auditEventRetentionDays,
  createRetentionPruner,
  pruneAuditEvents,
  runAsSystem,
} from "@ella/db";
import { getLogger } from "@ella/logging";

/**
 * Rows are written outside transactions, but instances commit a moment apart. Forwarding only
 * events older than this keeps a late commit from landing behind the cursor.
 */
const SETTLE_MS = 60_000;
const BATCH_SIZE = 500;
const MAX_BATCHES_PER_PASS = 10;
const MAX_BACKOFF_MS = 60 * 60_000;
const TIMEOUT_MS = 10_000;
/** The cursor's last events, shown as what the receiver most recently got. */
const RECENT_DELIVERED = 10;

export interface AuditLogConfig {
  retentionDays: number;
  webhook?: { url: string; authorization?: string };
}

/** What the admin console shows about forwarding: its configuration and where the cursor is. */
export interface AuditForwardingStatus {
  configured: boolean;
  /** Only the receiver's host: a webhook URL can carry a token in its path or query. */
  destinationHost: string | null;
  authorizationConfigured: boolean;
  retentionDays: number;
  lastForwardedAt: string | null;
  lastEventId: string | null;
  failures: number;
  nextAttemptAt: string | null;
  /** Events past the settle window and still behind the cursor. */
  pending: number;
  /** The events the cursor last passed, newest first. */
  recent: Pick<AuditEvent, "id" | "createdAt" | "action" | "outcome" | "actorLabel">[];
}

export type AuditTestDelivery = { ok: true } | { ok: false; status?: number; error: string };

export function auditLogConfig(env: NodeJS.ProcessEnv = process.env): AuditLogConfig {
  const url = env.AUDIT_LOG_WEBHOOK_URL?.trim();
  const authorization = env.AUDIT_LOG_WEBHOOK_AUTHORIZATION?.trim();
  if (url && new URL(url).protocol !== "https:" && !isLoopback(new URL(url).hostname))
    throw new Error("AUDIT_LOG_WEBHOOK_URL must be an https URL");
  return {
    retentionDays: auditEventRetentionDays(env),
    ...(url ? { webhook: { url, ...(authorization ? { authorization } : {}) } } : {}),
  };
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** Prunes past retention and forwards new events, for the elected reconciler's tick. */
export function createAuditLogReconciler(
  prisma: Pick<PrismaClient, "auditEvent" | "auditEventForwarding">,
  config: AuditLogConfig,
  options: { fetch?: typeof fetch; now?: () => Date; intervalMs?: number } = {},
): () => Promise<void> {
  const now = options.now ?? (() => new Date());
  const prune = createRetentionPruner(
    "audit.event",
    (at) =>
      runAsSystem("prune the audit log", () => pruneAuditEvents(prisma, config.retentionDays, at)),
    { now, intervalMs: options.intervalMs },
  );
  const forward = config.webhook
    ? createAuditEventForwarder(prisma, config.webhook, { fetch: options.fetch, now })
    : undefined;
  return async () => {
    const results = await Promise.allSettled([prune(), forward?.()]);
    for (const result of results)
      if (result.status === "rejected")
        getLogger().error("audit.event.reconcile_failed", result.reason);
  };
}

/**
 * Posts events oldest first as JSON Lines, at least once: a receiver dedupes by `id`. A failed
 * post keeps the cursor and retries with backoff.
 */
export function createAuditEventForwarder(
  prisma: Pick<PrismaClient, "auditEvent" | "auditEventForwarding">,
  webhook: NonNullable<AuditLogConfig["webhook"]>,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): () => Promise<void> {
  const send = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  return () =>
    runAsSystem("forward the audit log", async () => {
      const at = now();
      const state = await prisma.auditEventForwarding.upsert({
        where: { id: "default" },
        create: { id: "default" },
        update: {},
      });
      if (state.nextAttemptAt && state.nextAttemptAt > at) return;
      let cursor =
        state.lastCreatedAt && state.lastEventId
          ? { createdAt: state.lastCreatedAt, id: state.lastEventId }
          : undefined;
      const settled = new Date(at.getTime() - SETTLE_MS);
      for (let batch = 0; batch < MAX_BATCHES_PER_PASS; batch++) {
        const rows = await prisma.auditEvent.findMany({
          where: {
            createdAt: { lt: settled },
            ...(cursor
              ? {
                  OR: [
                    { createdAt: { gt: cursor.createdAt } },
                    { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: BATCH_SIZE,
        });
        if (!rows.length) return;
        const failure = await post(
          send,
          webhook,
          rows.map((row) => JSON.stringify(auditEventDto(row))),
        );
        if (!failure.ok) {
          const failures = state.failures + 1;
          await prisma.auditEventForwarding.update({
            where: { id: "default" },
            data: {
              failures,
              nextAttemptAt: new Date(
                at.getTime() + Math.min(30_000 * 2 ** (failures - 1), MAX_BACKOFF_MS),
              ),
            },
          });
          getLogger().warn("audit.event.forward_failed", {
            "audit.event.forward.failures": failures,
            "audit.event.forward.reason": failure.reason,
          });
          return;
        }
        const last = rows.at(-1)!;
        cursor = { createdAt: last.createdAt, id: last.id };
        state.failures = 0;
        await prisma.auditEventForwarding.update({
          where: { id: "default" },
          data: {
            lastCreatedAt: last.createdAt,
            lastEventId: last.id,
            failures: 0,
            nextAttemptAt: null,
          },
        });
        if (rows.length < BATCH_SIZE) return;
      }
    });
}

/**
 * Where forwarding stands, for the admin console: the deployment's configuration, the cursor,
 * and the events the cursor last passed, which is what the receiver most recently received.
 */
export async function auditForwardingStatus(
  prisma: Pick<PrismaClient, "auditEvent" | "auditEventForwarding">,
  config: AuditLogConfig,
  options: { now?: () => Date } = {},
): Promise<AuditForwardingStatus> {
  const now = options.now ?? (() => new Date());
  const settled = new Date(now().getTime() - SETTLE_MS);
  const { failures, lastCreatedAt, lastEventId, nextAttemptAt } = await runAsSystem(
    "read audit log forwarding",
    async () =>
      (await prisma.auditEventForwarding.findUnique({ where: { id: "default" } })) ?? {
        failures: 0,
        lastCreatedAt: null,
        lastEventId: null,
        nextAttemptAt: null,
      },
  );
  const cursor =
    lastCreatedAt && lastEventId ? { createdAt: lastCreatedAt, id: lastEventId } : null;
  const [pending, recent] = await runAsSystem("read audit log forwarding", () =>
    Promise.all([
      prisma.auditEvent.count({
        where: {
          createdAt: { lt: settled },
          ...(cursor
            ? {
                OR: [
                  { createdAt: { gt: cursor.createdAt } },
                  { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                ],
              }
            : {}),
        },
      }),
      cursor
        ? prisma.auditEvent.findMany({
            where: {
              createdAt: { lt: settled },
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lte: cursor.id } },
              ],
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: RECENT_DELIVERED,
          })
        : [],
    ]),
  );
  return {
    configured: Boolean(config.webhook),
    destinationHost: config.webhook ? new URL(config.webhook.url).host : null,
    authorizationConfigured: Boolean(config.webhook?.authorization),
    retentionDays: config.retentionDays,
    lastForwardedAt: lastCreatedAt?.toISOString() ?? null,
    lastEventId: lastEventId ?? null,
    failures,
    nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
    pending,
    recent: recent.map((row) => {
      const event = auditEventDto(row);
      return {
        id: event.id,
        createdAt: event.createdAt,
        action: event.action,
        outcome: event.outcome,
        actorLabel: event.actorLabel,
      };
    }),
  };
}

/**
 * Sends one event the receiver can tell apart from the log, so an operator can prove the
 * endpoint accepts a post before relying on it. It moves no cursor and records no failure.
 */
export async function sendAuditTestEvent(
  webhook: NonNullable<AuditLogConfig["webhook"]>,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<AuditTestDelivery> {
  const at = (options.now ?? (() => new Date()))();
  const line = JSON.stringify({
    id: `test-${at.toISOString()}`,
    createdAt: at.toISOString(),
    organizationId: null,
    scope: "platform",
    spaceId: null,
    spaceName: null,
    actorType: "system",
    actorId: null,
    actorLabel: null,
    action: "audit.forwarding.test",
    targetType: "webhook",
    targetId: null,
    targetLabel: null,
    outcome: "success",
    runId: null,
    threadId: null,
    ip: null,
    userAgent: null,
    metadata: { test: true },
  });
  const result = await post(options.fetch ?? fetch, webhook, [line]);
  return result.ok
    ? { ok: true }
    : { ok: false, ...(result.status ? { status: result.status } : {}), error: result.reason };
}

type PostResult = { ok: true } | { ok: false; reason: string; status?: number };

/** Why a post failed, or that the receiver accepted it. */
async function post(
  send: typeof fetch,
  webhook: NonNullable<AuditLogConfig["webhook"]>,
  lines: string[],
): Promise<PostResult> {
  try {
    const response = await send(webhook.url, {
      method: "POST",
      headers: {
        "content-type": "application/x-ndjson",
        ...(webhook.authorization ? { authorization: webhook.authorization } : {}),
      },
      body: `${lines.join("\n")}\n`,
      // A redirect would resend the events, and possibly the credential, somewhere unconfigured.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok
      ? { ok: true }
      : { ok: false, reason: `status ${response.status}`, status: response.status };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.name : "error" };
  }
}

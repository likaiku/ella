import type {
  AuditEvent,
  AuditEventFilter,
  AuditEventListInput,
  AuditEventMetadata,
  AuditEventPage,
  AuditOutcome,
} from "@ella/contracts";
import {
  AuditActorTypeSchema,
  AuditEventMetadataSchema,
  AuditOutcomeSchema,
  AuthorizationPermissionSchema,
  PLATFORM_AUDIT_ORGANIZATION_ID,
  sensitivePayloadKey,
} from "@ella/contracts";
import {
  evaluateAuthorization,
  mergeAuthorizationPermissions,
  systemRolePermissions,
} from "@ella/core";
import { getLogger, redactSensitiveText } from "@ella/logging";
import { GUEST_ROLE, ownedOrganizationId } from "../billing/billing.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { JsonObject, readJsonColumn, warnJsonColumnOnce } from "../database/json-column.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { parseRetentionDays } from "../history/retention-days.js";
import { organizationRole } from "../spaces/organization-members.js";
import {
  auditEventMetadata,
  securityEventMetadata,
  securityRequestCaller,
} from "./security-events.js";

type AuditEventDb = Pick<PrismaClient, "auditEvent" | "space" | "user" | "member">;
type AuditEventRow = Prisma.AuditEventGetPayload<object>;

export interface AuditEventInput {
  /** A stable dotted name, such as `tool.call` or `space.deleted`. */
  action: string;
  actor:
    | { type: "user"; id: string }
    | { type: "bot"; id: string; label: string }
    | { type: "system"; label?: string };
  /** The space acted in; its organization owns the event. */
  spaceId?: string | null;
  /**
   * The person whose vault holds the item the event names: the acting user, or the run's for a
   * bot's use. It decides whether the event may name the item; only an account vault item's event
   * goes on to their own organization.
   */
  userId?: string;
  /** For a space that may already be gone. Without either, a user's event goes to each of their organizations. */
  /** A platform event is one platform row, never copied to an organization. */
  scope?: "organization" | "platform";
  organizationId?: string;
  spaceName?: string;
  target?: { type: string; id?: string | null; label?: string | null };
  outcome?: AuditOutcome;
  runId?: string | null;
  threadId?: string | null;
  /** Identifiers, kinds, and outcomes. Content-like keys and non-scalar values are dropped. */
  metadata?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * Where an event about a vault item lands and what it says there, the one place this is decided.
 * - A Space vault item (`scope: "space"`), whatever the event: rows only in the Space's
 *   organization, naming the item, its username or its site only when the acting person is a full
 *   member of it; for a guest, or someone who has left, the row keeps just these fields and no
 *   target label. No row goes to any other organization.
 * - An account vault item is its person's own. Their own action on it lands only in their own
 *   organization, or withheld in the Space's when they own none. A bot's use of it in a Space run
 *   lands in the Space's organization, withheld for a guest, who also gets the named row, without
 *   the Space's name, in the oldest organization they own.
 * - Without a vault scope (an older client), an event in a Space is treated as a Space vault item.
 */
const VAULT_TARGETS = new Set(["vault_credential", "bot_secret"]);
const VAULT_FIELDS_FOR_OTHERS = new Set(["procedure", "kind", "scope", "tool"]);

let store: AuditEventDb | undefined;

/** Composition roots install the database once; until then events only reach the log on failure. */
export function installAuditEventStore(db: AuditEventDb | undefined): void {
  store = db;
}

/**
 * What became of one append. `unavailable` means no store is installed (tests, tooling);
 * `failed` means an installed store refused the write, which a caller about to run a side
 * effect must treat as a refusal to run it unrecorded.
 */
export type AuditEventWrite = "recorded" | "unavailable" | "failed";

/**
 * Append one audit event. Never throws: the action it records already happened. A failed
 * write logs the whole event, so the record still reaches the log sink.
 */
export async function recordAuditEvent(input: AuditEventInput): Promise<AuditEventWrite> {
  const db = store;
  if (!db) return "unavailable";
  const caller = input.actor.type === "user" ? securityRequestCaller() : undefined;
  try {
    const recorded = await runAsSystem("append an audit event", async () => {
      const rows = await auditRows(db, input, caller);
      if (!rows.length) return false;
      await db.auditEvent.createMany({ data: rows });
      return true;
    });
    return recorded ? "recorded" : "failed";
  } catch (error) {
    getLogger().error("audit.event.write_failed", error, {
      "audit.event.action": input.action,
      "audit.event.actor": `${input.actor.type}:${"id" in input.actor ? input.actor.id : ""}`,
      "audit.event.space_id": input.spaceId ?? input.organizationId ?? undefined,
      "audit.event.target": input.target
        ? `${input.target.type}:${input.target.id ?? ""}`
        : undefined,
      "audit.event.outcome": input.outcome ?? "success",
      "audit.event.run_id": input.runId ?? undefined,
      "audit.event.metadata": auditEventMetadata(input.action, input.metadata),
    });
    return "failed";
  }
}

/** Whether the database accepted the event; lets callers retry without suppressing a use. */
export async function tryRecordAuditEvent(input: AuditEventInput): Promise<boolean> {
  return (await recordAuditEvent(input)) === "recorded";
}

/**
 * Append an event inside a transaction the caller already opened, so the work it describes and
 * its record commit together. A refused write throws: the caller's transaction rolls back, which
 * is how a side effect is refused rather than applied without a record.
 */
export async function recordAuditEventInTransaction(
  tx: Prisma.TransactionClient,
  input: AuditEventInput,
): Promise<void> {
  // Audit rows are writable as system only; the caller's transaction keeps its own settings
  // otherwise, and the bypass is turned back off before it returns.
  await runAsSystemInTransaction(tx, "append an audit event in its transaction", async () => {
    const rows = await auditRows(tx, input, undefined);
    if (!rows.length)
      throw new Error(`The audit event ${input.action} found no organization to record in.`);
    await tx.auditEvent.createMany({ data: rows });
  });
}

async function auditRows(
  db: AuditEventDb,
  input: AuditEventInput,
  caller: { ip?: string; userAgent?: string } | undefined,
): Promise<Prisma.AuditEventCreateManyInput[]> {
  const { actor } = input;
  const metadata = auditEventMetadata(input.action, input.metadata);
  // The person the event is about: the acting user, or a user something was done to.
  const personId =
    actor.type === "user"
      ? actor.id
      : input.target?.type === "user"
        ? (input.target.id ?? undefined)
        : undefined;
  const [space, user, memberships] = await Promise.all([
    input.spaceId
      ? db.space.findUnique({
          where: { id: input.spaceId },
          select: { organizationId: true, name: true },
        })
      : null,
    personId ? db.user.findUnique({ where: { id: personId }, select: { email: true } }) : null,
    !input.spaceId && !input.organizationId && personId && input.scope !== "platform"
      ? // A guest's own account events are not the business of the organizations that invited them.
        db.member.findMany({
          where: { userId: personId, role: { not: GUEST_ROLE } },
          select: { organizationId: true },
        })
      : [],
  ]);
  // The person whose vault holds the item (see VAULT_TARGETS), when the event is about one.
  const owner =
    VAULT_TARGETS.has(input.target?.type ?? "") && !input.organizationId
      ? (input.userId ?? personId)
      : undefined;
  // Only an account vault item is its person's own, to follow them to their own organization.
  const ownItem = Boolean(owner) && input.metadata?.scope === "account";
  // Whether that person is only a guest of the space's organization, or no longer in it, so the
  // row there must not name the item, whichever vault holds it.
  const outsider =
    space && owner
      ? await db.member
          .findUnique({
            where: {
              organizationId_userId: { organizationId: space.organizationId, userId: owner },
            },
            select: { role: true },
          })
          .then((member) => !member || member.role === GUEST_ROLE)
      : false;
  // Their own organization, computed only for an account vault item: nothing of a Space vault
  // item, or of one whose vault isn't said, leaves the Space's organization.
  const personal =
    owner && ownItem && (outsider || actor.type === "user")
      ? await ownedOrganizationId(db, owner).catch((error: unknown) => {
          if (error instanceof IsolationError) return undefined;
          throw error;
        })
      : undefined;
  // Their own action on an account vault item happened in no space, so it is theirs alone.
  const ownTrail = actor.type === "user" && personal;
  const landings: { organizationId: string | null; withheld: boolean }[] =
    input.scope === "platform"
      ? [{ organizationId: PLATFORM_AUDIT_ORGANIZATION_ID, withheld: false }]
      : input.organizationId
        ? [{ organizationId: input.organizationId, withheld: false }]
        : space
          ? [
              ...(ownTrail
                ? []
                : [
                    {
                      organizationId: space.organizationId,
                      withheld: outsider || (ownItem && actor.type === "user"),
                    },
                  ]),
              ...(personal ? [{ organizationId: personal, withheld: false }] : []),
            ]
          : memberships.map((member) => ({
              organizationId: member.organizationId,
              withheld: false,
            }));
  const row = {
    spaceId: input.scope === "platform" ? null : bounded(input.spaceId, 128),
    spaceName: input.scope === "platform" ? null : bounded(input.spaceName ?? space?.name, 200),
    scope: input.scope ?? "organization",
    actorType: actor.type,
    actorId: "id" in actor ? bounded(actor.id, 128) : null,
    actorLabel: bounded(actor.type === "user" ? user?.email : actor.label, 200),
    action: input.action.slice(0, 128),
    targetType: bounded(input.target?.type, 64),
    targetId: bounded(input.target?.id, 200),
    targetLabel: bounded(input.target?.label ?? (actor.type === "user" ? null : user?.email), 200),
    outcome: input.outcome ?? "success",
    runId: bounded(input.runId, 128),
    threadId: bounded(input.threadId, 128),
    ip: bounded(caller?.ip, 64),
    userAgent: bounded(caller?.userAgent, 512),
    metadata,
    // One time for both rows of a guest's vault event, so its owner's activity lists it once.
    ...(owner && landings.length > 1 ? { createdAt: new Date() } : {}),
  };
  const withheld = {
    ...row,
    targetLabel: null,
    metadata: securityEventMetadata(
      Object.fromEntries(
        Object.entries(metadata).filter(([key]) => VAULT_FIELDS_FOR_OTHERS.has(key)),
      ),
    ),
  };
  return landings.map((landing) => ({
    ...(landing.withheld ? withheld : row),
    // The shared space's name is its organization's; the person's own keeps only its id.
    ...(landing.organizationId === personal ? { spaceName: null } : {}),
    organizationId: landing.organizationId,
  }));
}

function bounded(value: string | null | undefined, max: number): string | null {
  return value ? value.slice(0, max) : null;
}

/**
 * The organization whose audit log this actor may read, and whose events. Organization
 * `audit:read` reads everyone's (`actorId` null). Another full member reads only what they did
 * themselves. A guest, or a member of another organization, reads nothing.
 */
export async function auditLogAccess(
  db: Pick<PrismaClient, "member" | "authorizationRole">,
  actor: { userId: string; spaceId: string },
): Promise<{ organizationId: string; actorId: string | null } | null> {
  // This is an HTTP route outside a request tenant, and the lookup spans the actor's own
  // organizations, so it reads as the system with the actor's id as the only scope.
  return runAsSystem("find the organization whose audit log the actor may read", async () => {
    const member = await db.member.findFirst({
      where: {
        userId: actor.userId,
        role: { not: GUEST_ROLE },
        organization: { spaces: { some: { id: actor.spaceId } } },
      },
      select: { id: true, organizationId: true, role: true },
    });
    if (!member) return null;
    const role = organizationRole(member.role);
    const granted = organizationAuditRead(member.organizationId, actor.userId, role, []);
    const custom = granted
      ? []
      : await db.authorizationRole.findMany({
          where: {
            organizationId: member.organizationId,
            kind: "custom",
            members: { some: { memberId: member.id } },
          },
          select: { permissions: { select: { permissionKey: true, scope: true } } },
        });
    const everyone =
      granted ||
      organizationAuditRead(
        member.organizationId,
        actor.userId,
        role,
        custom.flatMap((row) => row.permissions),
      );
    return { organizationId: member.organizationId, actorId: everyone ? null : actor.userId };
  });
}

/**
 * Organization `audit:read` is the boundary for the whole log. The resource names no space, so a
 * space-scoped or own-scoped grant does not widen it, and a grant in another organization is not
 * loaded here.
 */
function organizationAuditRead(
  organizationId: string,
  userId: string,
  role: ReturnType<typeof organizationRole>,
  custom: { permissionKey: string; scope: string }[],
): boolean {
  const granted = custom.flatMap((permission) => {
    const parsed = AuthorizationPermissionSchema.safeParse({
      key: permission.permissionKey,
      scope: permission.scope,
    });
    return parsed.success ? [parsed.data] : [];
  });
  return evaluateAuthorization(
    {
      userId,
      organizationId,
      spaceId: "organization",
      organizationRole: role,
      spaceRole: "member",
      roleIds: [],
      departmentIds: [],
      permissions: mergeAuthorizationPermissions([...systemRolePermissions(role), ...granted]),
      policyVersion: 1,
    },
    {
      action: "audit:read",
      resource: { type: "organization", id: organizationId, organizationId },
    },
  ).allowed;
}

/** The filter with the reader's own limit applied over whatever they asked for. */
export function auditLogScope<T extends AuditEventFilter>(
  access: { actorId: string | null },
  filter: T,
): T {
  return access.actorId ? { ...filter, actorId: access.actorId } : filter;
}

function filterWhere(
  organizationId: string,
  filter: AuditEventFilter,
): Prisma.AuditEventWhereInput {
  return {
    organizationId,
    ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
    ...(filter.actorId ? { actorId: filter.actorId } : {}),
    ...(filter.action ? { action: filter.action } : {}),
    ...(filter.from || filter.to
      ? {
          createdAt: {
            ...(filter.from ? { gte: new Date(filter.from) } : {}),
            ...(filter.to ? { lt: new Date(filter.to) } : {}),
          },
        }
      : {}),
  };
}

/** One organization's events, newest first. The caller has already authorized the organization. */
export async function listAuditEvents(
  db: Pick<PrismaClient, "auditEvent">,
  organizationId: string,
  input: AuditEventListInput,
  viewer: { actorId: string | null },
): Promise<AuditEventPage> {
  const after = input.cursor
    ? await db.auditEvent.findFirst({
        where: { id: input.cursor, organizationId },
        select: { id: true, createdAt: true },
      })
    : null;
  if (input.cursor && !after) return { events: [], nextCursor: null };
  const rows = await db.auditEvent.findMany({
    where: {
      ...filterWhere(organizationId, input),
      // Same order as the sort, so events sharing a timestamp are neither skipped nor repeated.
      ...(after
        ? {
            OR: [
              { createdAt: { lt: after.createdAt } },
              { createdAt: after.createdAt, id: { lt: after.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
  });
  const page = rows.slice(0, input.limit);
  return {
    events: page.map((row) => presentOrganizationAuditEvent(auditEventDto(row), viewer)),
    nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/** Every matching event, newest first, as JSON Lines, for the same viewer as the list. */
export async function* exportAuditEvents(
  db: Pick<PrismaClient, "auditEvent">,
  organizationId: string,
  filter: AuditEventFilter,
  viewer: { actorId: string | null },
): AsyncGenerator<string> {
  let cursor: string | undefined;
  do {
    const page = await runAsSystem("export the audit log", () =>
      listAuditEvents(db, organizationId, { ...filter, cursor, limit: 500 }, viewer),
    );
    for (const event of page.events) yield `${JSON.stringify(event)}\n`;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
}

export function auditEventDto(row: AuditEventRow): AuditEvent {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    organizationId: row.scope === "platform" ? null : row.organizationId,
    scope: row.scope === "platform" ? "platform" : "organization",
    spaceId: row.spaceId,
    spaceName: scrubOptional(row.spaceName),
    actorType: AuditActorTypeSchema.catch("system").parse(row.actorType),
    actorId: row.actorId,
    actorLabel: scrubOptional(row.actorLabel),
    action: row.action,
    targetType: row.targetType,
    targetId: scrubOptional(row.targetId),
    targetLabel: scrubOptional(row.targetLabel),
    outcome: AuditOutcomeSchema.catch("success").parse(row.outcome),
    runId: row.runId,
    threadId: row.threadId,
    ip: scrubOptional(row.ip),
    userAgent: scrubOptional(row.userAgent),
    metadata: scrubAuditMetadata(storedAuditMetadata(row)),
  };
}

/** Caller addresses stay with organization `audit:read`. Secret text is already gone for everyone. */
function presentOrganizationAuditEvent(
  event: AuditEvent,
  viewer: { actorId: string | null },
): AuditEvent {
  if (viewer.actorId === null) return event;
  return { ...event, ip: null, userAgent: null };
}

function scrubAuditMetadata(metadata: AuditEventMetadata): AuditEventMetadata {
  const kept: AuditEventMetadata = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (sensitivePayloadKey(key)) continue;
    kept[key] = typeof value === "string" ? scrubSecretText(value) : value;
  }
  return kept;
}

function scrubOptional(value: string | null | undefined): string | null {
  if (!value) return null;
  return scrubSecretText(value);
}

/** Addresses stay. Secret-shaped text does not, even under a safe key on an older row. */
function scrubSecretText(value: string): string {
  const held: string[] = [];
  const parked = value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (email) => {
    const mark = `\uE000${held.length}\uE001`;
    held.push(email);
    return mark;
  });
  return redactSensitiveText(parked).replace(
    /\uE000(\d+)\uE001/g,
    (_, index: string) => held[Number(index)] ?? "",
  );
}

const AuditMetadataValue = AuditEventMetadataSchema.valueType;

/**
 * Checked key by key: audit events are forwarded once and never again, so one value in another
 * shape must not blank the rest of what the event recorded.
 */
function storedAuditMetadata(row: { id: string; metadata: unknown }): AuditEventMetadata {
  const column = { table: "audit_events", column: "metadata", id: row.id };
  const stored = Object.entries(
    readJsonColumn(JsonObject, row.metadata ?? {}, column, { fallback: {} }),
  );
  const kept = stored.filter(([, value]) => AuditMetadataValue.safeParse(value).success);
  if (kept.length < stored.length) {
    warnJsonColumnOnce(
      "Stored audit metadata holds values in another shape; reading the rest",
      column,
      {
        dropped: stored.length - kept.length,
      },
    );
  }
  return Object.fromEntries(kept) as AuditEventMetadata;
}

export const DEFAULT_AUDIT_EVENT_RETENTION_DAYS = 365;

export function auditEventRetentionDays(source: NodeJS.ProcessEnv = process.env): number {
  return parseRetentionDays(
    "AUDIT_EVENT_RETENTION_DAYS",
    source.AUDIT_EVENT_RETENTION_DAYS,
    DEFAULT_AUDIT_EVENT_RETENTION_DAYS,
  );
}

export async function pruneAuditEvents(
  db: Pick<PrismaClient, "auditEvent">,
  retentionDays: number,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const { count } = await db.auditEvent.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return count;
}

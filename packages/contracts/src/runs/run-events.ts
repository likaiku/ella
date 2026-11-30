import * as z from "zod";
import { AgentDependencySnapshotSchema } from "../agents/agent-config.js";
import { Id, IsoDate, RunStatus } from "../ids.js";

export const RUN_ERROR_KINDS = [
  "key",
  "credit",
  "spending",
  "rate",
  "auth",
  "access",
  "model",
  "context",
  "output",
] as const;
export type RunErrorKind = (typeof RUN_ERROR_KINDS)[number];

export const RunActorTypeSchema = z.enum(["user", "agent", "tool", "system"]);
export type RunActorType = z.infer<typeof RunActorTypeSchema>;

export const RunPhaseSchema = z.enum([
  "planning",
  "model",
  "tool",
  "finalize",
  "approval",
  "waiting_children",
]);
export type RunPhase = z.infer<typeof RunPhaseSchema>;

export const RunStateSchema = z.enum([
  "queued",
  "leased",
  "planning",
  "running",
  "waiting_input",
  "waiting_approval",
  "paused",
  "waiting_child_runs",
  "waiting_takeover",
  "retrying",
  "succeeded",
  "timed_out",
  "failed",
  "cancelled",
]);
export type RunState = z.infer<typeof RunStateSchema>;

const ReasonCodeSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9_.:-]*$/);
const UserSummarySchema = z.string().min(1).max(2_000);
const RunFailureKindSchema = z.enum([...RUN_ERROR_KINDS, "timeout"]);

export const RunFailurePayloadSchema = z
  .object({
    code: ReasonCodeSchema,
    kind: RunFailureKindSchema,
    retryable: z.boolean(),
    userSummary: UserSummarySchema,
  })
  .strict();
export type RunFailurePayload = z.infer<typeof RunFailurePayloadSchema>;

/** Legacy failures require a user-facing summary and may retain validated structured metadata. */
export const RunFailureSchema = z
  .object({
    code: ReasonCodeSchema.optional(),
    kind: RunFailureKindSchema.optional(),
    retryable: z.boolean().optional(),
    userSummary: UserSummarySchema,
  })
  .strict();
export type RunFailure = z.infer<typeof RunFailureSchema>;

export const RunPhaseChangedPayloadSchema = z
  .object({ phase: RunPhaseSchema, previousPhase: RunPhaseSchema.optional() })
  .strict();
export const RunRetryScheduledPayloadSchema = z
  .object({
    attempt: z.number().int().positive(),
    retryAt: IsoDate,
    reasonCode: ReasonCodeSchema,
    retryOfRunId: Id.optional(),
  })
  .strict();
export const RunCancelledPayloadSchema = z
  .object({ reasonCode: ReasonCodeSchema, requestedBy: RunActorTypeSchema })
  .strict();
export const RunPausedPayloadSchema = z
  .object({ generation: z.number().int().nonnegative(), reasonCode: ReasonCodeSchema })
  .strict();
export const RunResumedPayloadSchema = RunPausedPayloadSchema;

const payloadSchemas = {
  "run.phase.changed": RunPhaseChangedPayloadSchema,
  "run.retry.scheduled": RunRetryScheduledPayloadSchema,
  "run.failed": RunFailurePayloadSchema,
  "run.cancelled": RunCancelledPayloadSchema,
  "run.paused": RunPausedPayloadSchema,
  "run.resumed": RunResumedPayloadSchema,
} as const;
export type RunEventType = keyof typeof payloadSchemas;

function payloadSchema(type: string) {
  return Object.hasOwn(payloadSchemas, type) ? payloadSchemas[type as RunEventType] : undefined;
}

export function assertVersionedRunEvent(input: {
  type: string;
  payload: Record<string, unknown>;
  payloadVersion?: number;
  actorType?: string;
  actorId?: string;
  traceId?: string;
}): void {
  const hasMetadata =
    input.actorType !== undefined || input.actorId !== undefined || input.traceId !== undefined;
  if (input.payloadVersion === undefined && !hasMetadata) return;
  const schema = input.payloadVersion === 1 ? payloadSchema(input.type) : undefined;
  const validPayload = schema?.safeParse(input.payload).success === true;
  const hasActor = input.actorType !== undefined || input.actorId !== undefined;
  const validActor =
    (!hasActor ||
      RunEventActorSchema.safeParse({ type: input.actorType, id: input.actorId }).success) &&
    (input.traceId === undefined || Id.safeParse(input.traceId).success);
  if (!schema || !validPayload || !validActor) {
    throw new TypeError("Invalid versioned run event");
  }
}

export const RunEventActorSchema = z.object({ type: RunActorTypeSchema, id: Id }).strict();
export type RunEventActor = z.infer<typeof RunEventActorSchema>;

export const RunEventV1Schema = z
  .object({
    id: Id,
    runId: Id,
    parentRunId: Id.optional(),
    sequence: z.number().int().nonnegative(),
    type: z.string().min(1),
    version: z.literal(1),
    timestamp: IsoDate,
    actor: RunEventActorSchema.optional(),
    payload: z.record(z.string(), z.unknown()),
    traceId: Id.optional(),
  })
  .strict()
  .superRefine((event, ctx) => {
    const schema = payloadSchema(event.type);
    if (!schema) {
      ctx.addIssue({ code: "custom", path: ["type"], message: "Unknown run event type" });
      return;
    }
    const parsed = schema.safeParse(event.payload);
    if (!parsed.success)
      ctx.addIssue({ code: "custom", path: ["payload"], message: "Invalid run event payload" });
  });
export type RunEventV1 = z.infer<typeof RunEventV1Schema>;

export const RunEventSchema = z
  .object({
    id: Id,
    runId: Id,
    parentRunId: Id.optional(),
    sequence: z.number().int().nonnegative(),
    type: z.string().min(1),
    version: z.union([z.literal(0), z.literal(1)]),
    timestamp: IsoDate,
    actor: RunEventActorSchema.optional(),
    payload: z.record(z.string(), z.unknown()),
    traceId: Id.optional(),
  })
  .strict();
export type RunEvent = z.infer<typeof RunEventSchema>;

export const RunChildSummarySchema = z
  .object({
    id: Id,
    threadId: Id,
    status: RunStatus,
    createdAt: IsoDate,
    completedAt: IsoDate.nullable(),
  })
  .strict();
export type RunChildSummary = z.infer<typeof RunChildSummarySchema>;

export const RunViewSchema = z
  .object({
    runId: Id,
    persistedStatus: RunStatus,
    state: RunStateSchema,
    phase: RunPhaseSchema.nullable(),
    retryAt: IsoDate.nullable(),
    failure: RunFailureSchema.nullable(),
    children: z.array(RunChildSummarySchema),
  })
  .strict();
export type RunView = z.infer<typeof RunViewSchema>;

export const RunBindingStatusSchema = z.enum(["PINNED", "LEGACY_UNPINNED", "INVALID"]);
export type RunBindingStatus = z.infer<typeof RunBindingStatusSchema>;

export const RunAttemptViewSchema = z
  .object({
    id: Id,
    fence: z.number().int().nonnegative(),
    status: z.string().min(1),
    agentRevisionId: Id.nullable(),
    agentCompiledDigest: z.string().nullable(),
    dependencyResolutionDigest: z.string().nullable(),
    startedAt: IsoDate,
    finishedAt: IsoDate.nullable(),
  })
  .strict();
export type RunAttemptView = z.infer<typeof RunAttemptViewSchema>;

/** What a run executed with and every attempt it made; never holds secrets or credentials. */
export const RunAgentBindingViewSchema = z
  .object({
    runId: Id,
    botId: Id,
    status: RunStatus,
    bindingStatus: RunBindingStatusSchema,
    agentRevisionId: Id.nullable(),
    agentRevisionNumber: z.number().int().positive().nullable(),
    agentConfigDigest: z.string().nullable(),
    agentConfigSchemaVersion: z.number().int().positive().nullable(),
    agentBoundAt: IsoDate.nullable(),
    agentCompiledDigest: z.string().nullable(),
    dependencySnapshot: AgentDependencySnapshotSchema.nullable(),
    attempts: z.array(RunAttemptViewSchema),
  })
  .strict();
export type RunAgentBindingView = z.infer<typeof RunAgentBindingViewSchema>;

export const RunEventsPageSchema = z
  .object({
    events: z.array(RunEventSchema),
    nextCursor: z.number().int().nonnegative().nullable(),
    hasMore: z.boolean(),
  })
  .strict();
export type RunEventsPage = z.infer<typeof RunEventsPageSchema>;

export const RunChildrenCursorSchema = z.object({ id: Id, createdAt: IsoDate }).strict();
export type RunChildrenCursor = z.infer<typeof RunChildrenCursorSchema>;

export const RunChildrenPageSchema = z
  .object({
    children: z.array(RunChildSummarySchema),
    nextCursor: RunChildrenCursorSchema.nullable(),
    hasMore: z.boolean(),
  })
  .strict();
export type RunChildrenPage = z.infer<typeof RunChildrenPageSchema>;

export interface StoredRunEventRow {
  id: unknown;
  runId: unknown;
  seq: unknown;
  type: unknown;
  payload: unknown;
  createdAt: Date | string;
  payloadVersion?: unknown;
  actorType?: unknown;
  actorId?: unknown;
  traceId?: unknown;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function safeString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function copyKnown(
  source: Record<string, unknown>,
  schema: z.ZodType<Record<string, unknown>>,
): Record<string, unknown> | null {
  const parsed = schema.safeParse(source);
  return parsed.success ? parsed.data : null;
}

function legacyPayload(type: string, value: unknown): Record<string, unknown> | null {
  const source = record(value);
  if (!source) return null;
  switch (type) {
    case "run.phase.changed":
      return copyKnown(
        {
          phase: source.phase,
          ...(source.previousPhase !== undefined ? { previousPhase: source.previousPhase } : {}),
        },
        RunPhaseChangedPayloadSchema,
      );
    case "run.retry.scheduled":
      return copyKnown(
        {
          attempt: source.attempt,
          retryAt: source.retryAt,
          reasonCode: source.reasonCode,
          ...(source.retryOfRunId !== undefined ? { retryOfRunId: source.retryOfRunId } : {}),
        },
        RunRetryScheduledPayloadSchema,
      );
    case "run.failed": {
      const userSummary = safeString(source.error);
      if (!userSummary || !UserSummarySchema.safeParse(userSummary).success) return null;
      const failure: Record<string, unknown> = { userSummary };
      for (const key of ["code", "kind", "retryable"] as const) {
        if (source[key] === undefined) continue;
        const field = z
          .object({ value: RunFailureSchema.shape[key] })
          .safeParse({ value: source[key] });
        if (!field.success) return null;
        failure[key] = source[key];
      }
      return RunFailureSchema.safeParse(failure).success ? failure : null;
    }
    case "run.cancelled": {
      const payload: Record<string, unknown> = {};
      const reasonCode = source.reasonCode ?? source.reason;
      if (reasonCode !== undefined) {
        if (!ReasonCodeSchema.safeParse(reasonCode).success) return null;
        payload.reasonCode = reasonCode;
      }
      if (source.requestedBy !== undefined) {
        if (!RunActorTypeSchema.safeParse(source.requestedBy).success) return null;
        payload.requestedBy = source.requestedBy;
      }
      return payload;
    }
    case "run.paused":
    case "run.resumed": {
      if (source.generation === undefined) return null;
      const payload: Record<string, unknown> = {};
      if (source.generation !== undefined) {
        if (!z.number().int().nonnegative().safeParse(source.generation).success) return null;
        payload.generation = source.generation;
      }
      if (source.reasonCode !== undefined) {
        if (!ReasonCodeSchema.safeParse(source.reasonCode).success) return null;
        payload.reasonCode = source.reasonCode;
      }
      return payload;
    }
    default:
      return null;
  }
}

/**
 * Maps one already-read Event without exposing arbitrary stored JSON. A null result means the
 * caller should report/skip the row; cursor advancement belongs to the stored-row reader.
 */
export function mapRunEvent(row: StoredRunEventRow, parentRunId?: string): RunEvent | null {
  const version =
    row.payloadVersion === 1
      ? 1
      : row.payloadVersion === 0 || row.payloadVersion == null
        ? 0
        : null;
  if (version === null) return null;
  const type = safeString(row.type);
  if (!type || !payloadSchema(type)) return null;
  const timestamp =
    row.createdAt instanceof Date
      ? Number.isNaN(row.createdAt.getTime())
        ? ""
        : row.createdAt.toISOString()
      : row.createdAt;
  const base = RunEventSchema.safeParse({
    id: row.id,
    runId: row.runId,
    ...(parentRunId !== undefined ? { parentRunId } : {}),
    sequence: row.seq,
    type,
    version,
    timestamp,
    payload: {},
    ...(row.traceId != null ? { traceId: row.traceId } : {}),
  });
  if (!base.success) return null;
  const hasActor = row.actorType != null || row.actorId != null;
  const actor = hasActor
    ? RunEventActorSchema.safeParse({ type: row.actorType, id: row.actorId })
    : null;
  if (hasActor && !actor?.success) return null;

  const stored = record(row.payload);
  if (!stored) return null;
  const schema = payloadSchema(type);
  if (!schema) return null;
  const payload =
    version === 1
      ? schema.safeParse(stored).success
        ? (schema.parse(stored) as Record<string, unknown>)
        : null
      : legacyPayload(type, stored);
  if (!payload) return null;
  return {
    ...base.data,
    payload,
    ...(actor?.success ? { actor: actor.data } : {}),
  };
}

import type {
  RunChildrenPage,
  RunChildSummary,
  RunEvent,
  RunEventsPage,
  StoredRunEventRow,
} from "@ella/contracts";
import { mapRunEvent, RunChildSummarySchema } from "@ella/contracts";
import type { PrismaClient } from "../database/client.js";
import {
  JsonColumnMismatchError,
  JsonObject,
  readJsonColumn,
  reportJsonColumnOnce,
} from "../database/json-column.js";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

export interface ReadRunDetailEventsInput {
  spaceId: string;
  threadId: string;
  runId: string;
  cursor?: number;
  limit?: number;
}

export interface ReadRunDetailChildrenInput {
  spaceId: string;
  threadId: string;
  runId: string;
  cursor?: { id: string; createdAt: string };
  limit?: number;
}

function pageLimit(limit: number | undefined): number {
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(limit ?? DEFAULT_PAGE_SIZE)));
}

function reportPayload(row: StoredRunEventRow, detail?: Record<string, number>): void {
  if (typeof row.id !== "string") return;
  reportJsonColumnOnce(
    "Stored run event payload was skipped",
    { table: "events", column: "payload", id: row.id },
    detail,
  );
}

/** Maps rows from the normal encrypted Prisma client; it performs no authorization or raw SQL. */
export function mapRunEventRows(
  rows: readonly StoredRunEventRow[],
  parentRunId?: string,
): RunEvent[] {
  const events: RunEvent[] = [];
  for (const stored of rows) {
    let payload: Record<string, unknown>;
    try {
      payload = readJsonColumn(
        JsonObject,
        stored.payload,
        { table: "events", column: "payload", id: String(stored.id) },
        "reject",
      );
    } catch (error) {
      if (!(error instanceof JsonColumnMismatchError)) throw error;
      reportPayload(stored);
      continue;
    }
    const event = mapRunEvent({ ...stored, payload }, parentRunId);
    if (event) events.push(event);
    else reportPayload(stored, { unknownFields: Object.keys(payload).length });
  }
  return events;
}

/** Reads only direct children in the parent's Space after checking the parent's own scope. */
export async function readRunDetailChildren(
  prisma: PrismaClient,
  input: ReadRunDetailChildrenInput,
): Promise<RunChildrenPage> {
  const parent = await prisma.run.findFirst({
    where: { id: input.runId, spaceId: input.spaceId, threadId: input.threadId },
    select: { id: true },
  });
  if (!parent) return { children: [], nextCursor: null, hasMore: false };
  const limit = pageLimit(input.limit);
  const cursorDate = input.cursor ? new Date(input.cursor.createdAt) : null;
  const rows = await prisma.run.findMany({
    where: {
      spaceId: input.spaceId,
      delegatedFromRunId: parent.id,
      ...(input.cursor && cursorDate && !Number.isNaN(cursorDate.getTime())
        ? {
            OR: [
              { createdAt: { gt: cursorDate } },
              { createdAt: cursorDate, id: { gt: input.cursor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: limit + 1,
    select: { id: true, threadId: true, status: true, createdAt: true, completedAt: true },
  });
  const storedPage = rows.slice(0, limit);
  const children: RunChildSummary[] = storedPage.map((child) =>
    RunChildSummarySchema.parse({
      id: child.id,
      threadId: child.threadId,
      status: child.status,
      createdAt: child.createdAt.toISOString(),
      completedAt: child.completedAt?.toISOString() ?? null,
    }),
  );
  const last = storedPage.at(-1);
  return {
    children,
    nextCursor: last ? { id: last.id, createdAt: last.createdAt.toISOString() } : null,
    hasMore: rows.length > limit,
  };
}

/**
 * Reads one authorized Run's durable events. The cursor advances over stored rows, including
 * skipped malformed rows, while the returned events contain safe projections only.
 */
export async function readRunDetailEvents(
  prisma: PrismaClient,
  input: ReadRunDetailEventsInput,
): Promise<RunEventsPage> {
  const run = await prisma.run.findFirst({
    where: { id: input.runId, spaceId: input.spaceId, threadId: input.threadId },
    select: { delegatedFromRunId: true },
  });
  if (!run) return { events: [], nextCursor: null, hasMore: false };
  const limit = pageLimit(input.limit);
  const rows = await prisma.event.findMany({
    where: {
      spaceId: input.spaceId,
      threadId: input.threadId,
      runId: input.runId,
      seq: input.cursor === undefined ? { gte: 0 } : { gt: input.cursor },
    },
    orderBy: { seq: "asc" },
    take: limit + 1,
  });
  const storedPage = rows.slice(0, limit);
  return {
    events: mapRunEventRows(storedPage, run.delegatedFromRunId ?? undefined),
    nextCursor: storedPage.at(-1)?.seq ?? null,
    hasMore: rows.length > limit,
  };
}

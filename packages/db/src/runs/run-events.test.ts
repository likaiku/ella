import type { RunEventsPage } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { mapRunEventRows, readRunDetailChildren, readRunDetailEvents } from "./run-events.js";

const timestamp = new Date("2026-11-01T10:00:00.000Z");

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "event-1",
    spaceId: "space-1",
    threadId: "thread-1",
    botId: "bot-1",
    runId: "run-1",
    seq: 5,
    type: "run.phase.changed",
    payload: { phase: "planning" },
    createdAt: timestamp,
    payloadVersion: 1,
    actorType: null,
    actorId: null,
    traceId: null,
    ...overrides,
  };
}

function client(rows: unknown[], parentRunId: string | null | false = null) {
  const calls: Array<{ model: string; args: unknown }> = [];
  const prisma = {
    run: {
      findFirst: async (args: unknown) => {
        calls.push({ model: "run", args });
        if (parentRunId === false) return null;
        return { delegatedFromRunId: parentRunId };
      },
    },
    event: {
      findMany: async (args: unknown) => {
        calls.push({ model: "event", args });
        return rows;
      },
    },
  };
  return { prisma: prisma as unknown as PrismaClient, calls };
}

const input = { spaceId: "space-1", threadId: "thread-1", runId: "run-1" };

describe("mapRunEventRows", () => {
  it("maps v0/v1 rows and gets the parent only from the persisted relation", () => {
    expect(
      mapRunEventRows(
        [
          row({ payload: { phase: "planning" } }),
          row({
            id: "event-2",
            seq: 6,
            payloadVersion: null,
            payload: { phase: "tool", parentRunId: "forged" },
          }),
        ],
        "run-parent",
      ).map(({ id, parentRunId, version, payload }) => ({ id, parentRunId, version, payload })),
    ).toEqual([
      { id: "event-1", parentRunId: "run-parent", version: 1, payload: { phase: "planning" } },
      { id: "event-2", parentRunId: "run-parent", version: 0, payload: { phase: "tool" } },
    ]);
  });

  it("skips malformed, unknown and unsafe rows without losing safe neighbors", () => {
    expect(
      mapRunEventRows([
        row({ id: "event-1", seq: 1 }),
        row({ id: "event-2", seq: 2, payload: null }),
        row({ id: "event-3", seq: 3, payload: { phase: "planning", secret: "private" } }),
        row({ id: "event-4", seq: 4, type: "run.unknown", payload: {} }),
        row({ id: "event-5", seq: 5, payloadVersion: 9 }),
        row({ id: "event-6", seq: 6, payload: { phase: "model" } }),
      ]).map((event) => event.id),
    ).toEqual(["event-1", "event-6"]);
  });
});

describe("readRunDetailChildren", () => {
  it("uses the persisted parent relation and a stable creation cursor", async () => {
    const calls: unknown[] = [];
    const createdAt = timestamp;
    const prisma = {
      run: {
        findFirst: async (args: unknown) => {
          calls.push(args);
          return { id: "run-1" };
        },
        findMany: async (args: unknown) => {
          calls.push(args);
          return [
            {
              id: "child-1",
              threadId: "thread-child",
              status: "running",
              createdAt,
              completedAt: null,
            },
            {
              id: "child-2",
              threadId: "thread-child",
              status: "completed",
              createdAt,
              completedAt: createdAt,
            },
            {
              id: "child-3",
              threadId: "thread-child",
              status: "failed",
              createdAt,
              completedAt: createdAt,
            },
          ];
        },
      },
    } as unknown as PrismaClient;
    const page = await readRunDetailChildren(prisma, {
      ...input,
      cursor: { id: "child-0", createdAt: "2026-11-01T09:00:00.000Z" },
      limit: 2,
    });
    expect(page).toEqual({
      children: [
        {
          id: "child-1",
          threadId: "thread-child",
          status: "running",
          createdAt: createdAt.toISOString(),
          completedAt: null,
        },
        {
          id: "child-2",
          threadId: "thread-child",
          status: "completed",
          createdAt: createdAt.toISOString(),
          completedAt: createdAt.toISOString(),
        },
      ],
      nextCursor: { id: "child-2", createdAt: createdAt.toISOString() },
      hasMore: true,
    });
    expect(calls).toEqual([
      { where: { id: "run-1", spaceId: "space-1", threadId: "thread-1" }, select: { id: true } },
      {
        where: {
          spaceId: "space-1",
          delegatedFromRunId: "run-1",
          OR: [
            { createdAt: { gt: new Date("2026-11-01T09:00:00.000Z") } },
            { createdAt: new Date("2026-11-01T09:00:00.000Z"), id: { gt: "child-0" } },
          ],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 3,
        select: { id: true, threadId: true, status: true, createdAt: true, completedAt: true },
      },
    ]);
  });

  it("returns no children or follow-up query for a Run outside the authorized scope", async () => {
    let childQueries = 0;
    const prisma = {
      run: {
        findFirst: async () => null,
        findMany: async () => {
          childQueries += 1;
          return [];
        },
      },
    } as unknown as PrismaClient;
    expect(await readRunDetailChildren(prisma, input)).toEqual({
      children: [],
      nextCursor: null,
      hasMore: false,
    });
    expect(childQueries).toBe(0);
  });
});

describe("readRunDetailEvents", () => {
  it("includes sequence zero on the first page", async () => {
    const { prisma, calls } = client([row({ id: "event-0", seq: 0 })]);
    const page = await readRunDetailEvents(prisma, input);
    expect(page).toMatchObject({ events: [{ id: "event-0", sequence: 0 }], nextCursor: 0 });
    expect(calls[1]).toEqual({
      model: "event",
      args: {
        where: { spaceId: "space-1", threadId: "thread-1", runId: "run-1", seq: { gte: 0 } },
        orderBy: { seq: "asc" },
        take: 51,
      },
    });
  });

  it("scopes the parent and event queries to the authorized run and uses a bounded page", async () => {
    const { prisma, calls } = client([row()], "run-parent");
    const page = await readRunDetailEvents(prisma, { ...input, cursor: 4, limit: 20 });
    expect(page).toMatchObject({ nextCursor: 5, hasMore: false });
    expect(page.events[0]?.parentRunId).toBe("run-parent");
    expect(calls).toEqual([
      {
        model: "run",
        args: {
          where: { id: "run-1", spaceId: "space-1", threadId: "thread-1" },
          select: { delegatedFromRunId: true },
        },
      },
      {
        model: "event",
        args: {
          where: { spaceId: "space-1", threadId: "thread-1", runId: "run-1", seq: { gt: 4 } },
          orderBy: { seq: "asc" },
          take: 21,
        },
      },
    ]);
  });

  it("advances the cursor over malformed rows and reports hasMore from stored rows", async () => {
    const { prisma, calls } = client([
      row({ id: "event-5", seq: 5, payload: { phase: "planning" } }),
      row({ id: "event-6", seq: 6, payload: null }),
      row({ id: "event-7", seq: 7, payload: { phase: "unknown" } }),
      row({ id: "event-8", seq: 8, payload: { phase: "model" } }),
    ]);
    const page = await readRunDetailEvents(prisma, { ...input, cursor: 4, limit: 3 });
    expect(page.events.map((event) => event.id)).toEqual(["event-5"]);
    expect(page.nextCursor).toBe(7);
    expect(page.hasMore).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("returns an empty page when the persisted parent is outside the authorized scope", async () => {
    const { prisma, calls } = client([row()], false);
    const page: RunEventsPage = await readRunDetailEvents(prisma, input);
    expect(page).toEqual({ events: [], nextCursor: null, hasMore: false });
    expect(calls.map((call) => call.model)).toEqual(["run"]);
  });

  it("keeps query count constant for a page of many runs' events", async () => {
    const rows = Array.from({ length: 100 }, (_, index) =>
      row({ id: `event-${index}`, seq: index + 1, payload: { phase: "model" } }),
    );
    const { prisma, calls } = client(rows);
    const page = await readRunDetailEvents(prisma, { ...input, limit: 100 });
    expect(page.events).toHaveLength(100);
    expect(calls).toHaveLength(2);
  });
});

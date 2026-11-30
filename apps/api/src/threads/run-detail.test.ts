import type { Actor, RunEvent } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import {
  getSpaceRunAgentBinding,
  getSpaceRunChildren,
  getSpaceRunDetail,
  getSpaceRunEvents,
} from "./run-detail.js";

const actor: Actor = { userId: "member-2", spaceId: "space-1" } as Actor;
const createdAt = new Date("2026-11-01T10:00:00.000Z");
const parent = {
  id: "run-1",
  botId: "bot-1",
  threadId: "thread-1",
  status: "waiting_input",
  wakeAt: null,
  delegatedFromRunId: null,
};

function event(sequence: number, type: RunEvent["type"], payload: Record<string, unknown>) {
  return {
    id: `event-${sequence}`,
    runId: "run-1",
    seq: sequence,
    type,
    payload,
    createdAt,
    payloadVersion: 1,
    actorType: null,
    actorId: null,
    traceId: null,
  };
}

function client(
  overrides: {
    run?: Record<string, unknown> | null;
    events?: unknown[];
    children?: unknown[];
  } = {},
) {
  const calls: Array<{ model: string; args: unknown }> = [];
  const prisma = {
    run: {
      findFirst: async (args: unknown) => {
        calls.push({ model: "run.findFirst", args });
        return overrides.run === undefined ? parent : overrides.run;
      },
      findMany: async (args: unknown) => {
        calls.push({ model: "run.findMany", args });
        return overrides.children ?? [];
      },
    },
    event: {
      findMany: async (args: unknown) => {
        calls.push({ model: "event.findMany", args });
        return overrides.events ?? [];
      },
    },
  } as unknown as PrismaClient;
  return { prisma, calls };
}

describe("Space run detail", () => {
  it("lets another member read an archived bot's run and projects its approval wait", async () => {
    const { prisma, calls } = client({
      run: { ...parent, user: { id: "member-1" }, bot: { archivedAt: createdAt } },
      events: [event(1, "run.phase.changed", { phase: "approval" })],
    });
    await expect(getSpaceRunDetail(prisma, actor, "run-1")).resolves.toMatchObject({
      runId: "run-1",
      persistedStatus: "waiting_input",
      state: "waiting_approval",
      phase: "approval",
    });
    expect(calls[0]).toEqual({
      model: "run.findFirst",
      args: {
        where: {
          id: "run-1",
          spaceId: "space-1",
          bot: { spaceId: "space-1" },
          thread: { spaceId: "space-1" },
        },
        select: {
          id: true,
          botId: true,
          threadId: true,
          status: true,
          wakeAt: true,
          delegatedFromRunId: true,
        },
      },
    });
  });

  it("projects an active child from the persisted parent relation", async () => {
    const { prisma } = client({
      events: [event(1, "run.phase.changed", { phase: "waiting_children" })],
      children: [
        {
          id: "child-1",
          threadId: "thread-child",
          status: "running",
          createdAt,
          completedAt: null,
        },
      ],
    });
    await expect(getSpaceRunDetail(prisma, actor, "run-1")).resolves.toMatchObject({
      state: "waiting_child_runs",
      children: [{ id: "child-1", status: "running" }],
    });
  });

  it("keeps retry scheduling explicit and aligned with the persisted wake time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(createdAt);
    try {
      const retryAt = new Date("2026-11-01T11:00:00.000Z");
      const { prisma } = client({
        run: { ...parent, status: "failed", wakeAt: retryAt },
        events: [
          event(1, "run.failed", {
            code: "busy",
            kind: "rate",
            retryable: true,
            userSummary: "Busy.",
          }),
          event(2, "run.retry.scheduled", {
            attempt: 2,
            retryAt: retryAt.toISOString(),
            reasonCode: "provider_busy",
          }),
        ],
      });
      await expect(getSpaceRunDetail(prisma, actor, "run-1")).resolves.toMatchObject({
        state: "retrying",
        retryAt: retryAt.toISOString(),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a missing or cross-space run before reading events", async () => {
    const { prisma, calls } = client({ run: null });
    await expect(getSpaceRunDetail(prisma, actor, "run-other")).rejects.toThrow(
      "Resource not found",
    );
    expect(calls).toHaveLength(1);
  });

  it("uses the authorized Run's thread for event and child reads", async () => {
    const { prisma, calls } = client({
      events: [event(3, "run.phase.changed", { phase: "model" })],
    });
    const page = await getSpaceRunEvents(prisma, actor, { runId: "run-1", cursor: 2, limit: 10 });
    expect(page.events.map((item) => item.sequence)).toEqual([3]);
    expect(page.nextCursor).toBe(3);
    expect(calls.at(-1)).toEqual({
      model: "event.findMany",
      args: {
        where: { spaceId: "space-1", threadId: "thread-1", runId: "run-1", seq: { gt: 2 } },
        orderBy: { seq: "asc" },
        take: 11,
      },
    });
    await getSpaceRunChildren(prisma, actor, { runId: "run-1", limit: 5 });
    expect(calls.at(-1)).toEqual({
      model: "run.findMany",
      args: {
        where: { spaceId: "space-1", delegatedFromRunId: "run-1" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 6,
        select: { id: true, threadId: true, status: true, createdAt: true, completedAt: true },
      },
    });
  });
});

describe("Space run agent binding", () => {
  const boundAt = new Date("2026-11-01T09:59:00.000Z");
  const finishedAt = new Date("2026-11-01T10:05:00.000Z");
  const snapshot = [
    {
      dependencyId: "dependency-1",
      type: "SKILL",
      resourceId: "skill-1",
      resolvedVersion: "2",
      resourceDigest: "c".repeat(64),
      status: "RESOLVED",
    },
  ];
  const pinnedRun = {
    id: "run-1",
    botId: "bot-1",
    status: "completed",
    agentRevisionId: "revision-1",
    agentRevisionNumber: 3,
    agentConfigDigest: "a".repeat(64),
    agentConfigSchemaVersion: 1,
    agentBindingStatus: "PINNED",
    agentBoundAt: boundAt,
    agentCompiledDigest: "b".repeat(64),
    agentDependencySnapshot: snapshot,
    attempts: [
      {
        id: "attempt-1",
        fence: 0,
        status: "succeeded",
        agentRevisionId: "revision-1",
        agentCompiledDigest: "b".repeat(64),
        dependencyResolutionDigest: "d".repeat(64),
        startedAt: createdAt,
        finishedAt,
      },
    ],
  };

  it("returns the pinned revision, dependency snapshot and attempt facts", async () => {
    const { prisma, calls } = client({ run: pinnedRun });
    await expect(getSpaceRunAgentBinding(prisma, actor, "run-1")).resolves.toEqual({
      runId: "run-1",
      botId: "bot-1",
      status: "completed",
      bindingStatus: "PINNED",
      agentRevisionId: "revision-1",
      agentRevisionNumber: 3,
      agentConfigDigest: "a".repeat(64),
      agentConfigSchemaVersion: 1,
      agentBoundAt: "2026-11-01T09:59:00.000Z",
      agentCompiledDigest: "b".repeat(64),
      dependencySnapshot: snapshot,
      attempts: [
        {
          id: "attempt-1",
          fence: 0,
          status: "succeeded",
          agentRevisionId: "revision-1",
          agentCompiledDigest: "b".repeat(64),
          dependencyResolutionDigest: "d".repeat(64),
          startedAt: "2026-11-01T10:00:00.000Z",
          finishedAt: "2026-11-01T10:05:00.000Z",
        },
      ],
    });
    expect(calls[0]).toEqual({
      model: "run.findFirst",
      args: {
        where: {
          id: "run-1",
          spaceId: "space-1",
          bot: { spaceId: "space-1" },
          thread: { spaceId: "space-1" },
        },
        select: {
          id: true,
          botId: true,
          status: true,
          agentRevisionId: true,
          agentRevisionNumber: true,
          agentConfigDigest: true,
          agentConfigSchemaVersion: true,
          agentBindingStatus: true,
          agentBoundAt: true,
          agentCompiledDigest: true,
          agentDependencySnapshot: true,
          attempts: {
            orderBy: [{ startedAt: "asc" }, { id: "asc" }],
            select: {
              id: true,
              fence: true,
              status: true,
              agentRevisionId: true,
              agentCompiledDigest: true,
              dependencyResolutionDigest: true,
              startedAt: true,
              finishedAt: true,
            },
          },
        },
      },
    });
  });

  it("reports a legacy run as unpinned without inventing a revision", async () => {
    const { prisma } = client({
      run: {
        id: "run-1",
        botId: "bot-1",
        status: "completed",
        agentRevisionId: null,
        agentRevisionNumber: null,
        agentConfigDigest: null,
        agentConfigSchemaVersion: null,
        agentBindingStatus: null,
        agentBoundAt: null,
        agentCompiledDigest: null,
        agentDependencySnapshot: null,
        attempts: [],
      },
    });
    await expect(getSpaceRunAgentBinding(prisma, actor, "run-1")).resolves.toMatchObject({
      bindingStatus: "LEGACY_UNPINNED",
      agentRevisionId: null,
      agentRevisionNumber: null,
      agentBoundAt: null,
      dependencySnapshot: null,
      attempts: [],
    });
  });

  it("refuses another space's run without reading attempts", async () => {
    const { prisma, calls } = client({ run: null });
    await expect(getSpaceRunAgentBinding(prisma, actor, "run-other")).rejects.toThrow(
      "Resource not found",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toMatchObject({
      where: {
        id: "run-other",
        spaceId: "space-1",
        bot: { spaceId: "space-1" },
        thread: { spaceId: "space-1" },
      },
    });
  });
});

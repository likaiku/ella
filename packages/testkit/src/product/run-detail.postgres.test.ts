import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunChildrenPage, RunEventsPage, RunView } from "@ella/contracts";
import type { Prisma, PrismaClient } from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

process.env.WAKEUP_DRIVER = "memory";
process.env.SANDBOX_PROVIDER = "fake";
process.env.AGENT_RUNTIME = "scripted";

const hasDb = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const describeRunDetail = hasDb ? describe : describe.skip;

describeRunDetail("runs detail RPC", () => {
  let app: App;
  let prisma: PrismaClient;
  let stop: () => Promise<void>;
  const stamp = Date.now();
  const dataDir = mkdtempSync(path.join(tmpdir(), "ella-run-detail-"));

  beforeAll(async () => {
    const { createApp } = await import("@ella/api/app");
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
    });
    app = handles.app;
    prisma = asSystem(handles.prisma);
    stop = handles.stop;
  });

  afterAll(async () => {
    await stop?.();
  });

  it("lets another Space member read archived history and the latest explicit phase", async () => {
    const ownerCookie = await signup(app, `detail-owner-${stamp}@ella.test`, "Owner");
    const space = await rpc<{ id: string }>(app, ownerCookie, "spaces/create", {
      name: "Detail crew",
    });
    const { organizationId } = await prisma.space.findUniqueOrThrow({
      where: { id: space.id },
      select: { organizationId: true },
    });
    const memberCookie = await signup(app, `detail-member-${stamp}@ella.test`, "Member");
    const member = await rpc<{ userId: string }>(app, memberCookie, "me");
    await prisma.member.create({
      data: {
        id: `detail-org-member-${stamp}`,
        organizationId,
        userId: member.userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    await prisma.spaceMember.create({
      data: {
        id: `detail-space-member-${stamp}`,
        spaceId: space.id,
        organizationId,
        userId: member.userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    const bot = await rpc<{ id: string }>(
      app,
      ownerCookie,
      "bots/create",
      botInput("Archived"),
      space.id,
    );
    const run = await seedRun(prisma, bot.id, "waiting_input");
    await appendStoredEvent(prisma, run, 1, "run.phase.changed", { phase: "planning" });
    await appendStoredEvent(prisma, run, 2, "run.phase.changed", { phase: "approval" });
    await prisma.bot.update({ where: { id: bot.id }, data: { archivedAt: new Date() } });

    const view = await rpc<RunView>(app, memberCookie, "runs/get", { runId: run.id }, space.id);
    expect(view).toMatchObject({
      runId: run.id,
      persistedStatus: "waiting_input",
      state: "waiting_approval",
      phase: "approval",
    });

    const intruderCookie = await signup(app, `detail-intruder-${stamp}@ella.test`, "Intruder");
    for (const procedure of [
      "runs/get",
      "runs/events",
      "runs/children",
      "runs/cancel",
      "runs/retry",
      "runs/pause",
      "runs/resume",
    ]) {
      const response = await raw(app, intruderCookie, procedure, {
        runId: run.id,
        ...(["runs/cancel", "runs/retry", "runs/pause", "runs/resume"].includes(procedure)
          ? { idempotencyKey: `cross-space-${stamp}` }
          : {}),
        ...(procedure === "runs/resume" ? { generation: 1 } : {}),
      });
      expect(response.status, `${procedure}: ${await response.clone().text()}`).toBe(404);
    }
  });

  it("cancels a run and its active children idempotently through the RPC", async () => {
    const cookie = await signup(app, `detail-cancel-${stamp}@ella.test`, "Cancel");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", botInput("Cancel"));
    const parent = await seedRun(prisma, bot.id, "running");
    const child = await seedRun(prisma, bot.id, "running", parent.threadId, parent.id);
    const request = { runId: parent.id, idempotencyKey: `cancel-${stamp}` };
    const [first, repeated] = await Promise.all([
      rpc<{ runId: string; status: string }>(app, cookie, "runs/cancel", request),
      rpc<{ runId: string; status: string }>(app, cookie, "runs/cancel", request),
    ]);
    expect(first).toEqual({ runId: parent.id, status: "cancelled" });
    expect(repeated).toEqual(first);
    const runs = await prisma.run.findMany({
      where: { id: { in: [parent.id, child.id] } },
      select: { id: true, status: true },
    });
    expect(runs).toEqual(
      expect.arrayContaining([
        { id: parent.id, status: "cancelled" },
        { id: child.id, status: "cancelled" },
      ]),
    );
    expect(
      await prisma.event.count({
        where: { runId: { in: [parent.id, child.id] }, type: "run.cancelled", payloadVersion: 1 },
      }),
    ).toBe(2);
    expect(await prisma.runControlRequest.count({ where: { runId: parent.id } })).toBe(1);
  });

  it("retries a failed run idempotently through the RPC", async () => {
    const cookie = await signup(app, `detail-retry-${stamp}@ella.test`, "Retry");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", botInput("Retry"));
    const source = await seedRun(prisma, bot.id, "failed");
    const request = { runId: source.id, idempotencyKey: `retry-${stamp}` };
    const [first, repeated] = await Promise.all([
      rpc<{ runId: string; status: string; retryRunId: string }>(
        app,
        cookie,
        "runs/retry",
        request,
      ),
      rpc<{ runId: string; status: string; retryRunId: string }>(
        app,
        cookie,
        "runs/retry",
        request,
      ),
    ]);
    expect(first).toEqual({ runId: source.id, status: "queued", retryRunId: expect.any(String) });
    expect(repeated).toEqual(first);
    expect(
      await prisma.run.findUniqueOrThrow({
        where: { id: first.retryRunId },
        select: { retryOfRunId: true, threadId: true, botId: true },
      }),
    ).toEqual({ retryOfRunId: source.id, threadId: source.threadId, botId: source.botId });
    expect(await prisma.run.count({ where: { retryOfRunId: source.id } })).toBe(1);
    expect(
      await prisma.runControlRequest.count({ where: { runId: source.id, action: "retry" } }),
    ).toBe(1);
  });

  it("pauses at a worker checkpoint and resumes the same run idempotently", async () => {
    const cookie = await signup(app, `detail-pause-${stamp}@ella.test`, "Pause");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", botInput("Pause"));
    const run = await seedRun(prisma, bot.id, "running");
    await prisma.run.update({
      where: { id: run.id },
      data: {
        leaseOwner: "http-pause-worker",
        leaseFence: 1,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const request = { runId: run.id, idempotencyKey: `pause-${stamp}` };
    const [first, repeated] = await Promise.all([
      rpc<{ runId: string; status: string; generation: number }>(app, cookie, "runs/pause", request),
      rpc<{ runId: string; status: string; generation: number }>(app, cookie, "runs/pause", request),
    ]);
    expect(first).toEqual({ runId: run.id, status: "pausing", generation: 1 });
    expect(repeated).toEqual(first);
    await prisma.run.update({
      where: { id: run.id },
      data: { status: "waiting_input", leaseOwner: null, leaseExpiresAt: null },
    });
    await prisma.task.update({ where: { id: run.taskId }, data: { status: "waiting_input" } });
    const resumeRequest = {
      runId: run.id,
      generation: first.generation,
      idempotencyKey: `resume-${stamp}`,
    };
    const [resumed, resumedAgain] = await Promise.all([
      rpc<{ runId: string; status: string; generation: number }>(
        app,
        cookie,
        "runs/resume",
        resumeRequest,
      ),
      rpc<{ runId: string; status: string; generation: number }>(
        app,
        cookie,
        "runs/resume",
        resumeRequest,
      ),
    ]);
    expect(resumed).toEqual({ runId: run.id, status: "queued", generation: 1 });
    expect(resumedAgain).toEqual(resumed);
    expect(await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
      status: "queued",
      pausedAt: null,
      pauseGeneration: 1,
    });
    expect(await prisma.runControlRequest.count({ where: { runId: run.id } })).toBe(2);
  });

  it("advances over malformed encrypted events and returns only safe v1 payloads", async () => {
    const cookie = await signup(app, `detail-events-${stamp}@ella.test`, "Events");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", botInput("Events"));
    const run = await seedRun(prisma, bot.id, "running");
    const thread = await prisma.thread.findUniqueOrThrow({ where: { botId: bot.id } });
    await appendStoredEvent(prisma, run, 0, "run.phase.changed", {
      phase: "planning",
      raw: "must not escape",
    });
    await appendStoredEvent(prisma, run, 1, "run.phase.changed", { phase: "model" });

    const first = await rpc<RunEventsPage>(app, cookie, "runs/events", {
      runId: run.id,
      limit: 1,
    });
    expect(first).toEqual({ events: [], nextCursor: 0, hasMore: true });
    const second = await rpc<RunEventsPage>(app, cookie, "runs/events", {
      runId: run.id,
      cursor: first.nextCursor,
      limit: 1,
    });
    expect(second).toMatchObject({
      events: [{ sequence: 1, version: 1, payload: { phase: "model" } }],
      nextCursor: 1,
      hasMore: false,
    });
    expect(thread.id).toBe(run.threadId);
  });

  it("paginates direct children by creation time and id without trusting payload parents", async () => {
    const cookie = await signup(app, `detail-children-${stamp}@ella.test`, "Children");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", botInput("Children"));
    const parent = await seedRun(prisma, bot.id, "running");
    const createdAt = new Date("2026-11-01T10:00:00.000Z");
    const childA = await seedRun(
      prisma,
      bot.id,
      "completed",
      parent.threadId,
      parent.id,
      `child-${stamp}-a`,
      createdAt,
    );
    const childB = await seedRun(
      prisma,
      bot.id,
      "running",
      parent.threadId,
      parent.id,
      `child-${stamp}-b`,
      createdAt,
    );
    const unrelated = await seedRun(prisma, bot.id, "running");
    await appendStoredEvent(prisma, parent, 1, "run.phase.changed", { phase: "waiting_children" });
    await prisma.event.update({
      where: { id: (await prisma.event.findFirstOrThrow({ where: { runId: parent.id } })).id },
      data: {
        payloadVersion: null,
        payload: { phase: "waiting_children", parentRunId: unrelated.id },
      },
    });

    const first = await rpc<RunChildrenPage>(app, cookie, "runs/children", {
      runId: parent.id,
      limit: 1,
    });
    expect(first).toEqual({
      children: [
        {
          id: childA.id,
          threadId: parent.threadId,
          status: "completed",
          createdAt: createdAt.toISOString(),
          completedAt: childA.completedAt?.toISOString() ?? null,
        },
      ],
      nextCursor: { id: childA.id, createdAt: createdAt.toISOString() },
      hasMore: true,
    });
    const second = await rpc<RunChildrenPage>(app, cookie, "runs/children", {
      runId: parent.id,
      cursor: first.nextCursor,
      limit: 1,
    });
    expect(second.children.map((child) => child.id)).toEqual([childB.id]);
    expect(second.hasMore).toBe(false);

    const view = await rpc<RunView>(app, cookie, "runs/get", { runId: parent.id });
    expect(view.state).toBe("waiting_child_runs");
    expect(view.children.map((child) => child.id)).toEqual([childA.id, childB.id]);
  });
});

function botInput(name: string) {
  return { name, title: name, description: "", instructions: "", notifyOnFinish: true };
}

async function appendStoredEvent(
  prisma: PrismaClient,
  run: { id: string; spaceId: string; threadId: string; botId: string },
  seq: number,
  type: string,
  payload: Record<string, unknown>,
) {
  return prisma.event.create({
    data: {
      id: `detail-event-${run.id}-${seq}`,
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      runId: run.id,
      seq,
      type,
      payload: payload as Prisma.InputJsonValue,
      payloadVersion: 1,
      actorType: "system",
      actorId: run.id,
      traceId: `detail-trace-${run.id}`,
    },
  });
}

async function seedRun(
  prisma: PrismaClient,
  botId: string,
  status: "waiting_input" | "running" | "completed" | "failed",
  threadId?: string,
  delegatedFromRunId?: string,
  id?: string,
  createdAt?: Date,
) {
  const thread = await prisma.thread.findUniqueOrThrow({
    where: threadId ? { id: threadId } : { botId },
  });
  const task = await prisma.task.create({
    data: {
      spaceId: thread.spaceId,
      userId: thread.userId,
      botId,
      threadId: thread.id,
      prompt: "Run detail fixture",
      status,
    },
  });
  return prisma.run.create({
    data: {
      ...(id ? { id } : {}),
      ...(createdAt ? { createdAt } : {}),
      spaceId: thread.spaceId,
      userId: thread.userId,
      botId,
      threadId: thread.id,
      taskId: task.id,
      status,
      trigger: "user",
      delegatedFromRunId,
      completedAt: status === "completed" ? (createdAt ?? new Date()) : null,
    },
  });
}

async function signup(app: App, email: string, name: string) {
  const response = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:5173" },
    body: JSON.stringify({ email, password: "test-password-123", name }),
  });
  expect(response.status).toBeLessThan(400);
  return sessionCookieHeader(response);
}

async function rpc<T>(
  app: App,
  cookie: string,
  proc: string,
  body: unknown = {},
  spaceId?: string,
) {
  const res = await raw(app, cookie, proc, body, spaceId);
  const text = await res.text();
  const parsed = JSON.parse(text) as { json?: T; error?: { message?: string } };
  if (res.status >= 400 || parsed.error) {
    throw new Error(`${proc} ${res.status}: ${parsed.error?.message ?? text}`);
  }
  return parsed.json as T;
}

async function raw(app: App, cookie: string, proc: string, body: unknown, spaceId?: string) {
  return app.request(`/rpc/${proc}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
      origin: "http://127.0.0.1:5173",
      ...(spaceId ? { "x-ella-space-id": spaceId } : {}),
    },
    body: JSON.stringify({ json: body }),
  });
}

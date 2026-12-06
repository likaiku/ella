import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { workflowExecuteNodeJob, workflowExecuteNodeJobKey } from "@ella/adapter-kit";
import {
  createBackgroundJobHandlers,
  createRunReconciler,
  EncryptedSecretStore,
  GraphileJobPublisher,
  GraphileJobWorkerHost,
  InMemoryRealtimeFanout,
  LocalAgentHomeStore,
  LocalArtifactStore,
  SpaceMemoryProviderResolver,
} from "@ella/adapters";
import type { createApp } from "@ella/api/app";
import type { BotDraft } from "@ella/contracts";
import { WORKFLOW_SCHEDULE_EVENT_KIND, workflowRunTerminalSourceKey } from "@ella/contracts";
import { deferred } from "@ella/core/test-async";
import { createPool, createThreadEvents, threadTopic } from "@ella/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

const origin = "http://127.0.0.1:5173";
const describePostgres = process.env.VERIFY_DATABASE === "1" ? describe : describe.skip;

describePostgres("workflow through HTTP RPC and Graphile", () => {
  let handles: Awaited<ReturnType<typeof createApp>>;
  let pool: ReturnType<typeof createPool>;
  let worker: GraphileJobWorkerHost;
  let handlers: ReturnType<typeof createBackgroundJobHandlers>;
  let dataDir: string;
  const realtime = new InMemoryRealtimeFanout();
  const encryptionKey = "workflow-journey-test-encryption-key";

  beforeAll(async () => {
    const { createApp } = await import("@ella/api/app");
    const databaseUrl = process.env.DATABASE_URL!;
    dataDir = await mkdtemp(path.join(tmpdir(), "ella-workflow-journey-"));
    handles = await createApp({
      databaseUrl,
      encryptionKey,
      dataDir,
      webOrigin: origin,
      authUrl: origin,
      signupsEnabled: "true",
      agentRuntime: "scripted",
      defaultProvider: "scripted",
      defaultModel: "scripted",
      sandboxProvider: "fake",
      wakeupDriver: "graphile",
      realtime,
    });
    const { prisma, executor, runtime, sandbox } = handles;
    pool = createPool(databaseUrl);
    const secretStore = new EncryptedSecretStore(encryptionKey);
    worker = new GraphileJobWorkerHost(pool, { concurrency: 2, pollInterval: 25 });
    handlers = createBackgroundJobHandlers({
      prisma,
      executor,
      runtime,
      sandbox,
      home: new LocalAgentHomeStore(dataDir),
      artifacts: new LocalArtifactStore(dataDir),
      events: createThreadEvents(prisma),
      jobs: new GraphileJobPublisher(pool, prisma),
      workerId: "workflow-journey",
      secretStore,
      memoryProviders: new SpaceMemoryProviderResolver(prisma, secretStore),
    });
    await worker.start(handlers);
  });

  afterAll(async () => {
    await worker?.stop();
    await handles?.stop();
    await pool?.end();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  async function signup() {
    const response = await handles.app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        email: `workflow-${randomUUID()}@example.test`,
        password: "workflow-test-password",
        name: "Workflow tester",
      }),
    });
    expect(response.ok).toBe(true);
    return sessionCookieHeader(response);
  }

  function request(cookie: string, procedure: string, input: unknown, spaceId?: string) {
    return handles.app.request(`/rpc/${procedure}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        origin,
        ...(spaceId ? { "x-ella-space-id": spaceId } : {}),
      },
      body: JSON.stringify({ json: input }),
    });
  }

  async function rpc<T>(
    cookie: string,
    procedure: string,
    input: unknown,
    spaceId?: string,
  ): Promise<T> {
    const response = await request(cookie, procedure, input, spaceId);
    const body = (await response.json()) as { json: T };
    expect(response.status, procedure).toBe(200);
    return body.json;
  }

  it("publishes and runs a workflow while hiding its resources from another Space", async () => {
    const owner = await signup();
    const outsider = await signup();
    const draft = await rpc<{ id: string; status: string }>(owner, "workflows/create", {
      name: "Route order",
      definition: {
        schemaVersion: 1,
        nodes: [
          {
            nodeKey: "check",
            type: "condition",
            config: { when: { op: "equals", path: "status", value: "open" } },
          },
          {
            nodeKey: "transform",
            type: "transform",
            config: { set: { queue: "orders", request_status: "{{status}}" } },
          },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [
          { source: "check", target: "transform" },
          { source: "transform", target: "end" },
        ],
      },
    });
    expect(draft.status).toBe("draft");
    const { versionId, digest } = await rpc<{ versionId: string; digest: string }>(
      owner,
      "workflows/publish",
      { definitionId: draft.id },
    );
    expect((await request(outsider, "workflows/start", { versionId })).status).toBe(404);
    const db = asSystem(handles.prisma);
    const { spaceId } = await rpc<{ spaceId: string }>(owner, "me", {});
    const { userId } = await rpc<{ userId: string }>(outsider, "me", {});
    const { organizationId } = await db.space.findUniqueOrThrow({ where: { id: spaceId } });
    await db.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "member", createdAt: new Date() },
    });
    expect((await request(outsider, "workflows/start", { versionId }, spaceId)).status).toBe(403);
    await worker.stop();
    let id: string;
    try {
      const queued = await rpc<{ id: string; status: string }>(owner, "workflows/start", {
        versionId,
        input: { status: "open" },
      });
      id = queued.id;
      expect(queued.status).toBe("queued");
    } finally {
      await worker.start(handlers);
    }
    const executionId = { executionId: id };
    expect((await request(outsider, "workflows/execution", executionId)).status).toBe(404);
    expect((await request(outsider, "workflows/nodes", executionId)).status).toBe(404);
    await vi.waitFor(
      async () => {
        expect(await rpc(owner, "workflows/execution", executionId)).toMatchObject({
          status: "succeeded",
          definitionDigest: digest,
        });
      },
      { timeout: 12_000, interval: 50 },
    );
    expect(await rpc(owner, "workflows/nodes", executionId)).toEqual(
      expect.arrayContaining(
        ["check", "transform", "end"].map((nodeKey) =>
          expect.objectContaining({ nodeKey, status: "succeeded" }),
        ),
      ),
    );
    const outputs = await db.workflowNodeExecution.findMany({
      where: { workflowExecutionId: id },
      select: { nodeKey: true, output: true },
    });
    expect(outputs).toEqual(
      expect.arrayContaining([
        { nodeKey: "check", output: { matched: true } },
        { nodeKey: "transform", output: { queue: "orders", request_status: "open" } },
      ]),
    );
  }, 20_000);

  it("resolves v2 run input and direct-predecessor output through a real DAG", async () => {
    const owner = await signup();
    const { id: definitionId } = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Versioned IO",
      definition: {
        schemaVersion: 1,
        ioVersion: 2,
        failurePolicy: "continue",
        nodes: [
          {
            nodeKey: "prepare",
            type: "transform",
            config: {
              set: {
                requested: "{{ run.input.status }}",
                count: "{{ run.input.count }}",
              },
            },
            outputMapping: { status: "{{ output.requested }}", total: "{{ output.count }}" },
          },
          {
            nodeKey: "check",
            type: "condition",
            config: {
              when: {
                op: "equals",
                path: "nodes.prepare.output.status",
                value: "open",
              },
            },
          },
          {
            nodeKey: "finish",
            type: "transform",
            config: {
              set: { matched: "{{ nodes.check.output.matched }}" },
            },
          },
          { nodeKey: "skipped", type: "end", config: {} },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [
          { source: "prepare", target: "check" },
          { source: "check", target: "finish", when: "true" },
          { source: "check", target: "skipped", when: "false" },
          { source: "finish", target: "end" },
        ],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId,
    });
    const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", {
      versionId,
      input: { status: "open", count: 2 },
    });
    const db = asSystem(handles.prisma);
    await vi.waitFor(
      async () => {
        expect(
          await db.workflowExecution.findUniqueOrThrow({
            where: { id: executionId },
            select: { status: true },
          }),
        ).toMatchObject({ status: "COMPLETED" });
      },
      { timeout: 12_000, interval: 50 },
    );
    const nodes = await db.workflowNodeExecution.findMany({
      where: { workflowExecutionId: executionId },
      select: { nodeKey: true, status: true, output: true, error: true },
    });
    expect(nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeKey: "prepare",
          status: "SUCCEEDED",
          output: { status: "open", total: 2 },
        }),
        expect.objectContaining({ nodeKey: "check", status: "SUCCEEDED" }),
        expect.objectContaining({
          nodeKey: "finish",
          status: "SUCCEEDED",
          output: { matched: true },
        }),
        expect.objectContaining({ nodeKey: "skipped", status: "SKIPPED" }),
      ]),
    );

    const missing = await rpc<{ id: string }>(owner, "workflows/start", {
      versionId,
      input: { status: "open" },
    });
    await vi.waitFor(
      async () => {
        expect(
          await db.workflowNodeExecution.findFirstOrThrow({
            where: { workflowExecutionId: missing.id, nodeKey: "prepare" },
            select: { status: true, error: true },
          }),
        ).toMatchObject({ status: "FAILED", error: { code: "workflow.context.missing" } });
      },
      { timeout: 8_000, interval: 50 },
    );
  }, 30_000);

  it("recovers the queued retry and ignores a redelivered completed attempt", async () => {
    const owner = await signup();
    const { id: definitionId } = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Recover manual retry",
      definition: {
        schemaVersion: 1,
        failurePolicy: "continue",
        nodes: [
          {
            nodeKey: "check",
            type: "condition",
            config: { when: { op: "gt", path: "amount", value: 0 } },
          },
          { nodeKey: "hold", type: "delay", config: { delayMs: 60_000 } },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [
          { source: "check", target: "end" },
          { source: "hold", target: "end" },
        ],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId,
    });
    const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", {
      versionId,
      input: { amount: "invalid" },
    });
    const db = asSystem(handles.prisma);
    const readNode = () =>
      db.workflowNodeExecution.findFirstOrThrow({
        where: { workflowExecutionId: executionId, nodeKey: "check" },
        select: {
          id: true,
          status: true,
          attempts: {
            orderBy: { ordinal: "asc" },
            select: { ordinal: true, status: true, finishedAt: true },
          },
        },
      });
    await vi.waitFor(async () => expect(await readNode()).toMatchObject({ status: "FAILED" }), {
      timeout: 6_000,
      interval: 50,
    });
    const failedNode = await readNode();
    const firstKey = workflowExecuteNodeJobKey(failedNode.id, 1);
    const retryKey = workflowExecuteNodeJobKey(failedNode.id, 2);
    const queuedAttempts = async () =>
      (
        await pool.query<{ key: string }>(
          "select key from graphile_worker.jobs where key = any($1) order by key",
          [[firstKey, retryKey]],
        )
      ).rows.map(({ key }) => key);
    await worker.stop();
    try {
      expect(
        await rpc(owner, "workflows/retry", { executionId, nodeExecutionId: failedNode.id }),
      ).toMatchObject({ ordinal: 2, status: "queued" });
      expect(await queuedAttempts()).toEqual([retryKey]);
      await handles.jobs.cancel(retryKey);
      expect(await queuedAttempts()).toEqual([]);
      const reconciler = createRunReconciler({
        prisma: db,
        sandbox: handles.sandbox,
        jobs: handles.jobs,
        events: createThreadEvents(handles.prisma),
        notifications: handles.notifications,
        runLifetimeTimeoutMs: 60_000,
        secretStore: new EncryptedSecretStore(encryptionKey),
        billingEnabled: false,
        cloudAgent: null,
        paymentWallet: null,
      });
      await reconciler.reconcileOnce();
      await reconciler.stop();
      expect(await queuedAttempts()).toEqual([retryKey]);

      await handles.jobs.enqueue(
        workflowExecuteNodeJob(failedNode.id, 2, new Date(Date.now() + 60_000)),
      );
      await handles.jobs.enqueue(workflowExecuteNodeJob(failedNode.id, 1));
    } finally {
      await worker.start(handlers);
    }
    await vi.waitFor(async () => expect(await queuedAttempts()).toEqual([retryKey]), {
      timeout: 3_000,
      interval: 50,
    });
    expect(await readNode()).toMatchObject({ status: "QUEUED", attempts: failedNode.attempts });

    await handles.jobs.enqueue(workflowExecuteNodeJob(failedNode.id, 2));
    await vi.waitFor(
      async () => {
        expect(await readNode()).toMatchObject({
          status: "FAILED",
          attempts: [...failedNode.attempts, { ordinal: 2, status: "FAILED" }],
        });
      },
      { timeout: 6_000, interval: 50 },
    );
    await rpc(owner, "workflows/cancel", { executionId });
  }, 20_000);

  async function publishBot(cookie: string, name: string) {
    const { id: botId } = await rpc<{ id: string }>(cookie, "bots/create", {
      name,
      title: "",
      description: "",
      instructions: "",
      notifyOnFinish: false,
    });
    const botDraft = await rpc<BotDraft>(cookie, "bots/draft/initialize", { botId });
    await rpc(cookie, "bots/publish", {
      botId,
      expectedRevisionCounter: botDraft.revisionCounter,
      expectedPublishedRevisionId: botDraft.publishedRevisionId,
      idempotencyKey: randomUUID(),
      acknowledgedIssueCodes: botDraft.compatibilityReport.issues
        .filter((issue) => issue.severity === "review")
        .map((issue) => issue.code),
    });
    return botId;
  }

  function keepNodeRunning(nodeKey: string) {
    const run = handles.runtime.run.bind(handles.runtime);
    return vi.spyOn(handles.runtime, "run").mockImplementation((input, context) => {
      const prompt = input.prompt.includes(`Workflow node ${nodeKey}`)
        ? "hang until stopped"
        : input.prompt;
      return run({ ...input, prompt }, context);
    });
  }

  it("runs Agent and Tool nodes through the published Bot and ignores a delivered node replay", async () => {
    const owner = await signup();
    const botId = await publishBot(owner, "Workflow runner");

    const draft = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Review files",
      definition: {
        schemaVersion: 1,
        nodes: [
          { nodeKey: "agent", type: "agent", config: { botId } },
          { nodeKey: "list", type: "tool", config: { botId, toolName: "list_files" } },
          { nodeKey: "wait", type: "delay", config: { delayMs: 60_000 } },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [
          { source: "agent", target: "list" },
          { source: "list", target: "wait" },
          { source: "wait", target: "end" },
        ],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId: draft.id,
    });
    const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", { versionId });
    await vi.waitFor(
      async () => {
        expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ nodeKey: "list", status: "succeeded" }),
            expect.objectContaining({ nodeKey: "wait", status: "running" }),
          ]),
        );
      },
      { timeout: 12_000, interval: 50 },
    );

    const db = asSystem(handles.prisma);
    const runQuery = {
      where: { botId, clientNonce: { startsWith: "workflow-node:" } },
      select: { id: true, status: true, trigger: true },
      orderBy: { id: "asc" as const },
    };
    const runs = await db.run.findMany(runQuery);
    expect(runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ trigger: "workflow", status: "completed" }),
        expect.objectContaining({ trigger: "workflow_tool", status: "completed" }),
      ]),
    );
    expect(runs).toHaveLength(2);
    const node = await db.workflowNodeExecution.findFirstOrThrow({
      where: { workflowExecutionId: executionId, nodeKey: "list" },
      select: { id: true, output: true, finishedAt: true },
    });
    expect(node.output).toEqual({ path: "", entries: expect.any(Array) });
    const replay = workflowExecuteNodeJob(node.id, 1);
    await handles.jobs.enqueue(replay);
    await vi.waitFor(
      async () => {
        const { rows } = await pool.query("select key from graphile_worker.jobs where key = $1", [
          replay.replaceKey,
        ]);
        expect(rows).toEqual([]);
      },
      { timeout: 3_000, interval: 50 },
    );
    expect(await db.run.findMany(runQuery)).toEqual(runs);
    expect(await db.workflowNodeAttempt.count({ where: { nodeExecutionId: node.id } })).toBe(1);
    expect(
      await db.workflowNodeExecution.findFirstOrThrow({
        where: { id: node.id },
        select: { id: true, output: true, finishedAt: true },
      }),
    ).toEqual(node);
    expect(await rpc(owner, "workflows/cancel", { executionId })).toMatchObject({
      status: "cancelled",
    });

    await rpc(owner, "bots/update", { botId, disabledBuiltinTools: ["list_files"] });
    const blocked = await rpc<{ id: string }>(owner, "workflows/start", { versionId });
    await vi.waitFor(
      async () => {
        expect(await rpc(owner, "workflows/execution", { executionId: blocked.id })).toMatchObject({
          status: "failed",
        });
      },
      { timeout: 12_000, interval: 50 },
    );
    const refused = await db.workflowNodeExecution.findFirstOrThrow({
      where: { workflowExecutionId: blocked.id, nodeKey: "list" },
      select: { output: true },
    });
    expect(refused.output).toBeNull();
  }, 20_000);

  it("finishes a workflow when an expression rejects its input", async () => {
    const owner = await signup();
    const draft = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Check order total",
      definition: {
        schemaVersion: 1,
        nodes: [
          {
            nodeKey: "check",
            type: "condition",
            config: { when: { op: "gt", path: "total", value: 10 } },
          },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [{ source: "check", target: "end" }],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId: draft.id,
    });
    const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", {
      versionId,
      input: { total: "unknown" },
    });
    await vi.waitFor(
      async () => {
        expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
          status: "failed",
        });
      },
      { timeout: 6_000, interval: 50 },
    );
    expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeKey: "check",
          status: "failed",
          errorCode: "workflow.expression.type",
        }),
      ]),
    );
  }, 12_000);

  it("checks current approval and workflow permissions before advancing the workflow", async () => {
    const owner = await signup();
    const reviewer = await signup();
    const starter = await signup();
    const { spaceId } = await rpc<{ spaceId: string }>(owner, "me", {});
    const { userId } = await rpc<{ userId: string }>(reviewer, "me", {});
    const { userId: starterUserId } = await rpc<{ userId: string }>(starter, "me", {});
    const db = asSystem(handles.prisma);
    const { organizationId } = await db.space.findUniqueOrThrow({ where: { id: spaceId } });
    const memberId = randomUUID();
    await db.member.create({
      data: { id: memberId, organizationId, userId, role: "admin", createdAt: new Date() },
    });
    const { id: roleId } = await rpc<{ id: string }>(
      owner,
      "organizations/authorization/roles/create",
      {
        organizationId,
        key: "order-reviewer",
        name: "Order reviewer",
        permissions: [{ key: "approval:decide", scope: "space" }],
      },
    );
    const assignment = { organizationId, memberId, roleId };
    await rpc(owner, "organizations/authorization/members/assignRole", assignment);
    const starterMemberId = randomUUID();
    await db.member.create({
      data: {
        id: starterMemberId,
        organizationId,
        userId: starterUserId,
        role: "member",
        createdAt: new Date(),
      },
    });
    await db.spaceMember.update({
      where: { spaceId_userId: { spaceId, userId: starterUserId } },
      data: { role: "guest" },
    });
    const { id: starterRoleId } = await rpc<{ id: string }>(
      owner,
      "organizations/authorization/roles/create",
      {
        organizationId,
        key: "workflow-starter",
        name: "Workflow starter",
        permissions: [{ key: "workflow:run", scope: "space" }],
      },
    );
    const starterAssignment = { organizationId, memberId: starterMemberId, roleId: starterRoleId };
    await rpc(owner, "organizations/authorization/members/assignRole", starterAssignment);
    const draft = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Review order",
      definition: {
        schemaVersion: 1,
        nodes: [
          { nodeKey: "review", type: "approval", config: { approverGroupId: roleId } },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [{ source: "review", target: "end" }],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId: draft.id,
    });

    for (const { decision, beforeResume, finalStatus } of [
      { decision: "approve", beforeResume: null, finalStatus: "succeeded" },
      { decision: "reject", beforeResume: null, finalStatus: "failed" },
      { decision: "approve", beforeResume: "revoke", finalStatus: "failed" },
      { decision: "approve", beforeResume: "change-input", finalStatus: "failed" },
      { decision: "approve", beforeResume: "revoke-starter", finalStatus: "failed" },
    ] as const) {
      const workflowInput = { orderNumber: 35, amount: 20 };
      const { id: executionId } = await rpc<{ id: string }>(
        beforeResume === "revoke-starter" ? starter : owner,
        "workflows/start",
        { versionId, input: workflowInput },
        spaceId,
      );
      const approval = await vi.waitFor(
        async () => {
          const rows = await rpc<{ id: string; executionId: string; requestDigest: string }[]>(
            reviewer,
            "workflows/pendingApprovals",
            {},
            spaceId,
          );
          const pending = rows.find((row) => row.executionId === executionId);
          if (!pending) throw new Error("Expected a pending approval for the workflow");
          return pending;
        },
        { timeout: 6_000, interval: 50 },
      );
      expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nodeKey: "review", status: "waiting_approval" }),
          expect.objectContaining({ nodeKey: "end", status: "pending" }),
        ]),
      );
      const input = {
        approvalId: approval.id,
        presentedDigest: approval.requestDigest,
        decision,
      };
      if (finalStatus === "succeeded") {
        expect((await request(reviewer, "workflows/decide", input)).status).toBe(404);
        expect((await request(owner, "workflows/decide", input)).status).toBe(409);
        expect(
          (
            await request(
              reviewer,
              "workflows/decide",
              { ...input, presentedDigest: "wrong" },
              spaceId,
            )
          ).status,
        ).toBe(409);
        await rpc(owner, "organizations/authorization/members/unassignRole", assignment);
        expect((await request(reviewer, "workflows/decide", input, spaceId)).status).toBe(403);
        await rpc(owner, "organizations/authorization/members/assignRole", assignment);
        await db.workflowExecution.update({
          where: { id: executionId },
          data: { input: { ...workflowInput, amount: 50 } },
        });
        expect((await request(reviewer, "workflows/decide", input, spaceId)).status).toBe(409);
        await db.workflowExecution.update({
          where: { id: executionId },
          data: { input: workflowInput },
        });
      }
      if (beforeResume) await worker.stop();
      try {
        expect(await rpc(reviewer, "workflows/decide", input, spaceId)).toMatchObject({
          status: decision === "approve" ? "approved" : "rejected",
        });
        if (beforeResume === "revoke") {
          await rpc(owner, "organizations/authorization/members/unassignRole", assignment);
        } else if (beforeResume === "revoke-starter") {
          await rpc(owner, "organizations/authorization/members/unassignRole", starterAssignment);
          expect((await request(starter, "workflows/start", { versionId }, spaceId)).status).toBe(
            403,
          );
        } else if (beforeResume === "change-input") {
          await db.workflowExecution.update({
            where: { id: executionId },
            data: { input: { ...workflowInput, orderNumber: 36 } },
          });
        }
      } finally {
        if (beforeResume) await worker.start(handlers);
      }
      await vi.waitFor(
        async () => {
          expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
            status: finalStatus,
          });
        },
        { timeout: 6_000, interval: 50 },
      );
      if (beforeResume) {
        expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              nodeKey: "review",
              status: "failed",
              errorCode:
                beforeResume === "change-input"
                  ? "workflow.approval.stale"
                  : "workflow.approval.forbidden",
            }),
            expect.objectContaining({ nodeKey: "end", status: "cancelled" }),
          ]),
        );
      }
      if (beforeResume === "revoke") {
        await rpc(owner, "organizations/authorization/members/assignRole", assignment);
      }
    }
  }, 30_000);

  it("finishes the approval attempt when its deadline expires", async () => {
    const owner = await signup();
    const draft = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Review before deadline",
      definition: {
        schemaVersion: 1,
        nodes: [
          { nodeKey: "review", type: "approval", config: { expiresInMs: 1_000 } },
          { nodeKey: "wait", type: "delay", config: { delayMs: 60_000 } },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [
          { source: "review", target: "end" },
          { source: "wait", target: "end" },
        ],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId: draft.id,
    });
    const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", { versionId });
    await vi.waitFor(
      async () => {
        expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
          status: "failed",
        });
      },
      { timeout: 6_000, interval: 50 },
    );
    const db = asSystem(handles.prisma);
    const approval = await db.workflowApproval.findFirstOrThrow({
      where: { workflowExecutionId: executionId },
    });
    expect(approval.status).toBe("EXPIRED");
    const attempt = await db.workflowNodeAttempt.findFirstOrThrow({
      where: { nodeExecutionId: approval.nodeExecutionId ?? "" },
      select: { status: true, finishedAt: true },
    });
    expect(attempt).toEqual({ status: "FAILED", finishedAt: expect.any(Date) });
  }, 12_000);

  it("keeps every parallel delay wake and releases the next branch before joining", async () => {
    const owner = await signup();
    const branches = Array.from({ length: 9 }, (_, index) => ({
      nodeKey: `branch-${index}`,
      type: "delay",
      config: { delayMs: index < 7 ? 5_500 : index === 7 ? 3_000 : 0 },
    }));
    const draft = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Review parallel results",
      definition: {
        schemaVersion: 1,
        nodes: [...branches, { nodeKey: "join", type: "end", config: {} }],
        edges: branches.map(({ nodeKey }) => ({ source: nodeKey, target: "join" })),
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId: draft.id,
    });
    const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", { versionId });
    const db = asSystem(handles.prisma);
    await vi.waitFor(
      async () => {
        const waiting = await db.workflowNodeExecution.findMany({
          where: { workflowExecutionId: executionId, nextRunAt: { not: null } },
          select: { nextRunAt: true },
        });
        expect(waiting).toHaveLength(8);
        const { rows } = await pool.query<{ run_at: Date }>(
          "select run_at from graphile_worker.jobs where key like $1",
          [`workflow:schedule:${executionId}:%`],
        );
        expect(rows.map((row) => row.run_at.getTime()).sort()).toEqual(
          waiting.map((row) => row.nextRunAt!.getTime()).sort(),
        );
      },
      { timeout: 2_000, interval: 50 },
    );
    await vi.waitFor(
      async () => {
        expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
          status: "succeeded",
        });
      },
      { timeout: 12_000, interval: 50 },
    );
    const nodes = await db.workflowNodeExecution.findMany({
      where: { workflowExecutionId: executionId },
      select: {
        nodeKey: true,
        status: true,
        finishedAt: true,
        attempts: { select: { startedAt: true } },
      },
    });
    expect(nodes).toHaveLength(10);
    expect(nodes.every((node) => node.status === "SUCCEEDED" && node.attempts.length === 1)).toBe(
      true,
    );
    const longBranch = nodes.find((node) => node.nodeKey === "branch-0")!;
    const shortBranch = nodes.find((node) => node.nodeKey === "branch-7")!;
    const overflow = nodes.find((node) => node.nodeKey === "branch-8")!;
    const join = nodes.find((node) => node.nodeKey === "join")!;
    expect(overflow.attempts[0]!.startedAt.getTime()).toBeGreaterThanOrEqual(
      shortBranch.finishedAt!.getTime(),
    );
    expect(overflow.finishedAt!.getTime()).toBeLessThan(longBranch.finishedAt!.getTime());
    expect(join.attempts[0]!.startedAt.getTime()).toBeGreaterThanOrEqual(
      Math.max(...nodes.filter((node) => node !== join).map((node) => node.finishedAt!.getTime())),
    );
  }, 20_000);

  function holdRunCleanup(botId: string, action: "timeout" | "cancel", trigger = "workflow") {
    const releaseCleanup = deferred<void>();
    const db = asSystem(handles.prisma);
    const publish = realtime.publish.bind(realtime);
    let heldRequestId: string | undefined;
    const notifications = vi
      .spyOn(realtime, "publish")
      .mockImplementation(async (topic, payload) => {
        if (topic.startsWith("thread:") && !heldRequestId) {
          const request = await db.runControlRequest.findFirst({
            where: {
              action,
              cleanupCompletedAt: null,
              run: { botId, trigger },
            },
            select: { id: true, run: { select: { threadId: true } } },
          });
          // Run controls commit before the notification that precedes cleanup.
          if (request && topic === threadTopic(request.run.threadId)) {
            heldRequestId = request.id;
            await releaseCleanup.promise;
          }
        }
        return publish(topic, payload);
      });
    return {
      async wait() {
        await vi.waitFor(() => expect(heldRequestId).toEqual(expect.any(String)), {
          timeout: 8_000,
        });
        return db.runControlRequest.findUniqueOrThrow({ where: { id: heldRequestId! } });
      },
      release: releaseCleanup.resolve,
      restore() {
        releaseCleanup.resolve();
        notifications.mockRestore();
      },
    };
  }

  it("waits for Run cleanup before settling an Agent node deadline", async () => {
    const owner = await signup();
    const botId = await publishBot(owner, "Deadline runner");
    const draft = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "Run a bounded task",
      definition: {
        schemaVersion: 1,
        nodes: [
          { nodeKey: "deadline", type: "agent", timeoutMs: 2_500, config: { botId } },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [{ source: "deadline", target: "end" }],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId: draft.id,
    });
    const scripted = keepNodeRunning("deadline");
    const cleanup = holdRunCleanup(botId, "timeout");
    const db = asSystem(handles.prisma);
    try {
      const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", {
        versionId,
      });
      const control = await cleanup.wait();
      expect(control.cleanupCompletedAt).toBeNull();
      await vi.waitFor(async () => {
        expect(
          await db.workflowExecutionEvent.count({
            where: {
              workflowExecutionId: executionId,
              eventType: WORKFLOW_SCHEDULE_EVENT_KIND,
              payload: {
                path: ["transitionKey"],
                equals: workflowRunTerminalSourceKey(control.runId, "pending"),
              },
            },
          }),
        ).toBe(1);
      });
      expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
        status: "running",
      });
      expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nodeKey: "deadline", status: "running" }),
          expect.objectContaining({ nodeKey: "end", status: "pending" }),
        ]),
      );
      cleanup.release();
      await vi.waitFor(
        async () => {
          expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
            status: "failed",
          });
        },
        { timeout: 6_000, interval: 50 },
      );
      expect(
        await db.runControlRequest.findUniqueOrThrow({ where: { id: control.id } }),
      ).toMatchObject({
        cleanupCompletedAt: expect.any(Date),
      });
      expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nodeKey: "deadline", status: "timed_out" }),
          expect.objectContaining({ nodeKey: "end", status: "cancelled" }),
        ]),
      );
    } finally {
      cleanup.restore();
      scripted.mockRestore();
    }
  }, 20_000);

  it("drops a late Tool result and settles its deadline after Run cleanup", async () => {
    const owner = await signup();
    const botId = await publishBot(owner, "Tool deadline runner");
    const draft = await rpc<{ id: string }>(owner, "workflows/create", {
      name: "List files within a deadline",
      definition: {
        schemaVersion: 1,
        nodes: [
          {
            nodeKey: "list",
            type: "tool",
            timeoutMs: 2_500,
            config: { botId, toolName: "list_files" },
          },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [{ source: "list", target: "end" }],
      },
    });
    const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
      definitionId: draft.id,
    });
    const releaseTool = deferred<void>();
    const listFiles = handles.sandbox.listFiles.bind(handles.sandbox);
    const provider = vi
      .spyOn(handles.sandbox, "listFiles")
      .mockImplementation(async (computer, path, context) => {
        if (context.botId === botId) await releaseTool.promise;
        return listFiles(computer, path, context);
      });
    const cleanup = holdRunCleanup(botId, "timeout", "workflow_tool");
    const db = asSystem(handles.prisma);
    try {
      const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", {
        versionId,
      });
      await vi.waitFor(
        () => {
          const call = provider.mock.calls.find(([, , context]) => context.botId === botId);
          expect(call?.[2].signal.aborted).toBe(true);
        },
        { timeout: 7_000, interval: 50 },
      );
      releaseTool.resolve();
      const { id: runId } = await db.run.findFirstOrThrow({
        where: { botId, trigger: "workflow_tool" },
      });
      await vi.waitFor(
        async () => {
          expect(
            await db.run.findUnique({ where: { id: runId }, select: { status: true } }),
          ).toEqual({ status: "failed" });
        },
        { timeout: 5_000, interval: 50 },
      );
      const control = await cleanup.wait();
      expect(control).toMatchObject({ runId, cleanupCompletedAt: null });
      expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
        status: "running",
      });
      const node = await db.workflowNodeExecution.findFirstOrThrow({
        where: { workflowExecutionId: executionId, nodeKey: "list" },
        select: { id: true, status: true, output: true },
      });
      expect(node).toMatchObject({ status: "RUNNING", output: null });
      cleanup.release();
      await vi.waitFor(
        async () => {
          expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
            status: "failed",
          });
        },
        { timeout: 6_000, interval: 50 },
      );
      expect(
        await db.workflowNodeExecution.findUniqueOrThrow({ where: { id: node.id } }),
      ).toMatchObject({
        status: "TIMED_OUT",
        output: null,
      });
      expect(
        await db.runControlRequest.findUniqueOrThrow({ where: { id: control.id } }),
      ).toMatchObject({
        cleanupCompletedAt: expect.any(Date),
      });
    } finally {
      releaseTool.resolve();
      cleanup.restore();
      provider.mockRestore();
    }
  }, 24_000);

  it.each([
    {
      name: "waits for every linked Run cleanup when cancelling a running Workflow",
      legacy: false,
    },
    { name: "recovers linked Runs when retrying a legacy Workflow cancellation", legacy: true },
  ])(
    "$name",
    async ({ legacy }) => {
      const owner = await signup();
      const outsider = await signup();
      const botId = await publishBot(owner, "Cancellable runner");
      const siblingBotId = await publishBot(owner, "Parallel runner");
      const draft = await rpc<{ id: string }>(owner, "workflows/create", {
        name: "Run until stopped",
        definition: {
          schemaVersion: 1,
          nodes: [
            { nodeKey: "job", type: "agent", config: { botId } },
            { nodeKey: "job-sibling", type: "agent", config: { botId: siblingBotId } },
            { nodeKey: "end", type: "end", config: {} },
          ],
          edges: [
            { source: "job", target: "end" },
            { source: "job-sibling", target: "end" },
          ],
        },
      });
      const { versionId } = await rpc<{ versionId: string }>(owner, "workflows/publish", {
        definitionId: draft.id,
      });
      const scripted = keepNodeRunning("job");
      const cleanup = holdRunCleanup(botId, "cancel");
      const db = asSystem(handles.prisma);
      const runFilter = { botId: { in: [botId, siblingBotId] }, trigger: "workflow" };
      try {
        const { id: executionId } = await rpc<{ id: string }>(owner, "workflows/start", {
          versionId,
        });
        const runs = await vi.waitFor(
          async () => {
            const runs = await db.run.findMany({ where: runFilter });
            expect(runs.map((run) => run.status)).toEqual(["running", "running"]);
            return runs;
          },
          { timeout: 6_000, interval: 50 },
        );
        const runId = runs.find((run) => run.botId === botId)!.id;
        const siblingRunId = runs.find((run) => run.botId === siblingBotId)!.id;
        if (legacy) {
          const finishedAt = new Date();
          await db.$transaction(async (tx) => {
            await tx.workflowExecution.update({
              where: { id: executionId },
              data: { status: "CANCELLED", finishedAt },
            });
            await tx.workflowNodeExecution.updateMany({
              where: { workflowExecutionId: executionId },
              data: { status: "CANCELLED", finishedAt },
            });
          });
        }
        expect((await request(outsider, "workflows/cancel", { executionId })).status).toBe(404);
        const pendingStatus = legacy ? "cancelled" : "cancelling";
        const requested = await rpc<{ status: string }>(owner, "workflows/cancel", { executionId });
        const linked = await db.run.findUniqueOrThrow({ where: { id: runId } });
        expect(
          requested.status,
          `Linked Run status after Workflow cancellation: ${linked.status}`,
        ).toBe(pendingStatus);
        const control = await cleanup.wait();
        expect(control).toMatchObject({ runId, cleanupCompletedAt: null });
        await vi.waitFor(async () => {
          expect(
            await db.runControlRequest.findFirst({
              where: { runId: siblingRunId, action: "cancel" },
            }),
          ).toMatchObject({ cleanupCompletedAt: expect.any(Date) });
        });
        expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
          status: pendingStatus,
        });
        expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ nodeKey: "job", status: legacy ? "cancelled" : "running" }),
            expect.objectContaining({ nodeKey: "end", status: "cancelled" }),
          ]),
        );
        expect(await rpc(owner, "workflows/cancel", { executionId })).toMatchObject({
          status: pendingStatus,
        });
        expect(
          await db.runControlRequest.count({
            where: { runId: { in: [runId, siblingRunId] }, action: "cancel" },
          }),
        ).toBe(2);
        cleanup.release();
        await vi.waitFor(
          async () => {
            expect(await rpc(owner, "workflows/execution", { executionId })).toMatchObject({
              status: "cancelled",
            });
            expect(
              await db.runControlRequest.findUniqueOrThrow({ where: { id: control.id } }),
            ).toMatchObject({ cleanupCompletedAt: expect.any(Date) });
          },
          { timeout: 6_000, interval: 50 },
        );
        expect(await db.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
          status: "cancelled",
        });
        expect(await rpc(owner, "workflows/nodes", { executionId })).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ nodeKey: "job", status: "cancelled" }),
            expect.objectContaining({ nodeKey: "job-sibling", status: "cancelled" }),
            expect.objectContaining({ nodeKey: "end", status: "cancelled" }),
          ]),
        );
      } finally {
        cleanup.restore();
        scripted.mockRestore();
        for (const { id: runId } of await db.run.findMany({
          where: { ...runFilter, status: "running" },
        })) {
          await rpc(owner, "runs/cancel", { runId, idempotencyKey: randomUUID() });
        }
      }
    },
    20_000,
  );
});

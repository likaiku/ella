import { workflowExecuteNodeJob } from "@ella/adapter-kit";
import { WORKFLOW_APPROVAL_COMMENT_MAX, WORKFLOW_APPROVAL_DECIDED_KIND } from "@ella/contracts";
import { DEFAULT_WORKFLOW_QUOTA } from "@ella/core";
import { describe, expect, it, vi } from "vitest";
import { listPendingWorkflowApprovals } from "./workflow-api.js";
import { resumeWorkflowApproval, workflowApproverGroupIdForSpace } from "./workflow-approval.js";
import { applyWorkflowSchedule, createWorkflowExecution } from "./workflow-execution.js";
import {
  isPublishedWorkflowVersion,
  readApprovalStatus,
  readExecutionStatus,
  readNodeStatus,
  storedExecutionStatus,
  workflowApprovalRequestDigest,
} from "./workflow-row.js";

const definition = {
  schemaVersion: 1,
  nodes: [
    { nodeKey: "start", type: "agent", config: {} },
    { nodeKey: "done", type: "end", config: {} },
  ],
  edges: [{ source: "start", target: "done" }],
};

describe("committed workflow status values", () => {
  it("reads stored execution, node, approval, and version statuses without rewriting them", () => {
    expect(readExecutionStatus("PENDING")).toBe("queued");
    expect(readExecutionStatus("RUNNING")).toBe("running");
    expect(readExecutionStatus("COMPLETED")).toBe("succeeded");
    expect(readExecutionStatus("TIMED_OUT")).toBe("failed");
    expect(readNodeStatus("PENDING")).toBe("pending");
    expect(readNodeStatus("SUCCEEDED")).toBe("succeeded");
    expect(readNodeStatus("WAITING_APPROVAL")).toBe("waiting_approval");
    expect(readNodeStatus("WAITING", new Date("2026-12-02T00:00:00.000Z"))).toBe("running");
    expect(readNodeStatus("WAITING", null)).toBe("waiting_approval");
    expect(readApprovalStatus("PENDING")).toBe("pending");
    expect(storedExecutionStatus("queued")).toBe("PENDING");
    expect(isPublishedWorkflowVersion("PUBLISHED")).toBe(true);
    expect(isPublishedWorkflowVersion("published")).toBe(true);
    expect(isPublishedWorkflowVersion("ARCHIVED")).toBe(false);
  });
});

describe("createWorkflowExecution committed rows", () => {
  it("accepts a PUBLISHED version and rejects an archived one", async () => {
    const published = versionPrisma("PUBLISHED");
    const created = await createWorkflowExecution(
      { prisma: published.prisma as never, jobs: published.jobs },
      { spaceId: "space-1", workflowVersionId: "ver-1", startedByUserId: "user-1" },
    );
    expect(created.definitionDigest).toBe("sha256:from-version");
    expect(published.tx.workflowExecution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "PENDING" }),
    });

    const archived = versionPrisma("ARCHIVED");
    await expect(
      createWorkflowExecution(
        { prisma: archived.prisma as never, jobs: archived.jobs },
        { spaceId: "space-1", workflowVersionId: "ver-1", startedByUserId: "user-1" },
      ),
    ).rejects.toMatchObject({ code: "workflow.version.unpublished" });
    expect(archived.tx.workflowExecution.create).not.toHaveBeenCalled();
  });

  it("refuses an input larger than the Space payload limit", async () => {
    const harness = versionPrisma("PUBLISHED");
    await expect(
      createWorkflowExecution(
        { prisma: harness.prisma as never, jobs: harness.jobs },
        {
          spaceId: "space-1",
          workflowVersionId: "ver-1",
          startedByUserId: "user-1",
          input: { text: "x".repeat(200) },
          quota: { ...DEFAULT_WORKFLOW_QUOTA, maxPayloadBytes: 50 },
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.quota.payload" });
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses a start that would exceed the Space's concurrent runs", async () => {
    const harness = versionPrisma("PUBLISHED");
    harness.tx.workflowExecution.count.mockResolvedValue(2);
    await expect(
      createWorkflowExecution(
        { prisma: harness.prisma as never, jobs: harness.jobs },
        {
          spaceId: "space-1",
          workflowVersionId: "ver-1",
          startedByUserId: "user-1",
          quota: { ...DEFAULT_WORKFLOW_QUOTA, maxConcurrentRuns: 2 },
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.quota.concurrency" });
    expect(harness.tx.$queryRaw).toHaveBeenCalled();
    expect(harness.tx.workflowExecution.create).not.toHaveBeenCalled();
  });
});

describe("applyWorkflowSchedule committed rows", () => {
  it("advances a PENDING execution and leaves a COMPLETED row unchanged", async () => {
    const pending = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "PENDING",
      workflowVersion: { id: "ver-1", definition, definitionDigest: "sha256:from-version" },
      nodeExecutions: [
        { id: "n1", nodeKey: "start", status: "PENDING", nextRunAt: null },
        { id: "n2", nodeKey: "done", status: "PENDING", nextRunAt: null },
      ],
      approvals: [],
    });
    await applyWorkflowSchedule(
      { prisma: pending.prisma as never, jobs: pending.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "2" },
    );
    expect(pending.updates).toContainEqual({
      model: "execution",
      id: "exec-1",
      data: { status: "RUNNING" },
    });
    expect(pending.updates).toContainEqual({
      model: "node",
      id: "n1",
      data: { status: "QUEUED" },
    });
    expect(pending.events[0]?.eventType).toBe("schedule.transition");

    const done = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "COMPLETED",
      workflowVersion: { id: "ver-1", definition, definitionDigest: "sha256:from-version" },
      nodeExecutions: [],
      approvals: [],
    });
    await applyWorkflowSchedule(
      { prisma: done.prisma as never, jobs: done.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "3" },
    );
    expect(done.updates).toEqual([]);
  });

  it("fails a v2 node with a skipped direct predecessor", async () => {
    const v2 = {
      ...definition,
      ioVersion: 2 as const,
      nodes: [
        { nodeKey: "branch", type: "condition", config: {} },
        { nodeKey: "done", type: "end", config: {} },
      ],
      edges: [{ source: "branch", target: "done", when: "false" }],
    };
    const harness = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "RUNNING",
      workflowVersion: { id: "ver-1", definition: v2, definitionDigest: "sha256:from-version" },
      nodeExecutions: [
        { id: "n1", nodeKey: "branch", status: "SKIPPED", nextRunAt: null },
        { id: "n2", nodeKey: "done", status: "PENDING", nextRunAt: null },
      ],
      approvals: [],
    });

    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "2" },
    );

    expect(harness.updates).toContainEqual({
      model: "node",
      id: "n2",
      data: expect.objectContaining({
        status: "FAILED",
        error: { code: "workflow.context.skipped" },
      }),
    });
  });

  it("keeps legacy v1 readiness for a skipped predecessor", async () => {
    const v1 = {
      ...definition,
      nodes: [
        { nodeKey: "branch", type: "condition", config: {} },
        { nodeKey: "done", type: "end", config: {} },
      ],
      edges: [{ source: "branch", target: "done", when: "false" }],
    };
    const harness = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "RUNNING",
      workflowVersion: { id: "ver-1", definition: v1, definitionDigest: "sha256:from-version" },
      nodeExecutions: [
        { id: "n1", nodeKey: "branch", status: "SKIPPED", nextRunAt: null },
        { id: "n2", nodeKey: "done", status: "PENDING", nextRunAt: null },
      ],
      approvals: [],
    });

    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "2" },
    );

    expect(
      harness.updates.find((update) => update.model === "node" && update.id === "n2")?.data,
    ).toEqual({ status: "QUEUED" });
    expect(
      harness.updates.some(
        (update) =>
          update.id === "n2" && JSON.stringify(update.data).includes("workflow.context.skipped"),
      ),
    ).toBe(false);
  });

  it("finishes a WAITING delay from nextRunAt and expires a PENDING approval", async () => {
    const due = new Date(Date.now() - 1000);
    const harness = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "RUNNING",
      workflowVersion: {
        id: "ver-1",
        definition: {
          schemaVersion: 1,
          nodes: [
            { nodeKey: "wait", type: "delay", config: {} },
            { nodeKey: "gate", type: "approval", config: {} },
          ],
          edges: [{ source: "wait", target: "gate" }],
        },
        definitionDigest: "sha256:from-version",
      },
      nodeExecutions: [
        { id: "delay", nodeKey: "wait", status: "WAITING", nextRunAt: due },
        { id: "gate", nodeKey: "gate", status: "WAITING_APPROVAL", nextRunAt: null },
      ],
      approvals: [
        {
          id: "ap-1",
          status: "PENDING",
          expiresAt: due,
          nodeExecutionId: "gate",
        },
      ],
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "4" },
    );
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "node",
        id: "delay",
        data: expect.objectContaining({ status: "SUCCEEDED", nextRunAt: null }),
      }),
    );
    expect(harness.updates).toContainEqual({
      model: "approval",
      id: "ap-1",
      data: { status: "EXPIRED" },
    });
    expect(harness.approvalWheres).toContainEqual(
      expect.objectContaining({
        id: "ap-1",
        spaceId: "space-1",
        status: { in: expect.arrayContaining(["PENDING", "pending"]) },
      }),
    );
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "node",
        id: "gate",
        data: expect.objectContaining({
          status: "FAILED",
          error: { code: "workflow.approval.expired" },
        }),
      }),
    );
    expect(harness.attemptWrites).toContainEqual({
      where: { nodeExecutionId: "gate", spaceId: "space-1", ordinal: 1 },
      data: { status: "FAILED", finishedAt: expect.any(Date) },
    });
  });

  it("does not expire an approval that is no longer pending", async () => {
    const due = new Date(Date.now() - 1000);
    const harness = scheduleHarness(
      {
        id: "exec-1",
        spaceId: "space-1",
        status: "RUNNING",
        workflowVersion: {
          id: "ver-1",
          definition: {
            schemaVersion: 1,
            nodes: [
              { nodeKey: "wait", type: "delay", config: {} },
              { nodeKey: "gate", type: "approval", config: {} },
            ],
            edges: [{ source: "wait", target: "gate" }],
          },
          definitionDigest: "sha256:from-version",
        },
        nodeExecutions: [
          { id: "delay", nodeKey: "wait", status: "WAITING", nextRunAt: due },
          { id: "gate", nodeKey: "gate", status: "WAITING_APPROVAL", nextRunAt: null },
        ],
        approvals: [
          {
            id: "ap-1",
            status: "PENDING",
            expiresAt: due,
            nodeExecutionId: "gate",
          },
        ],
      },
      { approvalUpdateCount: 0 },
    );
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "4" },
    );
    expect(harness.updates.some((update) => update.model === "approval")).toBe(false);
    expect(harness.updates.some((update) => update.id === "gate")).toBe(false);
  });

  it("leaves a delay running when the wake is earlier than its ready instant", async () => {
    const harness = delayHarness({
      nodeStatus: "RUNNING",
      nextRunAt: new Date(Date.now() + 60_000),
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "5" },
    );
    expect(harness.updates.filter((update) => update.model === "node")).toEqual([]);
    expect(harness.attemptWrites).toEqual([]);
  });

  it("finishes a late wake when the delay could complete within its timeout", async () => {
    const startedAt = new Date(Date.now() - 10_000);
    const harness = delayHarness({
      nodeStatus: "RUNNING",
      nextRunAt: new Date(startedAt.getTime() + 1_000),
      timeoutMs: 5_000,
      attemptStartedAt: startedAt,
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "6" },
    );
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "node",
        id: "delay",
        data: expect.objectContaining({ status: "SUCCEEDED", nextRunAt: null }),
      }),
    );
    expect(harness.updates.some((update) => update.data.status === "TIMED_OUT")).toBe(false);
  });

  it("leaves a delay running when the wake is earlier than its timeout", async () => {
    const startedAt = new Date();
    const harness = delayHarness({
      nodeStatus: "RUNNING",
      nextRunAt: new Date(startedAt.getTime() + 60_000),
      timeoutMs: 30_000,
      attemptStartedAt: startedAt,
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "7" },
    );
    expect(harness.updates.filter((update) => update.model === "node")).toEqual([]);
    expect(harness.attemptWrites).toEqual([]);
  });

  it("times out a delay that cannot finish by its configured timeout", async () => {
    const startedAt = new Date(Date.now() - 10_000);
    const harness = delayHarness({
      nodeStatus: "WAITING",
      nextRunAt: new Date(Date.now() + 60_000),
      timeoutMs: 5_000,
      attemptStartedAt: startedAt,
      currentOrdinal: 2,
      downstream: true,
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "8" },
    );
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "node",
        id: "delay",
        data: expect.objectContaining({ status: "TIMED_OUT", nextRunAt: null }),
      }),
    );
    expect(harness.attemptWrites).toContainEqual({
      where: expect.objectContaining({ nodeExecutionId: "delay", ordinal: 2 }),
      data: expect.objectContaining({ status: "FAILED" }),
    });
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "execution",
        id: "exec-1",
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "node",
        id: "done",
        data: expect.objectContaining({ status: "CANCELLED" }),
      }),
    );
  });

  it("automatically retries a failed side-effect-free node while budget remains", async () => {
    const harness = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "RUNNING",
      workflowVersion: {
        id: "ver-1",
        definition: {
          schemaVersion: 1,
          nodes: [
            { nodeKey: "check", type: "condition", config: {}, retry: { maxRetries: 1 } },
            { nodeKey: "end", type: "end", config: {} },
          ],
          edges: [{ source: "check", target: "end" }],
        },
        definitionDigest: "sha256:from-version",
      },
      nodeExecutions: [
        { id: "check", nodeKey: "check", status: "FAILED", nextRunAt: null, currentOrdinal: 1 },
        { id: "end", nodeKey: "end", status: "PENDING", nextRunAt: null },
      ],
      approvals: [],
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "7" },
    );
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "node",
        id: "check",
        data: expect.objectContaining({ status: "QUEUED" }),
      }),
    );
    expect(harness.jobs.enqueueIn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ...workflowExecuteNodeJob("check", 2),
        replaceKey: "workflow:node:check:2",
      }),
    );
    expect(harness.updates).not.toContainEqual(
      expect.objectContaining({
        model: "execution",
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("stops automatic retries once the node budget is spent", async () => {
    const harness = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "RUNNING",
      workflowVersion: {
        id: "ver-1",
        definition: {
          schemaVersion: 1,
          nodes: [
            { nodeKey: "check", type: "condition", config: {}, retry: { maxRetries: 1 } },
            { nodeKey: "end", type: "end", config: {} },
          ],
          edges: [{ source: "check", target: "end" }],
        },
        definitionDigest: "sha256:from-version",
      },
      nodeExecutions: [
        { id: "check", nodeKey: "check", status: "FAILED", nextRunAt: null, currentOrdinal: 2 },
        { id: "end", nodeKey: "end", status: "PENDING", nextRunAt: null },
      ],
      approvals: [],
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "8" },
    );
    expect(harness.jobs.enqueue).not.toHaveBeenCalled();
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "execution",
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("never retries a failed Tool node without a person asking for it", async () => {
    const harness = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "RUNNING",
      workflowVersion: {
        id: "ver-1",
        definition: {
          schemaVersion: 1,
          nodes: [
            { nodeKey: "call", type: "tool", config: {}, retry: { maxRetries: 5 } },
            { nodeKey: "end", type: "end", config: {} },
          ],
          edges: [{ source: "call", target: "end" }],
        },
        definitionDigest: "sha256:from-version",
      },
      nodeExecutions: [
        { id: "call", nodeKey: "call", status: "FAILED", nextRunAt: null, currentOrdinal: 1 },
        { id: "end", nodeKey: "end", status: "PENDING", nextRunAt: null },
      ],
      approvals: [],
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "9" },
    );
    expect(harness.jobs.enqueue).not.toHaveBeenCalled();
    expect(harness.updates).toContainEqual(
      expect.objectContaining({
        model: "execution",
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("leaves a cancelled delay and a retrying delay unchanged after the timeout", async () => {
    const startedAt = new Date(Date.now() - 10_000);
    const past = new Date(Date.now() - 1_000);
    const harness = scheduleHarness({
      id: "exec-1",
      spaceId: "space-1",
      status: "RUNNING",
      workflowVersion: {
        id: "ver-1",
        definition: {
          schemaVersion: 1,
          nodes: [
            { nodeKey: "wait", type: "delay", config: {}, timeoutMs: 1_000 },
            { nodeKey: "again", type: "delay", config: {}, timeoutMs: 1_000 },
          ],
          edges: [],
        },
        definitionDigest: "sha256:from-version",
      },
      nodeExecutions: [
        {
          id: "delay",
          nodeKey: "wait",
          status: "CANCELLED",
          nextRunAt: past,
          attemptStartedAt: startedAt,
        },
        {
          id: "again",
          nodeKey: "again",
          status: "RETRY_WAIT",
          nextRunAt: past,
          currentOrdinal: 2,
          attemptStartedAt: startedAt,
        },
      ],
      approvals: [],
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "9" },
    );
    expect(harness.updates.filter((update) => update.model === "node")).toEqual([]);
    expect(harness.attemptWrites).toEqual([]);
  });

  it("does not time out a delay after the execution is cancelled", async () => {
    const harness = delayHarness({
      executionStatus: "CANCELLED",
      nodeStatus: "RUNNING",
      nextRunAt: new Date(Date.now() + 60_000),
      timeoutMs: 1_000,
      attemptStartedAt: new Date(Date.now() - 10_000),
    });
    await applyWorkflowSchedule(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      { spaceId: "space-1", executionId: "exec-1", transitionKey: "10" },
    );
    expect(harness.updates).toEqual([]);
    expect(harness.attemptWrites).toEqual([]);
  });
});

describe("resumeWorkflowApproval committed rows", () => {
  it("approves a PENDING approval whose digest is stored on approvalObject", async () => {
    const harness = approvalHarness({
      status: "PENDING",
      nodeStatus: "WAITING_APPROVAL",
      executionStatus: "RUNNING",
      member: true,
    });
    await resumeWorkflowApproval(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      {
        spaceId: "space-1",
        approvalId: "ap-1",
        actorUserId: "member",
        presentedDigest: harness.requestDigest,
        decision: "approve",
      },
    );
    expect(harness.updates).toContainEqual(
      expect.objectContaining({ status: "APPROVED", decidedByUserId: "member" }),
    );
    expect(harness.writes[0]?.where.status).toEqual({
      in: expect.arrayContaining(["PENDING", "pending"]),
    });
    expect(harness.writes[0]?.where).toMatchObject({
      OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
    });
    expect(harness.nodeUpdates[0]?.status).toBe("RUNNING");
    expect(harness.events[0]).toEqual(
      expect.objectContaining({
        eventType: WORKFLOW_APPROVAL_DECIDED_KIND,
        actorUserId: "member",
        payload: expect.objectContaining({
          approvalId: "ap-1",
          decision: "approved",
          riskLevel: "HIGH_RISK_WRITE",
        }),
      }),
    );
    expect(harness.jobs.enqueueIn).toHaveBeenCalledOnce();
  });

  it("stores a trimmed reviewer comment and records null when the comment is omitted", async () => {
    const noted = approvalHarness({
      status: "PENDING",
      nodeStatus: "WAITING_APPROVAL",
      executionStatus: "RUNNING",
      member: true,
      riskLevel: "FINANCIAL",
    });
    const result = await resumeWorkflowApproval(
      { prisma: noted.prisma as never, jobs: noted.jobs },
      {
        spaceId: "space-1",
        approvalId: "ap-1",
        actorUserId: "member",
        presentedDigest: noted.requestDigest,
        decision: "reject",
        comment: "  hold the payment  ",
      },
    );
    expect(result).toEqual({ decisionNote: "hold the payment" });
    expect(noted.updates[0]).toEqual(
      expect.objectContaining({ status: "REJECTED", decisionNote: "hold the payment" }),
    );
    expect(noted.events[0]?.payload).toEqual(
      expect.objectContaining({
        decision: "rejected",
        riskLevel: "FINANCIAL",
        decisionNote: "hold the payment",
      }),
    );
    expect(noted.jobs.enqueueIn).toHaveBeenCalledOnce();

    const plain = approvalHarness({
      status: "PENDING",
      nodeStatus: "WAITING_APPROVAL",
      executionStatus: "RUNNING",
      member: true,
    });
    await resumeWorkflowApproval(
      { prisma: plain.prisma as never, jobs: plain.jobs },
      {
        spaceId: "space-1",
        approvalId: "ap-1",
        actorUserId: "member",
        presentedDigest: plain.requestDigest,
        decision: "approve",
      },
    );
    expect(plain.updates[0]).toEqual(expect.objectContaining({ decisionNote: null }));
    expect(plain.events[0]?.payload).not.toHaveProperty("decisionNote");
  });

  it("does not rewrite a completed decision", async () => {
    const closed = approvalHarness({
      status: "APPROVED",
      nodeStatus: "RUNNING",
      executionStatus: "RUNNING",
      member: true,
    });
    await expect(
      resumeWorkflowApproval(
        { prisma: closed.prisma as never, jobs: closed.jobs },
        {
          spaceId: "space-1",
          approvalId: "ap-1",
          actorUserId: "member",
          presentedDigest: closed.requestDigest,
          decision: "reject",
          comment: "changed my mind",
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.approval.closed" });
    expect(closed.writes).toEqual([]);
    expect(closed.events).toEqual([]);

    const raced = approvalHarness({
      status: "PENDING",
      nodeStatus: "WAITING_APPROVAL",
      executionStatus: "RUNNING",
      member: true,
      writeCount: 0,
    });
    await expect(
      resumeWorkflowApproval(
        { prisma: raced.prisma as never, jobs: raced.jobs },
        {
          spaceId: "space-1",
          approvalId: "ap-1",
          actorUserId: "member",
          presentedDigest: raced.requestDigest,
          decision: "approve",
          comment: "late",
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.approval.closed" });
    expect(raced.updates).toEqual([]);
    expect(raced.nodeUpdates).toEqual([]);
    expect(raced.events).toEqual([]);
    expect(raced.jobs.enqueueIn).not.toHaveBeenCalled();
  });

  it("approves when the live organization role matches the approver group", async () => {
    const harness = approvalHarness({
      status: "PENDING",
      nodeStatus: "WAITING_APPROVAL",
      executionStatus: "RUNNING",
      member: true,
      approverGroupId: "role-finance",
      assignedRoles: [{ id: "role-finance", organizationId: "org-1" }],
    });
    await resumeWorkflowApproval(
      { prisma: harness.prisma as never, jobs: harness.jobs },
      {
        spaceId: "space-1",
        approvalId: "ap-1",
        actorUserId: "member",
        presentedDigest: harness.requestDigest,
        decision: "approve",
      },
    );
    expect(harness.writes[0]?.where).toEqual(
      expect.objectContaining({
        id: "ap-1",
        spaceId: "space-1",
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      }),
    );
    expect(harness.updates[0]).toEqual(expect.objectContaining({ decisionNote: null }));
    expect(harness.events).toHaveLength(1);
  });

  it("does not decide a revoked approver group or an unknown role id", async () => {
    for (const approverGroupId of ["role-finance", "deleted-role"]) {
      const harness = approvalHarness({
        status: "PENDING",
        nodeStatus: "WAITING_APPROVAL",
        executionStatus: "RUNNING",
        member: true,
        approverGroupId,
        assignedRoles: [],
      });
      await expect(
        resumeWorkflowApproval(
          { prisma: harness.prisma as never, jobs: harness.jobs },
          {
            spaceId: "space-1",
            approvalId: "ap-1",
            actorUserId: "member",
            presentedDigest: harness.requestDigest,
            decision: "approve",
          },
        ),
      ).rejects.toMatchObject({ code: "workflow.approval.forbidden" });
      expect(harness.writes).toEqual([]);
      expect(harness.events).toEqual([]);
      expect(harness.jobs.enqueueIn).not.toHaveBeenCalled();
    }
  });

  it("does not decide an approver group from another organization", async () => {
    const harness = approvalHarness({
      status: "PENDING",
      nodeStatus: "WAITING_APPROVAL",
      executionStatus: "RUNNING",
      member: true,
      approverGroupId: "role-other",
      organizationId: "org-1",
      assignedRoles: [{ id: "role-other", organizationId: "org-2" }],
    });
    await expect(
      resumeWorkflowApproval(
        { prisma: harness.prisma as never, jobs: harness.jobs },
        {
          spaceId: "space-1",
          approvalId: "ap-1",
          actorUserId: "member",
          presentedDigest: harness.requestDigest,
          decision: "reject",
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.approval.forbidden" });
    expect(harness.writes).toEqual([]);
    expect(harness.events).toEqual([]);
  });

  it("rejects a comment that is empty or too long before writing", async () => {
    const harness = approvalHarness({
      status: "PENDING",
      nodeStatus: "WAITING_APPROVAL",
      executionStatus: "RUNNING",
      member: true,
    });
    await expect(
      resumeWorkflowApproval(
        { prisma: harness.prisma as never, jobs: harness.jobs },
        {
          spaceId: "space-1",
          approvalId: "ap-1",
          actorUserId: "member",
          presentedDigest: harness.requestDigest,
          decision: "approve",
          comment: "   ",
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.approval.comment" });
    await expect(
      resumeWorkflowApproval(
        { prisma: harness.prisma as never, jobs: harness.jobs },
        {
          spaceId: "space-1",
          approvalId: "ap-1",
          actorUserId: "member",
          presentedDigest: harness.requestDigest,
          decision: "approve",
          comment: "x".repeat(WORKFLOW_APPROVAL_COMMENT_MAX + 1),
        },
      ),
    ).rejects.toMatchObject({ code: "workflow.approval.comment" });
    expect(harness.writes).toEqual([]);
  });

  it.each([null, "sha256:legacy-node"])(
    "refuses an unbound approval digest %s",
    async (storedDigest) => {
      const member = approvalHarness({
        status: "PENDING",
        storedDigest,
        nodeStatus: "WAITING_APPROVAL",
        executionStatus: "RUNNING",
        member: true,
      });
      await expect(
        resumeWorkflowApproval(
          { prisma: member.prisma as never, jobs: member.jobs },
          {
            spaceId: "space-1",
            approvalId: "ap-1",
            actorUserId: "member",
            presentedDigest: storedDigest ?? member.requestDigest,
            decision: "approve",
          },
        ),
      ).rejects.toMatchObject({ code: "workflow.approval.stale" });
      expect(member.updates).toEqual([]);

      const outsider = approvalHarness({
        status: "PENDING",
        storedDigest,
        nodeStatus: "WAITING_APPROVAL",
        executionStatus: "RUNNING",
        member: false,
      });
      await expect(
        resumeWorkflowApproval(
          { prisma: outsider.prisma as never, jobs: outsider.jobs },
          {
            spaceId: "space-1",
            approvalId: "ap-1",
            actorUserId: "outsider",
            presentedDigest: outsider.requestDigest,
            decision: "approve",
          },
        ),
      ).rejects.toMatchObject({ code: "workflow.approval.forbidden" });
    },
  );
});

function versionPrisma(status: string) {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    workflowVersion: {
      findFirst: vi.fn(async () => ({
        id: "ver-1",
        workflowDefinitionId: "def-1",
        definitionDigest: "sha256:from-version",
        definition,
        status,
      })),
    },
    workflowExecution: {
      create: vi.fn(async () => undefined),
      count: vi.fn(async () => 0),
    },
    workflowNodeExecution: { createMany: vi.fn(async () => ({ count: 2 })) },
    workflowExecutionEvent: { create: vi.fn(async () => undefined) },
  };
  return {
    tx,
    jobs: { enqueueIn: vi.fn(async () => undefined), enqueue: vi.fn(async () => undefined) },
    prisma: {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    },
  };
}

describe("listPendingWorkflowApprovals", () => {
  it("returns the stored risk and reviewer comment without relabeling a legacy level", async () => {
    const rows = [
      {
        id: "ap-1",
        workflowExecutionId: "exec-1",
        summary: "Pay",
        approvalObject: { requestDigest: "sha256:node" },
        riskLevel: "FINANCIAL",
        decisionNote: null,
        workflowExecution: { startedByUserId: "owner" },
      },
      {
        id: "ap-2",
        workflowExecutionId: "exec-2",
        summary: null,
        approvalObject: { requestDigest: "sha256:old" },
        riskLevel: "low",
        decisionNote: "kept",
        workflowExecution: { startedByUserId: "owner" },
      },
    ];
    const listed = await listPendingWorkflowApprovals(
      { workflowApproval: { findMany: async () => rows } } as never,
      "space-1",
      "member",
    );
    expect(listed).toEqual([
      {
        id: "ap-1",
        executionId: "exec-1",
        summary: "Pay",
        requestDigest: "sha256:node",
        riskLevel: "FINANCIAL",
        decisionNote: null,
        startedByUserId: "owner",
      },
      {
        id: "ap-2",
        executionId: "exec-2",
        summary: "",
        requestDigest: "sha256:old",
        riskLevel: "low",
        decisionNote: "kept",
        startedByUserId: "owner",
      },
    ]);
  });

  it("lists an approval whose approver group matches a live role", async () => {
    const listed = await listPendingWorkflowApprovals(
      approvalListDb({
        assignedRoles: [{ id: "role-finance", organizationId: "org-1" }],
        rows: [pendingRow("ap-open", null), pendingRow("ap-match", "role-finance")],
      }) as never,
      "space-1",
      "member",
    );
    expect(listed.map((row) => row.id)).toEqual(["ap-open", "ap-match"]);
  });

  it("hides a revoked approver group and an unknown role id", async () => {
    const listed = await listPendingWorkflowApprovals(
      approvalListDb({
        assignedRoles: [],
        rows: [
          pendingRow("ap-open", null),
          pendingRow("ap-revoked", "role-finance"),
          pendingRow("ap-deleted", "deleted-role"),
        ],
      }) as never,
      "space-1",
      "member",
    );
    expect(listed.map((row) => row.id)).toEqual(["ap-open"]);
  });

  it("hides an approver group from another organization", async () => {
    const listed = await listPendingWorkflowApprovals(
      approvalListDb({
        organizationId: "org-1",
        assignedRoles: [{ id: "role-other", organizationId: "org-2" }],
        rows: [pendingRow("ap-open", null), pendingRow("ap-other", "role-other")],
      }) as never,
      "space-1",
      "member",
    );
    expect(listed.map((row) => row.id)).toEqual(["ap-open"]);
  });
});

describe("workflowApproverGroupIdForSpace", () => {
  it("keeps a same-organization role and drops another organization or a missing role", async () => {
    const db = {
      space: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === "space-1" ? { organizationId: "org-1" } : null,
      },
      authorizationRole: {
        findFirst: async ({ where }: { where: { id: string; organizationId: string } }) => {
          const roles = [
            { id: "role-finance", organizationId: "org-1" },
            { id: "role-other", organizationId: "org-2" },
          ];
          const role = roles.find(
            (candidate) =>
              candidate.id === where.id && candidate.organizationId === where.organizationId,
          );
          return role ? { id: role.id } : null;
        },
      },
    };
    const lookup = db as never;
    expect(
      await workflowApproverGroupIdForSpace(lookup, {
        spaceId: "space-1",
        approverGroupId: "role-finance",
      }),
    ).toBe("role-finance");
    expect(
      await workflowApproverGroupIdForSpace(lookup, {
        spaceId: "space-1",
        approverGroupId: "role-other",
      }),
    ).toBeNull();
    expect(
      await workflowApproverGroupIdForSpace(lookup, {
        spaceId: "space-1",
        approverGroupId: "deleted-role",
      }),
    ).toBeNull();
  });
});

function delayHarness(input: {
  executionStatus?: string;
  nodeStatus: string;
  nextRunAt: Date | null;
  timeoutMs?: number;
  attemptStartedAt?: Date;
  currentOrdinal?: number;
  downstream?: boolean;
}) {
  return scheduleHarness({
    id: "exec-1",
    spaceId: "space-1",
    status: input.executionStatus ?? "RUNNING",
    workflowVersion: {
      id: "ver-1",
      definition: {
        schemaVersion: 1,
        nodes: [
          {
            nodeKey: "wait",
            type: "delay",
            config: {},
            ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
          },
          ...(input.downstream ? [{ nodeKey: "done", type: "end", config: {} }] : []),
        ],
        edges: input.downstream ? [{ source: "wait", target: "done" }] : [],
      },
      definitionDigest: "sha256:from-version",
    },
    nodeExecutions: [
      {
        id: "delay",
        nodeKey: "wait",
        status: input.nodeStatus,
        nextRunAt: input.nextRunAt,
        ...(input.currentOrdinal === undefined ? {} : { currentOrdinal: input.currentOrdinal }),
        ...(input.attemptStartedAt ? { attemptStartedAt: input.attemptStartedAt } : {}),
      },
      ...(input.downstream
        ? [{ id: "done", nodeKey: "done", status: "PENDING", nextRunAt: null }]
        : []),
    ],
    approvals: [],
  });
}

function scheduleHarness(
  execution: {
    id: string;
    spaceId: string;
    status: string;
    workflowVersion: { id: string; definition: unknown; definitionDigest: string };
    nodeExecutions: {
      id: string;
      nodeKey: string;
      status: string;
      nextRunAt: Date | null;
      currentOrdinal?: number | null;
      attemptStartedAt?: Date | null;
    }[];
    approvals: { id: string; status: string; expiresAt: Date | null; nodeExecutionId: string }[];
  },
  options?: { approvalUpdateCount?: number },
) {
  const approvalUpdateCount = options?.approvalUpdateCount ?? 1;
  const updates: { model: string; id: string; data: Record<string, unknown> }[] = [];
  const attemptWrites: { where: Record<string, unknown>; data: Record<string, unknown> }[] = [];
  const approvalWheres: Record<string, unknown>[] = [];
  const events: { eventType?: string }[] = [];
  const tx = {
    $queryRaw: vi.fn(async () => []),
    workflowExecutionEvent: {
      findMany: vi.fn(async () => []),
      aggregate: vi.fn(async () => ({ _max: { seq: 1 } })),
      create: vi.fn(async ({ data }) => {
        events.push(data);
        return data;
      }),
    },
    workflowExecution: {
      findFirst: vi.fn(async () => execution),
      update: vi.fn(async ({ where, data }) => {
        updates.push({ model: "execution", id: where.id_spaceId.id, data });
      }),
    },
    workflowNodeExecution: {
      update: vi.fn(async ({ where, data }) => {
        updates.push({ model: "node", id: where.id_spaceId.id, data });
      }),
    },
    workflowNodeAttempt: {
      findFirst: vi.fn(async ({ where }: { where: { nodeExecutionId: string } }) => {
        const node = execution.nodeExecutions.find((row) => row.id === where.nodeExecutionId);
        if (!node?.attemptStartedAt) return null;
        return { startedAt: node.attemptStartedAt };
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        attemptWrites.push({ where, data });
        return { count: 1 };
      }),
    },
    workflowApproval: {
      updateMany: vi.fn(async ({ where, data }) => {
        approvalWheres.push(where);
        if (approvalUpdateCount > 0) {
          updates.push({ model: "approval", id: where.id, data });
        }
        return { count: approvalUpdateCount };
      }),
    },
  };
  return {
    updates,
    attemptWrites,
    approvalWheres,
    events,
    jobs: { enqueueIn: vi.fn(async () => undefined), enqueue: vi.fn(async () => undefined) },
    prisma: {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    },
  };
}

function pendingRow(id: string, approverGroupId: string | null) {
  return {
    id,
    workflowExecutionId: "exec-1",
    summary: "Pay",
    approverGroupId,
    approvalObject: { requestDigest: "sha256:node" },
    riskLevel: "HIGH_RISK_WRITE",
    decisionNote: null,
    workflowExecution: { startedByUserId: "owner" },
  };
}

function authorizationReads(input: {
  organizationId?: string;
  assignedRoles?: { id: string; organizationId: string }[];
  member?: boolean;
}) {
  const organizationId = input.organizationId ?? "org-1";
  const assignedRoles = input.assignedRoles ?? [];
  const member = input.member !== false;
  return {
    space: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === "space-1" ? { organizationId } : null,
    },
    member: {
      findUnique: async ({
        where,
      }: {
        where: { organizationId_userId: { organizationId: string; userId: string } };
      }) => {
        const key = where.organizationId_userId;
        if (!member || key.organizationId !== organizationId || key.userId !== "member") {
          return null;
        }
        return { id: "member-row", role: "member" };
      },
    },
    spaceMember: {
      findUnique: vi.fn(
        async (args?: { where?: { spaceId_userId?: { spaceId: string; userId: string } } }) => {
          if (!member) return null;
          const key = args?.where?.spaceId_userId;
          if (key && (key.spaceId !== "space-1" || key.userId !== "member")) return null;
          return { userId: "member", id: "sm-1", role: "member", organizationId };
        },
      ),
    },
    authorizationRole: {
      findUnique: async () => null,
      findMany: async ({
        where,
      }: {
        where: {
          organizationId?: string;
          kind?: string;
          members?: { some?: { memberId?: string } };
        };
      }) =>
        assignedRoles
          .filter(
            (role) =>
              where.organizationId === undefined || role.organizationId === where.organizationId,
          )
          .filter(() => where.kind === undefined || where.kind === "custom")
          .filter(() => {
            const memberId = where.members?.some?.memberId;
            return memberId === undefined || memberId === "member-row";
          })
          .map((role) => ({
            id: role.id,
            organizationId: role.organizationId,
            permissions: [],
          })),
    },
    authorizationMemberDepartment: { findMany: async () => [] },
    authorizationPolicyState: { findUnique: async () => ({ version: 1 }) },
  };
}

function approvalListDb(input: {
  rows: ReturnType<typeof pendingRow>[];
  organizationId?: string;
  assignedRoles?: { id: string; organizationId: string }[];
}) {
  return {
    workflowApproval: { findMany: async () => input.rows },
    ...authorizationReads(input),
  };
}

function approvalHarness(input: {
  status: string;
  storedDigest?: string | null;
  nodeStatus: string;
  executionStatus: string;
  member: boolean;
  riskLevel?: string;
  writeCount?: number;
  approverGroupId?: string | null;
  organizationId?: string;
  assignedRoles?: { id: string; organizationId: string }[];
}) {
  const updates: Record<string, unknown>[] = [];
  const writes: { where: Record<string, unknown>; data: Record<string, unknown> }[] = [];
  const nodeUpdates: Record<string, unknown>[] = [];
  const events: { eventType?: string; actorUserId?: string; payload?: Record<string, unknown> }[] =
    [];
  let maxSeq = 2;
  const approval = {
    id: "ap-1",
    riskLevel: input.riskLevel ?? "HIGH_RISK_WRITE",
    approverGroupId: input.approverGroupId ?? null,
  };
  const workflowExecution = {
    id: "exec-1",
    status: input.executionStatus,
    startedByUserId: "owner",
    input: null,
    workflowVersion: { definitionDigest: "sha256:from-version" },
  };
  const nodeExecution = {
    id: "node-1",
    nodeKey: "gate",
    status: input.nodeStatus,
    nextRunAt: null,
    currentOrdinal: 1,
    input: null,
  };
  const requestDigest = workflowApprovalRequestDigest(approval, workflowExecution, nodeExecution);
  const storedDigest = input.storedDigest === undefined ? requestDigest : input.storedDigest;
  const tx = {
    workflowApproval: {
      findFirst: vi.fn(async () => ({
        ...approval,
        status: input.status,
        approvalObject: storedDigest === null ? null : { requestDigest: storedDigest },
        workflowExecutionId: workflowExecution.id,
        workflowExecution,
        nodeExecution,
      })),
      updateMany: vi.fn(async ({ where, data }) => {
        writes.push({ where, data });
        if ((input.writeCount ?? 1) === 0) return { count: 0 };
        updates.push(data);
        return { count: 1 };
      }),
    },
    ...authorizationReads({
      member: input.member,
      organizationId: input.organizationId,
      assignedRoles: input.assignedRoles,
    }),
    workflowNodeExecution: {
      update: vi.fn(async ({ data }) => {
        nodeUpdates.push(data);
      }),
    },
    workflowNodeAttempt: { updateMany: vi.fn(async () => ({ count: 1 })) },
    workflowExecutionEvent: {
      aggregate: vi.fn(async () => ({ _max: { seq: maxSeq } })),
      create: vi.fn(async ({ data }) => {
        events.push(data);
        maxSeq = data.seq;
        return data;
      }),
    },
  };
  return {
    updates,
    writes,
    nodeUpdates,
    requestDigest,
    events,
    jobs: { enqueueIn: vi.fn(async () => undefined) },
    prisma: {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    },
  };
}

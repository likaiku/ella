import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { drainUnscopedDatabaseAccess, runAsTenant } from "../database/row-security.js";

// Needs DATABASE_URL (runtime login) and DATABASE_MIGRATION_URL (owner), the way
// `pnpm test:integration` provides them after `pnpm db:migrate`, with VERIFY_DATABASE set.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

const suffix = `${process.pid}-${Date.now()}`;
const orgId = `wf-org-${suffix}`;
const A = {
  userId: `wf-user-a-${suffix}`,
  spaceId: `wf-space-a-${suffix}`,
  defId: `wf-def-a-${suffix}`,
  versionId: `wf-version-a-${suffix}`,
  executionId: `wf-exec-a-${suffix}`,
  nodeExecId: `wf-node-a-${suffix}`,
  attemptId: `wf-attempt-a1-${suffix}`,
  approvalId: `wf-approval-a-${suffix}`,
  eventId: `wf-event-a-${suffix}`,
};
const B = { userId: `wf-user-b-${suffix}`, spaceId: `wf-space-b-${suffix}` };

describePostgres("workflow schema invariants (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createDb>;
  let db: PrismaClient;

  beforeAll(async () => {
    owner = createDb(migrationUrl!);
    app = createDb(runtimeUrl!, { poolMax: 4 });
    db = app.prisma;
    const o = owner.prisma;
    await o.organization.create({
      data: { id: orgId, name: "WF", slug: orgId, createdAt: new Date() },
    });
    for (const u of [A, B]) {
      await o.user.create({
        data: { id: u.userId, name: u.userId, email: `${u.userId}@ella.test`, emailVerified: true },
      });
      await o.space.create({ data: { id: u.spaceId, organizationId: orgId, name: u.spaceId } });
    }
    // Seed A's full workflow graph as the system/owner (bypasses RLS).
    await o.workflowDefinition.create({
      data: {
        id: A.defId,
        spaceId: A.spaceId,
        userId: A.userId,
        name: "A flow",
        draftDefinition: { schemaVersion: 1, nodes: [], edges: [] },
        draftDigest: "d-a",
        status: "ACTIVE",
      },
    });
    await o.workflowVersion.create({
      data: {
        id: A.versionId,
        spaceId: A.spaceId,
        workflowDefinitionId: A.defId,
        versionNumber: 1,
        schemaVersion: 1,
        definition: { schemaVersion: 1, nodes: [], edges: [] },
        definitionDigest: "sha256:abc",
        status: "PUBLISHED",
        createdByUserId: A.userId,
      },
    });
    await o.workflowExecution.create({
      data: {
        id: A.executionId,
        spaceId: A.spaceId,
        workflowDefinitionId: A.defId,
        workflowVersionId: A.versionId,
        status: "RUNNING",
        startedByUserId: A.userId,
      },
    });
    await o.workflowNodeExecution.create({
      data: {
        id: A.nodeExecId,
        spaceId: A.spaceId,
        workflowExecutionId: A.executionId,
        nodeKey: "start",
        nodeType: "agent",
        status: "RUNNING",
      },
    });
    await o.workflowNodeAttempt.create({
      data: {
        id: A.attemptId,
        spaceId: A.spaceId,
        nodeExecutionId: A.nodeExecId,
        ordinal: 1,
        status: "SUCCEEDED",
        startedAt: new Date(),
      },
    });
    await o.workflowApproval.create({
      data: {
        id: A.approvalId,
        spaceId: A.spaceId,
        workflowExecutionId: A.executionId,
        nodeExecutionId: A.nodeExecId,
        riskLevel: "low",
        status: "PENDING",
        summary: "ok",
      },
    });
    await o.workflowExecutionEvent.create({
      data: {
        id: A.eventId,
        spaceId: A.spaceId,
        workflowExecutionId: A.executionId,
        seq: 1,
        eventType: "started",
      },
    });
    drainUnscopedDatabaseAccess();
  });

  afterAll(async () => {
    if (!owner) return;
    const o = owner.prisma;
    await o.workflowExecutionEvent.deleteMany({ where: { id: A.eventId } });
    await o.workflowApproval.deleteMany({ where: { id: A.approvalId } });
    await o.workflowNodeAttempt.deleteMany({ where: { id: { startsWith: "wf-attempt" } } });
    await o.workflowNodeExecution.deleteMany({ where: { id: A.nodeExecId } });
    await o.workflowExecution.deleteMany({ where: { id: A.executionId } });
    await o.workflowVersion.deleteMany({ where: { id: A.versionId } });
    await o.workflowDefinition.deleteMany({ where: { id: A.defId } });
    await o.organization.deleteMany({ where: { id: orgId } });
    drainUnscopedDatabaseAccess();
    for (const handle of [owner, app]) {
      await handle.prisma.$disconnect();
      await handle.pool.end();
    }
  });

  it("keeps tenant B from reading or writing tenant A's workflow rows", async () => {
    expect(
      await runAsTenant({ spaceId: A.spaceId, userId: A.userId }, () =>
        db.workflowDefinition.count(),
      ),
    ).toBe(1);
    expect(
      await runAsTenant({ spaceId: A.spaceId, userId: A.userId }, () => db.workflowVersion.count()),
    ).toBe(1);
    // Tenant B cannot see A's rows on any workflow table.
    expect(
      await runAsTenant({ spaceId: B.spaceId, userId: B.userId }, () =>
        db.workflowDefinition.count(),
      ),
    ).toBe(0);
    expect(
      await runAsTenant({ spaceId: B.spaceId, userId: B.userId }, () =>
        db.workflowExecution.count(),
      ),
    ).toBe(0);
    expect(
      await runAsTenant({ spaceId: B.spaceId, userId: B.userId }, () =>
        db.workflowExecutionEvent.count(),
      ),
    ).toBe(0);
    // B cannot update A's row: RLS hides it, so Prisma reports "not found".
    await expect(
      runAsTenant({ spaceId: B.spaceId, userId: B.userId }, () =>
        db.workflowDefinition.update({ where: { id: A.defId }, data: { name: "hacked" } }),
      ),
    ).rejects.toThrow(/not found/i);
    const after = await owner.prisma.workflowDefinition.findUnique({ where: { id: A.defId } });
    expect(after?.name).toBe("A flow");
  });

  it("rejects a child row forging a parent from another Space via the composite FK", async () => {
    // B is allowed by RLS to insert into workflow_executions (its own spaceId),
    // but the composite (spaceId, workflowDefinitionId) FK must reject a parent
    // that lives in A's Space.
    await expect(
      runAsTenant({ spaceId: B.spaceId, userId: B.userId }, () =>
        db.workflowExecution.create({
          data: {
            id: `wf-forge-${suffix}`,
            spaceId: B.spaceId,
            workflowDefinitionId: A.defId,
            workflowVersionId: A.versionId,
            status: "PENDING",
            startedByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toThrow(/foreign key/i);
  });

  it("freezes workflow version columns while allowing the controlled status field", async () => {
    // Even the owner/superuser cannot mutate an immutable version column.
    await expect(
      owner.prisma.workflowVersion.update({
        where: { id: A.versionId },
        data: { definitionDigest: "tampered" },
      }),
    ).rejects.toThrow(/immutable|cannot be modified/i);
    // The controlled status transition is allowed by the immutability trigger.
    await owner.prisma.workflowVersion.update({
      where: { id: A.versionId },
      data: { status: "ARCHIVED" },
    });
    const v = await owner.prisma.workflowVersion.findUnique({ where: { id: A.versionId } });
    expect(v?.status).toBe("ARCHIVED");
    expect(v?.definitionDigest).toBe("sha256:abc");
  });

  it("allows a decision on a pending approval and prevents rewriting it", async () => {
    const where = { id: A.approvalId };
    await owner.prisma.workflowApproval.update({
      where,
      data: {
        status: "APPROVED",
        decidedAt: new Date(),
        decidedByUserId: B.userId,
        decisionNote: "Reviewed",
      },
    });
    await expect(
      owner.prisma.workflowApproval.update({ where, data: { decisionNote: "Changed" } }),
    ).rejects.toThrow("Workflow approval decision is immutable");
    await expect(
      owner.prisma.workflowApproval.update({ where, data: { status: "PENDING" } }),
    ).rejects.toThrow("Workflow approval decision is immutable");
  });

  it("enforces a unique (nodeExecutionId, ordinal) key for node attempts", async () => {
    await expect(
      owner.prisma.workflowNodeAttempt.create({
        data: {
          id: `wf-attempt-dup-${suffix}`,
          spaceId: A.spaceId,
          nodeExecutionId: A.nodeExecId,
          ordinal: 1,
          status: "RUNNING",
          startedAt: new Date(),
        },
      }),
    ).rejects.toThrow(/unique|duplicate/i);
    // A different ordinal for the same node is allowed.
    await owner.prisma.workflowNodeAttempt.create({
      data: {
        id: `wf-attempt-a2-${suffix}`,
        spaceId: A.spaceId,
        nodeExecutionId: A.nodeExecId,
        ordinal: 2,
        status: "RUNNING",
        startedAt: new Date(),
      },
    });
  });
});

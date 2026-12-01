import { randomUUID } from "node:crypto";
import type { RunToolPolicySnapshot, ToolApprovalRequestBinding } from "@ella/adapter-kit";
import { APPROVAL_EXECUTION_TTL_MS } from "@ella/core";
import { approvalRequestHash } from "@ella/core/node/approval-effect-key";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  freezeRunToolPolicy,
  provisionMessagingIdentity,
  RunHistoryWriteError,
  readRunToolPolicy,
  resolveRunToolPolicy,
  runAsSystem,
  runAsTenant,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withRunLease } from "../runs/assembly/run-messages.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { claimEffect } from "../runs/lifecycle/run-effects.js";
import { claimApprovedEffect, validateApprovedEffectBinding } from "./approval-effect.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("run tool policy and approval claims (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: (() => Promise<void>) | undefined;
  let userId: string;
  let spaceId: string;
  let botId: string;
  let threadId: string;
  const address = `tool-policy-${randomUUID()}@ella.test`;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      try {
        await db.prisma.$disconnect();
      } finally {
        await db.pool.end();
      }
    };
    const provisioned = await runAsSystem("tool policy fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "email", address }),
    );
    ({ spaceId, botId, threadId } = provisioned);
    userId = provisioned.userId!;
  });

  afterAll(async () => {
    try {
      if (userId) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await close?.();
    }
  });

  async function createRun(leaseOwner = "worker-1", leaseFence = 1) {
    const task = await system.task.create({
      data: { spaceId, userId, botId, threadId, prompt: "policy fixture", status: "running" },
    });
    return system.run.create({
      data: {
        spaceId,
        userId,
        botId,
        threadId,
        taskId: task.id,
        status: "running",
        trigger: "user_message",
        leaseOwner,
        leaseFence,
      },
    });
  }

  function snapshot(
    run: { id: string; botId: string },
    rules: RunToolPolicySnapshot["rules"] = [],
    capturedAt = "2026-11-28T00:00:00.000Z",
  ): RunToolPolicySnapshot {
    return {
      policyVersion: 1,
      actorUserId: userId,
      botId: run.botId,
      approvalMode: "auto",
      rules,
      capturedAt,
    };
  }

  function binding(run: { id: string; botId: string }): ToolApprovalRequestBinding {
    const request = { body: run.id };
    const identity = {
      actorUserId: userId,
      botId: run.botId,
      toolName: "destination.write",
      manifestVersion: 1,
      manifestDigest: "a".repeat(64),
      requestedToolName: "destination_execute_tool",
      requestedManifestVersion: 1,
      destination: "external_service/example",
    };
    return {
      ...identity,
      requestHash: approvalRequestHash({ ...identity, runId: run.id, request }),
    };
  }

  async function approvedEffect(
    run: { id: string },
    expected: ToolApprovalRequestBinding,
    overrides: {
      request?: unknown;
      approvedByUserId?: string | null;
      approvedAt?: Date | null;
      expiresAt?: Date | null;
    } = {},
  ) {
    const approvedAt = overrides.approvedAt === undefined ? new Date() : overrides.approvedAt;
    const expiresAt =
      overrides.expiresAt === undefined
        ? new Date(approvedAt!.getTime() + APPROVAL_EXECUTION_TTL_MS)
        : overrides.expiresAt;
    return system.externalEffect.create({
      data: {
        spaceId,
        runId: run.id,
        kind: expected.toolName,
        idempotencyKey: randomUUID(),
        status: "approved",
        request: overrides.request ?? { body: run.id },
        approvalBotId: expected.botId,
        approvalToolName: expected.toolName,
        approvalManifestVersion: expected.manifestVersion,
        approvalManifestDigest: expected.manifestDigest,
        approvalRequestedToolName: expected.requestedToolName,
        approvalRequestedManifestVersion: expected.requestedManifestVersion,
        approvalRequestHash: expected.requestHash,
        approvalDestination: expected.destination,
        approvedByUserId:
          overrides.approvedByUserId === undefined ? userId : overrides.approvedByUserId,
        approvedAt,
        expiresAt,
      },
    });
  }

  it("freezes exactly one policy snapshot when workers race under the same lease", async () => {
    const run = await createRun();
    const first = snapshot(run, [
      {
        id: "rule-1",
        effect: "always_allow",
        matchKind: "tool",
        matchValue: "destination.write",
        createdAt: "2026-11-28T00:00:00.000Z",
      },
    ]);
    const second = { ...snapshot(run), approvalMode: "ask" as const };

    const frozen = await Promise.all([
      runAsTenant({ spaceId, userId }, () =>
        freezeRunToolPolicy(
          prisma,
          { ...run, runId: run.id, userId, spaceId },
          "worker-1",
          1,
          first,
        ),
      ),
      runAsTenant({ spaceId, userId }, () =>
        freezeRunToolPolicy(
          prisma,
          { ...run, runId: run.id, userId, spaceId },
          "worker-1",
          1,
          second,
        ),
      ),
    ]);
    const stored = await system.run.findUniqueOrThrow({
      where: { id: run.id },
      select: { policySnapshot: true },
    });

    expect(frozen[0]).toEqual(frozen[1]);
    expect([first, second]).toContainEqual(frozen[0]);
    expect(stored.policySnapshot).toEqual(frozen[0]);
  });

  it("refuses a stale lease and keeps later settings changes out of the frozen policy", async () => {
    const run = await createRun("worker-2", 2);
    const scope = { ...run, runId: run.id, userId, spaceId };
    await expect(
      runAsTenant({ spaceId, userId }, () =>
        freezeRunToolPolicy(prisma, scope, "worker-1", 1, snapshot(run)),
      ),
    ).rejects.toThrow("could not be frozen under its lease");
    expect(
      (await system.run.findUniqueOrThrow({ where: { id: run.id } })).policySnapshot,
    ).toBeNull();

    const before = await runAsTenant({ spaceId, userId }, () =>
      resolveRunToolPolicy(prisma, { spaceId, userId }, botId),
    );
    const frozen = await runAsTenant({ spaceId, userId }, () =>
      freezeRunToolPolicy(prisma, scope, "worker-2", 2, before),
    );
    await system.userActionApprovalRule.create({
      data: {
        userId,
        effect: "deny",
        matchKind: "tool",
        matchValue: "destination.write",
      },
    });
    const after = await runAsTenant({ spaceId, userId }, () =>
      resolveRunToolPolicy(prisma, { spaceId, userId }, botId),
    );

    expect(after.rules).toHaveLength(frozen.rules.length + 1);
    expect(
      readRunToolPolicy(frozen, { table: "runs", column: "policySnapshot", id: run.id }),
    ).toEqual(before);
  });

  it("claims an approved effect exactly once under concurrency", async () => {
    const run = await createRun();
    const expected = binding(run);
    const effect = await approvedEffect(run, expected);

    const claims = await Promise.all(
      Array.from({ length: 12 }, () =>
        runAsSystem("concurrent approval claim", () =>
          claimApprovedEffect(system, effect.id, expected),
        ),
      ),
    );

    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(
      (await system.externalEffect.findUniqueOrThrow({ where: { id: effect.id } })).status,
    ).toBe("executing");
  });

  it.each([
    ["bot", { botId: "foreign-bot" }],
    ["resolved tool", { toolName: "other.write" }],
    ["resolved version", { manifestVersion: 2 }],
    ["requested tool", { requestedToolName: "other_execute_tool" }],
    ["requested version", { requestedManifestVersion: 2 }],
    ["destination", { destination: "external_service/other" }],
    ["request hash", { requestHash: "0".repeat(64) }],
  ] as const)("refuses a changed approval %s", async (_label, change) => {
    const run = await createRun();
    const expected = binding(run);
    const effect = await approvedEffect(run, expected);

    await expect(
      runAsSystem("approval binding verification", () =>
        claimApprovedEffect(system, effect.id, { ...expected, ...change }),
      ),
    ).resolves.toBe(false);
    expect(
      (await system.externalEffect.findUniqueOrThrow({ where: { id: effect.id } })).status,
    ).toBe("approved");
  });

  it("refuses tampered stored requests, expired approvals, and missing approver metadata", async () => {
    const run = await createRun();
    const expected = binding(run);
    const tampered = await approvedEffect(run, expected, { request: { body: "tampered" } });
    const expired = await approvedEffect(run, expected, { expiresAt: new Date(Date.now() - 1) });
    const missingApprover = await approvedEffect(run, expected, { approvedByUserId: null });

    for (const [effect, invalid] of [
      [tampered, "binding_mismatch"],
      [expired, "expired"],
      [missingApprover, "missing_binding"],
    ] as const) {
      const stored = await system.externalEffect.findUniqueOrThrow({ where: { id: effect.id } });
      expect(validateApprovedEffectBinding(stored, expected)).toBe(invalid);
      expect(stored.status).toBe("approved");
    }
  });

  it("fences approved claims through the run lease", async () => {
    const run = await createRun();
    const expected = binding(run);
    const effect = await approvedEffect(run, expected);
    const deps = {
      prisma,
      events: createThreadEvents(prisma),
    } as unknown as ExecutorDeps;

    await expect(
      runAsSystem("stale approval claim", () =>
        claimEffect(
          withRunLease(deps, run.id, { owner: "worker-0", fence: 0 }),
          run.id,
          effect.id,
          "approved",
          expected,
        ),
      ),
    ).rejects.toBeInstanceOf(RunHistoryWriteError);
    expect(
      (await system.externalEffect.findUniqueOrThrow({ where: { id: effect.id } })).status,
    ).toBe("approved");

    await expect(
      runAsSystem("current approval claim", () =>
        claimEffect(
          withRunLease(deps, run.id, { owner: "worker-1", fence: 1 }),
          run.id,
          effect.id,
          "approved",
          expected,
        ),
      ),
    ).resolves.toBe(true);
    expect(
      (await system.externalEffect.findUniqueOrThrow({ where: { id: effect.id } })).status,
    ).toBe("executing");
  });
});

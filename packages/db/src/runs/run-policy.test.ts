import type { RunToolPolicySnapshot } from "@ella/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import {
  freezeRunToolPolicy,
  RunToolPolicyError,
  readRunToolPolicy,
  resolveRunToolPolicy,
} from "./run-policy.js";

const scope = { userId: "user-1", spaceId: "space-1" };

describe("Run tool policy snapshots", () => {
  it("captures the effective rules and approval mode", async () => {
    const rules = [
      {
        id: "rule-1",
        effect: "deny",
        matchKind: "tool",
        matchValue: "shell",
        createdAt: new Date("2026-11-28T00:00:00Z"),
      },
    ];
    const tx = {
      $queryRaw: vi.fn(async () => [{ locked: 1 }]),
      spaceSettingOverride: { findUnique: vi.fn(async () => null) },
      userActionApprovalRule: { findMany: vi.fn(async () => rules) },
      userActionAutoReviewPreference: {
        findUnique: vi.fn(async () => ({ enabled: true, skipApprovals: false })),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    } as unknown as PrismaClient;
    await expect(resolveRunToolPolicy(prisma, scope, "bot-1")).resolves.toEqual({
      policyVersion: 1,
      actorUserId: "user-1",
      botId: "bot-1",
      approvalMode: "auto",
      rules: [
        {
          id: "rule-1",
          effect: "deny",
          matchKind: "tool",
          matchValue: "shell",
          createdAt: "2026-11-28T00:00:00.000Z",
        },
      ],
      capturedAt: expect.any(String),
    });
  });

  it("reads rules and mode from one locked settings scope", async () => {
    const tx = {
      $queryRaw: vi.fn(async () => [{ locked: 1 }]),
      spaceSettingOverride: {
        findUnique: vi.fn(async () => ({ setting: "confirmations" })),
      },
      actionApprovalRule: { findMany: vi.fn(async () => []) },
      actionAutoReviewPreference: {
        findUnique: vi.fn(async () => ({ enabled: false, skipApprovals: false })),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
      userActionApprovalRule: { findMany: vi.fn() },
      userActionAutoReviewPreference: { findUnique: vi.fn() },
    } as unknown as PrismaClient;

    await expect(resolveRunToolPolicy(prisma, scope, "bot-1")).resolves.toMatchObject({
      approvalMode: "ask",
      rules: [],
    });
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.spaceSettingOverride.findUnique).toHaveBeenCalledOnce();
    expect(tx.actionApprovalRule.findMany).toHaveBeenCalledOnce();
    expect(tx.actionAutoReviewPreference.findUnique).toHaveBeenCalledOnce();
    expect(prisma.userActionApprovalRule.findMany).not.toHaveBeenCalled();
    expect(prisma.userActionAutoReviewPreference.findUnique).not.toHaveBeenCalled();
  });

  it("freezes once under the current Run lease and never rewrites an existing snapshot", async () => {
    const snapshot = {
      policyVersion: 1 as const,
      actorUserId: "user-1",
      botId: "bot-1",
      approvalMode: "ask" as const,
      rules: [],
      capturedAt: "2026-11-28T00:00:00.000Z",
    };
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const findUnique = vi.fn(async () => ({ policySnapshot: snapshot }));
    const prisma = { run: { updateMany, findUnique } } as unknown as PrismaClient;
    await expect(
      freezeRunToolPolicy(
        prisma,
        { ...scope, runId: "run-1", botId: "bot-1" },
        "worker-1",
        3,
        snapshot,
      ),
    ).resolves.toEqual(snapshot);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: "run-1",
        userId: "user-1",
        botId: "bot-1",
        status: "running",
        leaseOwner: "worker-1",
        leaseFence: 3,
        policySnapshot: { equals: Prisma.DbNull },
      },
      data: { policySnapshot: snapshot },
    });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects malformed or foreign snapshots instead of widening authority", () => {
    expect(() =>
      readRunToolPolicy(
        { policyVersion: 99 },
        { table: "runs", column: "policySnapshot", id: "run-1" },
      ),
    ).toThrow(RunToolPolicyError);
    expect(() =>
      readRunToolPolicy(
        {
          policyVersion: 1,
          actorUserId: "another-user",
          botId: "bot-1",
          approvalMode: "never",
          rules: [],
          capturedAt: "2026-11-28T00:00:00.000Z",
        } satisfies RunToolPolicySnapshot,
        { table: "runs", column: "policySnapshot", id: "run-1" },
        scope,
        "bot-1",
      ),
    ).toThrow(/does not belong/);
  });
});

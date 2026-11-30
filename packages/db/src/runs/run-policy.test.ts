import type { RunToolPolicySnapshot } from "@ella/adapter-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { appliedModelRole } from "../models/model-roles.js";
import {
  createDelegatedRunToolPolicySnapshot,
  createDelegatedRunToolPolicySnapshotInTransaction,
  freezeRunToolPolicy,
  RunToolPolicyError,
  readRunToolPolicy,
  resolveRunToolPolicy,
} from "./run-policy.js";

const scope = { userId: "user-1", spaceId: "space-1" };

vi.mock("../models/model-roles.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../models/model-roles.js")>()),
  appliedModelRole: vi.fn(),
}));

describe("Run tool policy snapshots", () => {
  beforeEach(() => vi.mocked(appliedModelRole).mockReset());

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

  it("captures the effective reviewer and its fallback in the same locked scope", async () => {
    vi.mocked(appliedModelRole).mockResolvedValueOnce({
      primary: { provider: "member-provider", modelId: "reviewer", credentialId: "connection" },
      backups: [{ provider: "backup-provider", modelId: "backup" }],
    });
    const tx = {
      $queryRaw: vi.fn(async () => [{ locked: 1 }]),
      spaceSettingOverride: { findUnique: vi.fn(async () => null) },
      userActionApprovalRule: { findMany: vi.fn(async () => []) },
      userActionAutoReviewPreference: {
        findUnique: vi.fn(async () => ({ enabled: true, skipApprovals: false })),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    } as unknown as PrismaClient;
    const includedApprovalChecker = {
      provider: "included-provider",
      model: "included",
      included: true as const,
    };
    await expect(
      resolveRunToolPolicy(prisma, scope, "bot-1", new Date("2026-11-28T00:00:00Z"), {
        deployment: {
          primary: { provider: "deployment-provider", modelId: "default" },
          backups: [],
        },
        includedApprovalChecker,
      }),
    ).resolves.toMatchObject({
      approvalModel: {
        primary: { provider: "member-provider", modelId: "reviewer", credentialId: "connection" },
        backups: [{ provider: "backup-provider", modelId: "backup" }],
        primarySource: "member",
      },
      includedApprovalChecker,
    });
    expect(appliedModelRole).toHaveBeenCalledWith(tx, scope, "approval");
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

  it("inherits the parent's approval ceiling for the child bot", async () => {
    const parent: RunToolPolicySnapshot = {
      policyVersion: 1,
      actorUserId: "user-1",
      botId: "parent-bot",
      approvalMode: "ask",
      rules: [
        {
          id: "rule-1",
          effect: "deny",
          matchKind: "tool",
          matchValue: "shell",
          createdAt: "2026-11-28T00:00:00.000Z",
        },
      ],
      capturedAt: "2026-11-28T00:00:00.000Z",
    };
    const findFirst = vi.fn(async () => ({ policySnapshot: parent }));
    const prisma = { run: { findFirst } } as unknown as PrismaClient;
    await expect(
      createDelegatedRunToolPolicySnapshot(prisma, {
        parentRunId: "parent-run",
        parentBotId: "parent-bot",
        childBotId: "child-bot",
        userId: "user-1",
        spaceId: "space-1",
      }),
    ).resolves.toEqual({ ...parent, botId: "child-bot", capturedAt: expect.any(String) });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: "parent-run",
        userId: "user-1",
        spaceId: "space-1",
        botId: "parent-bot",
      },
      select: { policySnapshot: true },
    });
  });

  it.each([null, { policyVersion: 99 }])(
    "refuses to inherit an unverifiable parent approval snapshot %j",
    async (policySnapshot) => {
      const prisma = {
        run: { findFirst: vi.fn(async () => ({ policySnapshot })) },
      } as unknown as PrismaClient;
      await expect(
        createDelegatedRunToolPolicySnapshot(prisma, {
          parentRunId: "parent-run",
          parentBotId: "parent-bot",
          childBotId: "child-bot",
          userId: "user-1",
          spaceId: "space-1",
        }),
      ).rejects.toThrow(RunToolPolicyError);
    },
  );

  it("inherits approval policy inside the creation transaction", async () => {
    const parent: RunToolPolicySnapshot = {
      policyVersion: 1,
      actorUserId: "user-1",
      botId: "parent-bot",
      approvalMode: "auto",
      rules: [],
      capturedAt: "2026-11-28T00:00:00.000Z",
    };
    const tx = {
      $queryRaw: vi.fn(async () => [{ setting: "system" }]),
      run: { findFirst: vi.fn(async () => ({ policySnapshot: parent })) },
    };
    await expect(
      createDelegatedRunToolPolicySnapshotInTransaction(tx as never, {
        parentRunId: "parent-run",
        parentBotId: "parent-bot",
        childBotId: "child-bot",
        userId: "user-1",
        spaceId: "space-1",
      }),
    ).resolves.toMatchObject({ botId: "child-bot", approvalMode: "auto", rules: [] });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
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

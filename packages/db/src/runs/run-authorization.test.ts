import type { AuthorizationSubject, RunAuthorizationSnapshot } from "@ella/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import {
  authorizeApprovalDecision,
  createDelegatedRunAuthorizationSnapshot,
  createDelegatedRunAuthorizationSnapshotInTransaction,
  createRunAuthorizationSnapshot,
  freezeRunAuthorization,
  RunAuthorizationError,
  readRunAuthorizationSnapshot,
  resolveRunAuthorizationForAttempt,
} from "./run-authorization.js";

vi.mock("../authorization/context.js", () => ({ resolveAuthorizationContext: vi.fn() }));

const subject: AuthorizationSubject = {
  userId: "user-1",
  organizationId: "org-1",
  spaceId: "space-1",
  organizationRole: "member",
  spaceRole: "member",
  roleIds: ["system:org-1:member"],
  departmentIds: ["department-1"],
  permissions: [
    { key: "tool:use", scope: "space" },
    { key: "tool:execute", scope: "space" },
  ],
  policyVersion: 7,
};
const scope = { ...subject, runId: "run-1", botId: "bot-1" };

function snapshot(): RunAuthorizationSnapshot {
  return createRunAuthorizationSnapshot(subject, "bot-1", new Date("2026-11-28T00:00:00Z"));
}

describe("Run authorization snapshots", () => {
  it("captures the subject as the run's fixed authorization ceiling", () => {
    expect(snapshot()).toEqual({
      version: 2,
      organizationId: "org-1",
      spaceId: "space-1",
      actorUserId: "user-1",
      botId: "bot-1",
      roleIds: subject.roleIds,
      departmentIds: subject.departmentIds,
      effectivePermissions: subject.permissions,
      policyVersion: 7,
      capturedAt: "2026-11-28T00:00:00.000Z",
    });
  });

  it("freezes once under the current run lease", async () => {
    const frozen = snapshot();
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = { run: { updateMany } } as unknown as PrismaClient;
    await expect(freezeRunAuthorization(prisma, scope, "worker-1", 3, frozen)).resolves.toEqual(
      frozen,
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: "run-1",
        userId: "user-1",
        space: { organizationId: "org-1" },
        spaceId: "space-1",
        botId: "bot-1",
        status: "running",
        leaseOwner: "worker-1",
        leaseFence: 3,
        authorizationSnapshot: { equals: Prisma.DbNull },
      },
      data: { authorizationSnapshot: frozen },
    });
  });

  it("returns the winning snapshot when another attempt already froze one", async () => {
    const frozen = snapshot();
    const prisma = {
      run: {
        updateMany: vi.fn(async () => ({ count: 0 })),
        findUnique: vi.fn(async () => ({ authorizationSnapshot: frozen })),
      },
    } as unknown as PrismaClient;
    await expect(freezeRunAuthorization(prisma, scope, "worker-1", 3, frozen)).resolves.toEqual(
      frozen,
    );
  });

  it("rejects malformed or foreign snapshots instead of widening authority", () => {
    expect(() =>
      readRunAuthorizationSnapshot(
        { version: 1 },
        { table: "runs", column: "authorizationSnapshot", id: "run-1" },
      ),
    ).toThrow(RunAuthorizationError);
    for (const foreign of [
      { ...snapshot(), actorUserId: "another-user" },
      { ...snapshot(), organizationId: "another-org" },
      { ...snapshot(), spaceId: "another-space" },
      { ...snapshot(), botId: "another-bot" },
    ]) {
      expect(() =>
        readRunAuthorizationSnapshot(
          foreign,
          { table: "runs", column: "authorizationSnapshot", id: "run-1" },
          scope,
        ),
      ).toThrow(/does not belong/);
    }
  });

  it("keeps an existing run ceiling without re-resolving current permissions", async () => {
    const frozen = snapshot();
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        { ...scope, authorizationSnapshot: frozen },
        "worker-1",
        3,
      ),
    ).resolves.toEqual(frozen);
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("resolves live membership once and freezes it under the attempt lease", async () => {
    const frozen = snapshot();
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce(subject);
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { updateMany },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        { ...scope, authorizationSnapshot: null },
        "worker-1",
        3,
      ),
    ).resolves.toEqual({ ...frozen, capturedAt: expect.any(String) });
    expect(resolveAuthorizationContext).toHaveBeenCalledWith(prisma, {
      userId: "user-1",
      workspaceId: "space-1",
      organizationId: "org-1",
    });
    expect(updateMany).toHaveBeenCalledOnce();
  });

  it("fails closed when the actor no longer belongs to the workspace", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce(null);
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { updateMany: vi.fn() },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        { ...scope, authorizationSnapshot: null },
        "worker-1",
        3,
      ),
    ).rejects.toThrow(RunAuthorizationError);
    expect(prisma.run.updateMany).not.toHaveBeenCalled();
  });

  it("verifies a stored child snapshot against its declared parent run", async () => {
    const child = {
      ...snapshot(),
      botId: "bot-2",
      delegatedFromRunId: "parent-run",
      parentBotId: "bot-1",
    };
    const findFirst = vi.fn(async () => ({
      id: "parent-run",
      botId: "bot-1",
      trigger: "user",
      delegatedFromRunId: null,
      authorizationSnapshot: snapshot(),
    }));
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        {
          ...scope,
          botId: "bot-2",
          trigger: "helper",
          delegatedFromRunId: "parent-run",
          authorizationSnapshot: child,
        },
        "worker-1",
        3,
      ),
    ).resolves.toEqual(child);
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "parent-run", userId: "user-1", spaceId: "space-1" },
      select: {
        botId: true,
        trigger: true,
        delegatedFromRunId: true,
        authorizationSnapshot: true,
      },
    });
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("rejects a stored child whose parent chain no longer verifies", async () => {
    const child = {
      ...snapshot(),
      botId: "bot-2",
      delegatedFromRunId: "parent-run",
      parentBotId: "bot-1",
    };
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        botId: "bot-1",
        trigger: "spawn",
        delegatedFromRunId: "grandparent-run",
        authorizationSnapshot: {
          ...snapshot(),
          delegatedFromRunId: "grandparent-run",
          parentBotId: "grandparent-bot",
        },
      })
      .mockResolvedValueOnce(null);
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        {
          ...scope,
          botId: "bot-2",
          trigger: "helper",
          delegatedFromRunId: "parent-run",
          authorizationSnapshot: child,
        },
        "worker-1",
        3,
      ),
    ).rejects.toThrow(RunAuthorizationError);
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it.each([
    ["a different run source", { delegatedFromRunId: "another-run" }],
    ["a missing run source", { delegatedFromRunId: null }],
    ["a different parent bot", { parentBotId: "another-bot" }],
    ["a missing parent bot", { parentBotId: undefined }],
  ])("rejects a stored child snapshot with %s", async (_label, override) => {
    const child = {
      ...snapshot(),
      botId: "bot-2",
      delegatedFromRunId: "parent-run",
      parentBotId: "bot-1",
      ...override,
    };
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst: vi.fn(async () => null) },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        {
          ...scope,
          botId: "bot-2",
          trigger: "helper",
          delegatedFromRunId: "parent-run",
          authorizationSnapshot: child,
        },
        "worker-1",
        3,
      ),
    ).rejects.toThrow(RunAuthorizationError);
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("freezes a helper result turn normally even though it names the helper as its source", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce(subject);
    const frozen = snapshot();
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { updateMany },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        {
          ...scope,
          trigger: "helper_result",
          delegatedFromRunId: "helper-run",
          authorizationSnapshot: null,
        },
        "worker-1",
        3,
      ),
    ).resolves.toEqual({ ...frozen, capturedAt: expect.any(String) });
    expect(updateMany).toHaveBeenCalledOnce();
  });

  it("keeps a helper result turn's ordinary ceiling without treating its source as inheritance", async () => {
    const frozen = snapshot();
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst: vi.fn() },
    } as unknown as PrismaClient;
    await expect(
      resolveRunAuthorizationForAttempt(
        prisma,
        {
          ...scope,
          trigger: "helper_result",
          delegatedFromRunId: "helper-run",
          authorizationSnapshot: frozen,
        },
        "worker-1",
        3,
      ),
    ).resolves.toEqual(frozen);
    expect(prisma.run.findFirst).not.toHaveBeenCalled();
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("never re-freezes a delegated run from the actor's current permissions", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { updateMany },
    } as unknown as PrismaClient;
    const delegated = {
      ...scope,
      trigger: "helper",
      authorizationSnapshot: null,
      delegatedFromRunId: "parent-run",
    };
    await expect(
      resolveRunAuthorizationForAttempt(prisma, delegated, "worker-1", 3),
    ).rejects.toThrow(RunAuthorizationError);
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("Delegated run authorization", () => {
  const parent = createRunAuthorizationSnapshot(
    {
      ...subject,
      permissions: [
        { key: "tool:execute", scope: "space" },
        { key: "bot:run", scope: "own" },
      ],
      policyVersion: 7,
    },
    "bot-1",
    new Date("2026-11-28T00:00:00Z"),
  );
  const input = {
    parentRunId: "parent-run",
    parentBotId: "bot-1",
    childBotId: "bot-2",
    userId: "user-1",
    spaceId: "space-1",
  };

  function delegatedDb(
    overrides: { parent?: unknown; current?: AuthorizationSubject | null } = {},
  ) {
    const findFirst = vi.fn(async () => ({
      botId: "bot-1",
      trigger: "user",
      delegatedFromRunId: null,
      authorizationSnapshot: overrides.parent === undefined ? parent : overrides.parent,
    }));
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst },
    } as unknown as PrismaClient;
    vi.mocked(resolveAuthorizationContext)
      .mockReset()
      .mockResolvedValueOnce(overrides.current === undefined ? subject : overrides.current);
    return { prisma, findFirst };
  }

  it("intersects the parent ceiling with current permissions without widening scopes", async () => {
    const { prisma, findFirst } = delegatedDb({
      current: {
        ...subject,
        permissions: [
          { key: "tool:execute", scope: "space" },
          { key: "bot:run", scope: "space" },
          { key: "connection:use", scope: "space" },
        ],
        policyVersion: 9,
      },
    });
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).resolves.toMatchObject({
      version: 2,
      organizationId: "org-1",
      spaceId: "space-1",
      actorUserId: "user-1",
      botId: "bot-2",
      delegatedFromRunId: "parent-run",
      parentBotId: "bot-1",
      effectivePermissions: [
        { key: "tool:execute", scope: "space" },
        { key: "bot:run", scope: "own" },
      ],
      policyVersion: 9,
      capturedAt: expect.any(String),
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "parent-run", userId: "user-1", spaceId: "space-1" },
      select: {
        botId: true,
        trigger: true,
        delegatedFromRunId: true,
        authorizationSnapshot: true,
      },
    });
  });

  it("resolves the same inheritance inside the creation transaction", async () => {
    const { prisma } = delegatedDb();
    const tx = {
      ...prisma,
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ bypass: "off", key: "", login: "runtime" }])
        .mockResolvedValue([]),
    } as unknown as Parameters<typeof createDelegatedRunAuthorizationSnapshotInTransaction>[0];
    await expect(
      createDelegatedRunAuthorizationSnapshotInTransaction(tx, input),
    ).resolves.toMatchObject({
      botId: "bot-2",
      delegatedFromRunId: "parent-run",
      parentBotId: "bot-1",
      effectivePermissions: [{ key: "tool:execute", scope: "space" }],
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it("removes permissions that the child's tool selection cannot exercise", async () => {
    const { prisma } = delegatedDb({
      parent: {
        ...parent,
        effectivePermissions: [
          { key: "tool:execute", scope: "space" },
          { key: "bot:run", scope: "space" },
        ],
      },
      current: {
        ...subject,
        permissions: [
          { key: "tool:execute", scope: "space" },
          { key: "bot:run", scope: "space" },
        ],
      },
    });
    await expect(
      createDelegatedRunAuthorizationSnapshot(prisma, {
        ...input,
        excludedPermissionKeys: ["bot:run"],
      }),
    ).resolves.toMatchObject({
      effectivePermissions: [{ key: "tool:execute", scope: "space" }],
    });
  });

  it("does not expand a child when the actor later receives a wider scope", async () => {
    const { prisma } = delegatedDb({
      current: {
        ...subject,
        permissions: [
          { key: "tool:execute", scope: "organization" },
          { key: "bot:run", scope: "organization" },
        ],
      },
    });
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).resolves.toMatchObject({
      effectivePermissions: [
        { key: "tool:execute", scope: "space" },
        { key: "bot:run", scope: "own" },
      ],
    });
  });

  it("narrows a broader parent scope to the actor's current own scope", async () => {
    const { prisma } = delegatedDb({
      parent: {
        ...parent,
        effectivePermissions: [{ key: "bot:run", scope: "space" }],
      },
      current: { ...subject, permissions: [{ key: "bot:run", scope: "own" }] },
    });
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).resolves.toMatchObject({
      effectivePermissions: [{ key: "bot:run", scope: "own" }],
    });
  });

  it("fails closed when a parent snapshot disagrees with the parent's stored source", async () => {
    const findFirst = vi.fn(async () => ({
      trigger: "helper",
      delegatedFromRunId: null,
      authorizationSnapshot: {
        ...parent,
        delegatedFromRunId: "grandparent-run",
        parentBotId: "grandparent-bot",
      },
    }));
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst },
    } as unknown as PrismaClient;
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).rejects.toThrow(
      RunAuthorizationError,
    );
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("fails closed when a parent's delegated source cannot be verified", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        trigger: "spawn",
        delegatedFromRunId: "grandparent-run",
        authorizationSnapshot: {
          ...parent,
          delegatedFromRunId: "grandparent-run",
          parentBotId: "grandparent-bot",
        },
      })
      .mockResolvedValueOnce(null);
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst },
    } as unknown as PrismaClient;
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).rejects.toThrow(
      RunAuthorizationError,
    );
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("verifies a complete delegated source chain before inheriting", async () => {
    const grandparent = { ...parent, botId: "grandparent-bot" };
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        botId: "bot-1",
        trigger: "spawn",
        delegatedFromRunId: "grandparent-run",
        authorizationSnapshot: {
          ...parent,
          delegatedFromRunId: "grandparent-run",
          parentBotId: "grandparent-bot",
        },
      })
      .mockResolvedValueOnce({
        botId: "grandparent-bot",
        trigger: "user",
        delegatedFromRunId: null,
        authorizationSnapshot: grandparent,
      });
    const prisma = {
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      run: { findFirst },
    } as unknown as PrismaClient;
    vi.mocked(resolveAuthorizationContext).mockReset().mockResolvedValueOnce(subject);
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).resolves.toMatchObject({
      botId: "bot-2",
      delegatedFromRunId: "parent-run",
      parentBotId: "bot-1",
      effectivePermissions: [{ key: "tool:execute", scope: "space" }],
    });
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["missing parent", null],
    ["missing parent snapshot", { authorizationSnapshot: null }],
    ["malformed parent snapshot", { authorizationSnapshot: { version: 1 } }],
    [
      "foreign parent snapshot",
      { authorizationSnapshot: { ...parent, actorUserId: "another-user" } },
    ],
  ])("fails closed for a %s", async (_label, row) => {
    const { prisma } = delegatedDb({ parent: row });
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).rejects.toThrow(
      RunAuthorizationError,
    );
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("rejects a caller that does not name the parent run's bot", async () => {
    const { prisma } = delegatedDb();
    await expect(
      createDelegatedRunAuthorizationSnapshot(prisma, { ...input, parentBotId: "another-bot" }),
    ).rejects.toThrow(RunAuthorizationError);
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("fails closed when the actor no longer belongs to the workspace", async () => {
    const { prisma } = delegatedDb({ current: null });
    await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).rejects.toThrow(
      RunAuthorizationError,
    );
  });

  it("rejects a current subject for another user, space, or organization", async () => {
    for (const foreign of [
      { ...subject, userId: "another-user" },
      { ...subject, spaceId: "another-space" },
      { ...subject, organizationId: "another-org" },
    ]) {
      const { prisma } = delegatedDb({ current: foreign });
      await expect(createDelegatedRunAuthorizationSnapshot(prisma, input)).rejects.toThrow(
        RunAuthorizationError,
      );
    }
  });
});

describe("approval decision authorization", () => {
  const tx = {
    space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
  } as unknown as Prisma.TransactionClient;
  const run = {
    runId: "run-1",
    userId: "user-1",
    spaceId: "space-1",
    botId: "bot-1",
    authorizationSnapshot: {
      ...snapshot(),
      effectivePermissions: [
        { key: "approval:decide", scope: "own" },
        { key: "tool:approve", scope: "own" },
      ],
    },
  };

  beforeEach(() => {
    vi.mocked(resolveAuthorizationContext)
      .mockReset()
      .mockResolvedValue({
        ...subject,
        permissions: [
          { key: "approval:decide", scope: "own" },
          { key: "tool:approve", scope: "own" },
        ],
      });
  });

  it("allows a decision within both live permissions and the frozen ceiling", async () => {
    await expect(authorizeApprovalDecision(tx, run, "allow")).resolves.toBeUndefined();
  });

  it("denies a guest immediately even when the frozen ceiling allowed approval", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      permissions: [{ key: "tool:execute", scope: "space" }],
    });
    await expect(authorizeApprovalDecision(tx, run, "always")).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "authorization_denied",
    });
  });

  it("denies a later approval when the frozen ceiling only allowed deciding", async () => {
    await expect(
      authorizeApprovalDecision(
        tx,
        {
          ...run,
          authorizationSnapshot: {
            ...snapshot(),
            effectivePermissions: [{ key: "approval:decide", scope: "own" }],
          },
        },
        "always",
      ),
    ).rejects.toMatchObject({ code: "authorization_denied" });
  });

  it("does not require approval permission to deny", async () => {
    await expect(authorizeApprovalDecision(tx, run, "deny")).resolves.toBeUndefined();
  });
});

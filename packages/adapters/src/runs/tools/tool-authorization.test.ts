import type { ToolManifest } from "@ella/adapter-kit";
import type { AuthorizationSubject, RunAuthorizationSnapshot } from "@ella/contracts";
import { systemRolePermissions } from "@ella/core";
import { createRunAuthorizationSnapshot, resolveAuthorizationContext } from "@ella/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolRequest } from "./run-tool-request.js";
import { authorizeToolCall } from "./tool-authorization.js";

vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ella/db")>()),
  resolveAuthorizationContext: vi.fn(),
}));

const subject: AuthorizationSubject = {
  userId: "user-1",
  organizationId: "org-1",
  spaceId: "space-1",
  organizationRole: "member",
  spaceRole: "member",
  roleIds: ["system:org-1:member"],
  departmentIds: [],
  permissions: systemRolePermissions("member"),
  policyVersion: 8,
};

function snapshot(
  permissions = subject.permissions,
  departmentIds = subject.departmentIds,
): RunAuthorizationSnapshot {
  return {
    ...createRunAuthorizationSnapshot(subject, "bot-1"),
    effectivePermissions: permissions,
    departmentIds,
  };
}

function fixture(
  options: { authorizationSnapshot?: unknown; name?: string; args?: Record<string, unknown> } = {},
) {
  const name = options.name ?? "read_file";
  const args = options.args ?? { path: "notes.md" };
  const request = {
    name,
    requestedName: name,
    args,
    connectorCall: { tool: name, args, route: undefined },
  } as ToolRequest;
  const prisma = {
    authorizationMemberDepartment: {
      findMany: vi.fn(async () => [{ departmentId: "department-1" }]),
    },
    space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
    bot: {
      findFirst: vi.fn(async () => ({ id: "bot-1", userId: "user-1", spaceId: "space-1" })),
      findMany: vi.fn(async () => [
        { id: "bot-1", name: "Ella", userId: "user-1", spaceId: "space-1" },
      ]),
    },
    routine: {
      findFirst: vi.fn(async () => ({ id: "routine-1", userId: "user-1", spaceId: "space-1" })),
    },
    connection: {
      findFirst: vi.fn(async () => ({ id: "connection-1", userId: "user-1", spaceId: "space-1" })),
    },
    computer: {
      findFirst: vi.fn(
        async (): Promise<{ id: string; userId: string; spaceId: string } | null> => ({
          id: "computer-1",
          userId: "user-1",
          spaceId: "space-1",
        }),
      ),
      findFirstOrThrow: vi.fn(
        async (): Promise<{ id: string; userId: string; spaceId: string } | null> => ({
          id: "computer-1",
          userId: "user-1",
          spaceId: "space-1",
        }),
      ),
    },
    businessAgentWorkflow: {
      findFirst: vi.fn<() => Promise<ReturnType<typeof approvedWorkflow> | null>>(async () => null),
    },
    externalEffect: { create: vi.fn() },
  };
  const ctx = {
    deps: { prisma },
    run: {
      id: "run-1",
      userId: "user-1",
      spaceId: "space-1",
      botId: "bot-1",
      trigger: "user",
      delegatedFromRunId: null,
      authorizationSnapshot: options.authorizationSnapshot ?? snapshot(),
    },
    runId: "run-1",
    bot: { id: "bot-1", userId: "user-1", computerId: "computer-1", computer: null },
  } as unknown as RunContext;
  const manifest: ToolManifest = {
    manifestVersion: 1,
    provenance: { source: "builtin", id: name },
    risk: name === "read_file" ? "L0" : "L4",
    effect: name === "read_file" ? "read" : "state_change",
    destinations: [],
    secretRequirements: [],
    sandboxRequirements: [],
  };
  return { ctx, request, manifest, prisma };
}

function approvedWorkflow() {
  return {
    spaceId: "space-1",
    botId: "bot-1",
    enabled: true,
    workflowDefinitionId: "def-1",
    workflowVersionId: "ver-9",
    workflowDefinition: { userId: "user-1", spaceId: "space-1", name: "Refund review" },
    workflowVersion: {
      id: "ver-9",
      versionNumber: 2,
      status: "published",
      spaceId: "space-1",
      workflowDefinitionId: "def-1",
      definitionDigest: "sha256:pinned",
      definition: {},
    },
  };
}

beforeEach(() => {
  vi.mocked(resolveAuthorizationContext).mockReset().mockResolvedValue(subject);
});

describe("live Tool Call authorization", () => {
  it("allows a read when both live permissions and the frozen ceiling allow it", async () => {
    const { ctx, request, manifest } = fixture();
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: true,
      reasonCode: "allowed",
      authorizationPolicyVersion: 8,
      authorizationSnapshotVersion: 2,
      authorizationSource: "live",
    });
  });

  it("keeps a helper result turn's ordinary ceiling despite its conversation source", async () => {
    const { ctx, request, manifest } = fixture();
    Object.assign(ctx.run, { trigger: "helper_result", delegatedFromRunId: "helper-run" });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: true,
      authorizationSource: "live",
    });
  });

  it("applies revocation immediately even when the run ceiling still allows the tool", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      permissions: subject.permissions.filter((permission) => permission.key !== "tool:use"),
      policyVersion: 9,
    });
    const { ctx, request, manifest } = fixture();
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "permission_missing",
      authorizationPolicyVersion: 9,
      authorizationSource: "live",
    });
  });

  it("does not let later permission grants exceed the frozen run ceiling", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      permissions: systemRolePermissions("admin"),
      policyVersion: 10,
    });
    const { ctx, request, manifest } = fixture({
      authorizationSnapshot: snapshot([{ key: "tool:execute", scope: "space" }]),
    });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "permission_missing",
      authorizationPolicyVersion: 10,
      authorizationSource: "frozen_ceiling",
    });
  });

  it("attributes a delegated ceiling denial to the child restriction", async () => {
    const { ctx, request, manifest } = fixture({
      authorizationSnapshot: {
        ...snapshot([{ key: "tool:execute", scope: "space" }]),
        delegatedFromRunId: "parent-run",
        parentBotId: "parent-bot",
      },
    });
    Object.assign(ctx.run, { trigger: "helper", delegatedFromRunId: "parent-run" });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "permission_missing",
      authorizationSnapshotVersion: 2,
      authorizationSnapshotPolicyVersion: 8,
      authorizationSource: "child_ceiling",
      parentBotId: "parent-bot",
    });
  });

  it("fails closed when a child snapshot does not match the run source", async () => {
    const { ctx, request, manifest } = fixture({
      authorizationSnapshot: {
        ...snapshot(),
        delegatedFromRunId: "parent-run",
        parentBotId: "parent-bot",
      },
    });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "authorization_snapshot_invalid",
    });
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("fails closed when live authorization cannot be read", async () => {
    vi.mocked(resolveAuthorizationContext).mockRejectedValueOnce(new Error("database unavailable"));
    const { ctx, request, manifest } = fixture();
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "authorization_unavailable",
    });
  });

  it("fails closed for a malformed or foreign run snapshot", async () => {
    const { ctx, request, manifest } = fixture({
      authorizationSnapshot: { ...snapshot(), spaceId: "another-space" },
    });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "authorization_snapshot_invalid",
    });
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });

  it("matches a department-scoped tool permission against the bot owner's departments", async () => {
    const permissions = [{ key: "tool:use" as const, scope: "department" as const }];
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      departmentIds: ["department-1"],
      permissions,
    });
    const { ctx, request, manifest } = fixture({
      authorizationSnapshot: snapshot(permissions, ["department-1"]),
    });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: true,
    });
  });

  it("denies a department-scoped tool permission for an owner outside the department", async () => {
    const permissions = [{ key: "tool:use" as const, scope: "department" as const }];
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      departmentIds: ["department-2"],
      permissions,
    });
    const { ctx, request, manifest, prisma } = fixture({
      authorizationSnapshot: snapshot(permissions),
    });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "scope_mismatch",
    });
    expect(prisma.authorizationMemberDepartment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: "org-1", member: { userId: "user-1" } } }),
    );
  });

  it("checks the target bot's ownership for own-scoped management", async () => {
    const { ctx, request, manifest, prisma } = fixture({
      name: "update_bot",
      args: { bot_id: "bot-2", name: "Other" },
    });
    prisma.bot.findMany.mockResolvedValueOnce([
      { id: "bot-2", name: "Other", userId: "user-2", spaceId: "space-1" },
    ]);
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "scope_mismatch",
    });
  });

  it.each(["archive_bot", "message_bot"])(
    "authorizes the canonical cross-owner target for name-only %s",
    async (name) => {
      const { ctx, request, manifest, prisma } = fixture({
        name,
        args: { confirm_name: "Other", message: "hello" },
      });
      prisma.bot.findMany.mockResolvedValueOnce([
        { id: "bot-2", name: "Other", userId: "user-2", spaceId: "space-1" },
      ]);
      await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
        allowed: false,
        reasonCode: "scope_mismatch",
      });
      expect(prisma.bot.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ spaceId: "space-1" }),
        }),
      );
    },
  );

  it("rejects a target bot outside the run's space", async () => {
    const { ctx, request, manifest, prisma } = fixture({
      name: "update_bot",
      args: { bot_id: "bot-2", name: "Other" },
    });
    prisma.bot.findMany.mockResolvedValueOnce([
      { id: "bot-2", name: "Other", userId: "user-1", spaceId: "space-2" },
    ]);
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "resource_mismatch",
    });
  });

  it("requires connection access for the selected destination alternative", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      permissions: subject.permissions.filter((permission) => permission.key !== "connection:use"),
    });
    const { ctx, request, manifest } = fixture({
      name: "request_secret",
      args: { connectionId: "connection-1" },
    });
    manifest.destinationAlternatives = [
      [{ kind: "connection", argument: "connectionId" }],
      [{ kind: "external_service", service: "web", argument: "credential.origin" }],
    ];
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "permission_missing",
      authorizationSource: "live",
    });
  });

  it("authorizes a catalog app as a Space action rather than a connection id", async () => {
    const { ctx, request, manifest, prisma } = fixture({
      name: "connect_app",
      args: { app: "calendar" },
    });
    manifest.destinations = [{ kind: "connection", argument: "app" }];
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: true,
    });
    expect(prisma.connection.findFirst).not.toHaveBeenCalled();
  });

  it("resolves a nested connection target declared by the manifest", async () => {
    const { ctx, request, manifest, prisma } = fixture({
      name: "custom_connector",
      args: { credential: { connectionId: "connection-2" } },
    });
    manifest.destinations = [{ kind: "connection", argument: "credential.connectionId" }];
    prisma.connection.findFirst.mockResolvedValueOnce({
      id: "connection-2",
      userId: "user-1",
      spaceId: "space-2",
    });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "resource_mismatch",
    });
  });

  it("fails closed when the run's computer no longer exists in its space", async () => {
    const { ctx, request, manifest, prisma } = fixture({ name: "shell" });
    prisma.computer.findFirst.mockResolvedValueOnce(null);
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "resource_mismatch",
    });
  });

  it("checks routine ownership for own-scoped management", async () => {
    const { ctx, request, manifest, prisma } = fixture({
      name: "schedule_update",
      args: { routineId: "routine-2", name: "Other" },
    });
    prisma.routine.findFirst.mockResolvedValueOnce({
      id: "routine-2",
      userId: "user-2",
      spaceId: "space-1",
    });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "scope_mismatch",
    });
  });

  it("requires current computer access even when the run ceiling allows it", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      permissions: subject.permissions.filter((permission) => permission.key !== "computer:use"),
    });
    const { ctx, request, manifest } = fixture({ name: "shell" });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "permission_missing",
      authorizationSource: "live",
    });
  });

  it("revokes the call when the actor no longer belongs to the workspace", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce(null);
    const { ctx, request, manifest } = fixture();
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "membership_revoked",
    });
  });

  it("denies a workflow start the bot is not approved to run, without an external effect", async () => {
    const { ctx, request, manifest, prisma } = fixture({ name: "workflow:def-1@2" });
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "resource_mismatch",
      authorizationSource: "live",
    });
    expect(prisma.externalEffect.create).not.toHaveBeenCalled();
  });

  it("denies a published workflow when live workflow:run is missing, without an external effect", async () => {
    vi.mocked(resolveAuthorizationContext).mockResolvedValueOnce({
      ...subject,
      spaceRole: "guest",
      permissions: systemRolePermissions("guest"),
    });
    const { ctx, request, manifest, prisma } = fixture({ name: "workflow:def-1@2" });
    prisma.businessAgentWorkflow.findFirst.mockResolvedValueOnce(approvedWorkflow());
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "permission_missing",
      authorizationSource: "live",
    });
    expect(prisma.externalEffect.create).not.toHaveBeenCalled();
  });

  it("allows the workflow owner to start the pinned published version", async () => {
    const { ctx, request, manifest, prisma } = fixture({ name: "workflow:def-1@2" });
    prisma.businessAgentWorkflow.findFirst.mockResolvedValueOnce(approvedWorkflow());
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: true,
      reasonCode: "allowed",
      authorizationSource: "live",
    });
  });

  it("fails closed when the run's workspace cannot be resolved", async () => {
    const { ctx, request, manifest, prisma } = fixture();
    prisma.space.findUniqueOrThrow.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(authorizeToolCall(ctx, request, manifest)).resolves.toMatchObject({
      allowed: false,
      reasonCode: "authorization_unavailable",
    });
    expect(resolveAuthorizationContext).not.toHaveBeenCalled();
  });
});

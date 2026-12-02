import { randomUUID } from "node:crypto";
import type { Actor } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  bootstrapUserSpace,
  createDb,
  createThreadEvents,
  installAuditEventStore,
  publishOrganizationChange,
} from "@ella/db";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { handleRpcError } from "../rpc-errors.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("organization authorization management (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let handler: RPCHandler<Record<string, unknown>>;
  const users: string[] = [];
  const organizations: string[] = [];
  const signals: string[] = [];
  const fanout = {
    publish: vi.fn(async (topic: string) => {
      signals.push(topic);
    }),
  };

  async function owner() {
    const userId = `authorization-owner-${randomUUID()}`;
    users.push(userId);
    await system.user.create({
      data: { id: userId, name: "Owner", email: `${userId}@example.test`, emailVerified: true },
    });
    const { spaceId } = await bootstrapUserSpace(system, { id: userId });
    organizations.push(spaceId);
    return {
      userId,
      spaceId,
      organizationId: spaceId,
      actor: { userId, spaceId, email: `${userId}@example.test`, isDeploymentOwner: false },
    };
  }

  async function member(
    organization: Awaited<ReturnType<typeof owner>>,
    role: "admin" | "member" | "guest",
  ) {
    const userId = `authorization-${role}-${randomUUID()}`;
    users.push(userId);
    await system.user.create({
      data: { id: userId, name: role, email: `${userId}@example.test`, emailVerified: true },
    });
    const memberId = `member-${userId}`;
    await system.member.create({
      data: {
        id: memberId,
        organizationId: organization.organizationId,
        userId,
        role,
        createdAt: new Date(),
      },
    });
    await system.spaceMember.update({
      where: {
        spaceId_userId: {
          spaceId: organization.spaceId,
          userId,
        },
      },
      data: { role },
    });
    return {
      ...organization,
      userId,
      memberId,
      actor: { ...organization.actor, userId },
    };
  }

  async function call(actor: Actor, procedure: string, input: unknown) {
    const { response } = await handler.handle(
      new Request(`http://127.0.0.1/rpc/organizations/authorization/${procedure}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
    return {
      status: response!.status,
      json: ((await response!.json()) as { json: Record<string, unknown> }).json,
    };
  }

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
    installAuditEventStore(db.prisma);
    const deps = {
      prisma: db.prisma,
      events: {
        ...createThreadEvents(db.prisma),
        notify: vi.fn(async () => undefined),
        publishRosterChange: vi.fn(async () => undefined),
        publishOrganizationChange: (organizationId: string) =>
          publishOrganizationChange(db.prisma, fanout as never, organizationId),
      },
      env: {
        agentRuntime: "scripted",
        defaultProvider: "fake",
        defaultModel: "fake-model",
        webOrigin: "https://app.example.test",
        screenProxySecret: "fake-test-secret",
        invitationRecipientKey: "fake-recipient-key",
        sandboxProvider: "fake",
      },
      dataDir: "/tmp/ella-organization-authorization-test",
    } as unknown as RouterDeps;
    handler = new RPCHandler(createRouter(deps), {
      clientInterceptors: [
        onError((error, { path, signal }) => handleRpcError(error, path, signal)),
      ],
    });
  });

  afterAll(async () => {
    if (!db) return;
    await system.organization.deleteMany({ where: { id: { in: organizations } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  it("seeds workflow permissions for a new organization's system roles", async () => {
    const { organizationId } = await owner();
    const roles = await system.authorizationRole.findMany({
      where: { organizationId, kind: "system" },
      select: {
        key: true,
        permissions: {
          where: { permissionKey: { startsWith: "workflow:" } },
          select: { permissionKey: true, scope: true },
          orderBy: { permissionKey: "asc" },
        },
      },
    });
    const space = [
      { permissionKey: "workflow:manage", scope: "space" },
      { permissionKey: "workflow:run", scope: "space" },
    ];
    expect(Object.fromEntries(roles.map(({ key, permissions }) => [key, permissions]))).toEqual({
      owner: space,
      admin: space,
      member: [
        { permissionKey: "workflow:manage", scope: "own" },
        { permissionKey: "workflow:run", scope: "own" },
      ],
      guest: [],
    });
  });

  it("lets an owner manage roles, departments and assignments with audit and realtime records", async () => {
    const organization = await owner();
    const target = await member(organization, "member");
    const input = { organizationId: organization.organizationId };
    const before = await system.authorizationPolicyState.findUniqueOrThrow({
      where: { organizationId: organization.organizationId },
      select: { version: true },
    });

    const createdRole = await call(organization.actor, "roles/create", {
      ...input,
      key: "support",
      name: "Support",
      permissions: [{ key: "bot:manage", scope: "space" }],
    });
    expect(createdRole.status).toBe(200);
    const roleId = createdRole.json.id as string;
    const createdDepartment = await call(organization.actor, "departments/create", {
      ...input,
      name: "Support",
    });
    expect(createdDepartment.status).toBe(200);
    const departmentId = createdDepartment.json.id as string;

    expect(
      (
        await call(organization.actor, "members/assignRole", {
          ...input,
          memberId: target.memberId,
          roleId,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(organization.actor, "members/assignDepartment", {
          ...input,
          memberId: target.memberId,
          departmentId,
        })
      ).status,
    ).toBe(200);
    const listed = await call(organization.actor, "members/list", input);
    expect(listed.status).toBe(200);
    expect(listed.json).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          memberId: target.memberId,
          roleIds: [roleId],
          departmentIds: [departmentId],
        }),
      ]),
    );

    expect(
      (
        await call(organization.actor, "roles/update", {
          ...input,
          id: `system:${organization.organizationId}:owner`,
          name: "Changed",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(organization.actor, "roles/create", {
          ...input,
          key: "unsafe",
          name: "Unsafe",
          permissions: [{ key: "organization:delete", scope: "organization" }],
        })
      ).status,
    ).toBe(400);

    const after = await system.authorizationPolicyState.findUniqueOrThrow({
      where: { organizationId: organization.organizationId },
      select: { version: true },
    });
    expect(after.version).toBeGreaterThan(before.version);
    const audits = await system.auditEvent.findMany({
      where: {
        organizationId: organization.organizationId,
        action: { startsWith: "authorization." },
      },
      select: { action: true, metadata: true },
    });
    expect(audits.map((event) => event.action)).toEqual(
      expect.arrayContaining([
        "authorization.role.created",
        "authorization.department.created",
        "authorization.member.role_assigned",
        "authorization.member.department_assigned",
      ]),
    );
    for (const audit of audits) {
      expect(audit.metadata).toMatchObject({
        authorizationPolicyVersion: expect.any(Number),
      });
    }
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
  });

  it.each(["admin", "member", "guest"] as const)(
    "gives a %s the documented access level",
    async (role) => {
      const organization = await owner();
      const actor = await member(organization, role);
      const input = { organizationId: organization.organizationId };
      const expected = role === "admin" ? 200 : 403;
      expect((await call(actor.actor, "roles/list", input)).status).toBe(expected);
      expect(
        (
          await call(actor.actor, "roles/create", {
            ...input,
            key: `support-${role}`,
            name: "Support",
            permissions: [],
          })
        ).status,
      ).toBe(expected);
    },
  );

  it("refuses another organization's resources and actors", async () => {
    const organization = await owner();
    const foreign = await owner();
    const target = await member(organization, "member");
    const input = { organizationId: organization.organizationId };
    const foreignRole = await call(foreign.actor, "roles/create", {
      organizationId: foreign.organizationId,
      key: "foreign-support",
      name: "Foreign support",
      permissions: [],
    });
    const foreignDepartment = await call(foreign.actor, "departments/create", {
      organizationId: foreign.organizationId,
      name: "Foreign support",
    });

    expect(
      (
        await call(organization.actor, "roles/list", {
          organizationId: foreign.organizationId,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(organization.actor, "members/assignRole", {
          ...input,
          memberId: target.memberId,
          roleId: foreignRole.json.id,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(organization.actor, "members/assignDepartment", {
          ...input,
          memberId: target.memberId,
          departmentId: foreignDepartment.json.id,
        })
      ).status,
    ).toBe(404);
  });
});

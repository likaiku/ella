import type { AuthorizationSubject } from "@ella/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { resolveAuthorizationContext } from "./context.js";
import {
  assignMemberAuthorizationDepartment,
  assignMemberAuthorizationRole,
  createAuthorizationDepartment,
  createAuthorizationRole,
  deleteAuthorizationDepartment,
  deleteAuthorizationRole,
  listAuthorizationDepartments,
  listAuthorizationMembers,
  listAuthorizationRoles,
  unassignMemberAuthorizationDepartment,
  unassignMemberAuthorizationRole,
  updateAuthorizationDepartment,
  updateAuthorizationRole,
} from "./management.js";

vi.mock("./context.js", () => ({ resolveAuthorizationContext: vi.fn() }));

const actor = { userId: "user-owner", spaceId: "space-1" };
const organizationId = "org-1";
const owner: AuthorizationSubject = {
  ...actor,
  organizationId,
  organizationRole: "owner",
  spaceRole: "owner",
  roleIds: ["system:org-1:owner"],
  departmentIds: [],
  permissions: [
    { key: "organization:read", scope: "organization" },
    { key: "organization:members:manage", scope: "organization" },
  ],
  policyVersion: 4,
};

type RoleRow = {
  id: string;
  organizationId: string;
  key: string;
  name: string;
  kind: string;
  createdAt: Date;
  updatedAt: Date;
  permissions: Array<{ permissionKey: string; scope: string }>;
};
type DepartmentRow = {
  id: string;
  organizationId: string;
  parentId: string | null;
  name: string;
  createdAt: Date;
  updatedAt: Date;
};
type MemberRow = {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  user: { name: string; email: string };
  authorizationRoles: Array<{ roleId: string }>;
  authorizationDepartments: Array<{ departmentId: string }>;
};

function fakeDb() {
  const now = new Date("2026-11-29T00:00:00.000Z");
  const roles: RoleRow[] = [
    {
      id: "system-owner",
      organizationId,
      key: "owner",
      name: "Owner",
      kind: "system",
      createdAt: now,
      updatedAt: now,
      permissions: [{ permissionKey: "organization:members:manage", scope: "organization" }],
    },
  ];
  const departments: DepartmentRow[] = [];
  const members: MemberRow[] = [
    {
      id: "member-1",
      organizationId,
      userId: "user-owner",
      role: "owner",
      user: { name: "Owner", email: "owner@example.test" },
      authorizationRoles: [],
      authorizationDepartments: [],
    },
    {
      id: "member-2",
      organizationId,
      userId: "user-member",
      role: "member",
      user: { name: "Member", email: "member@example.test" },
      authorizationRoles: [],
      authorizationDepartments: [],
    },
  ];
  const memberRoles: Array<{ memberId: string; roleId: string; organizationId: string }> = [];
  const memberDepartments: Array<{
    memberId: string;
    departmentId: string;
    organizationId: string;
  }> = [];
  let sequence = 0;
  const duplicate = () => Object.assign(new Error("duplicate"), { code: "P2002" });
  const tx = {
    authorizationRole: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; organizationId: string } }) =>
          roles.find((row) => row.id === where.id && row.organizationId === where.organizationId) ??
          null,
      ),
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { organizationId_key: { organizationId: string; key: string } };
        }) =>
          roles.find(
            (row) =>
              row.organizationId === where.organizationId_key.organizationId &&
              row.key === where.organizationId_key.key,
          ) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: { organizationId: string } }) =>
        roles.filter((row) => row.organizationId === where.organizationId),
      ),
      create: vi.fn(
        async ({
          data,
        }: {
          data: Omit<RoleRow, "id" | "createdAt" | "updatedAt" | "permissions">;
        }) => {
          if (
            roles.some((row) => row.organizationId === data.organizationId && row.key === data.key)
          )
            throw duplicate();
          const row: RoleRow = {
            ...data,
            id: `role-${++sequence}`,
            permissions: [],
            createdAt: now,
            updatedAt: now,
          };
          roles.push(row);
          return { id: row.id };
        },
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<RoleRow> }) => {
        const row = roles.find((candidate) => candidate.id === where.id)!;
        Object.assign(row, data);
        row.updatedAt = now;
        return row;
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const index = roles.findIndex((row) => row.id === where.id);
        roles.splice(index, 1);
      }),
    },
    authorizationRolePermission: {
      deleteMany: vi.fn(async ({ where }: { where: { roleId: string } }) => {
        for (const role of roles) {
          if (role.id === where.roleId) role.permissions = [];
        }
      }),
      createMany: vi.fn(
        async ({
          data,
        }: {
          data: Array<{ roleId: string; permissionKey: string; scope: string }>;
        }) => {
          for (const permission of data) {
            roles.find((role) => role.id === permission.roleId)?.permissions.push(permission);
          }
        },
      ),
    },
    authorizationDepartment: {
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { id?: string; parentId?: string; organizationId: string };
        }) => {
          const row = departments.find(
            (candidate) =>
              candidate.organizationId === where.organizationId &&
              (where.id !== undefined
                ? candidate.id === where.id
                : where.parentId !== undefined && candidate.parentId === where.parentId),
          );
          return row
            ? {
                ...row,
                _count: {
                  members: memberDepartments.filter(
                    (entry) =>
                      entry.departmentId === row.id && entry.organizationId === row.organizationId,
                  ).length,
                },
              }
            : null;
        },
      ),
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { id_organizationId: { id: string; organizationId: string } };
        }) =>
          departments.find(
            (row) =>
              row.id === where.id_organizationId.id &&
              row.organizationId === where.id_organizationId.organizationId,
          ) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: { organizationId: string } }) =>
        departments
          .filter((row) => row.organizationId === where.organizationId)
          .sort((left, right) => left.name.localeCompare(right.name))
          .map((row) => ({
            ...row,
            _count: {
              members: memberDepartments.filter(
                (entry) =>
                  entry.departmentId === row.id && entry.organizationId === row.organizationId,
              ).length,
            },
          })),
      ),
      create: vi.fn(
        async ({ data }: { data: Omit<DepartmentRow, "id" | "createdAt" | "updatedAt"> }) => {
          if (
            departments.some(
              (row) => row.organizationId === data.organizationId && row.name === data.name,
            )
          )
            throw duplicate();
          const row: DepartmentRow = {
            ...data,
            id: `department-${++sequence}`,
            createdAt: now,
            updatedAt: now,
          };
          departments.push(row);
          return { id: row.id };
        },
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<DepartmentRow> }) => {
          const row = departments.find((candidate) => candidate.id === where.id)!;
          Object.assign(row, data);
          row.updatedAt = now;
          return row;
        },
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        departments.splice(
          departments.findIndex((row) => row.id === where.id),
          1,
        );
      }),
    },
    member: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; organizationId: string } }) => {
        const row = members.find(
          (candidate) =>
            candidate.id === where.id && candidate.organizationId === where.organizationId,
        );
        return row
          ? {
              ...row,
              authorizationRoles: memberRoles
                .filter((entry) => entry.memberId === row.id)
                .map((entry) => ({ roleId: entry.roleId })),
              authorizationDepartments: memberDepartments
                .filter((entry) => entry.memberId === row.id)
                .map((entry) => ({ departmentId: entry.departmentId })),
            }
          : null;
      }),
      findMany: vi.fn(async ({ where }: { where: { organizationId: string } }) =>
        members
          .filter((row) => row.organizationId === where.organizationId)
          .map((row) => ({
            ...row,
            authorizationRoles: memberRoles
              .filter((entry) => entry.memberId === row.id)
              .map((entry) => ({ roleId: entry.roleId })),
            authorizationDepartments: memberDepartments
              .filter((entry) => entry.memberId === row.id)
              .map((entry) => ({ departmentId: entry.departmentId })),
          })),
      ),
    },
    authorizationMemberRole: {
      createMany: vi.fn(
        async ({
          data,
        }: {
          data: Array<{ memberId: string; roleId: string; organizationId: string }>;
        }) => {
          for (const entry of data) {
            if (
              !memberRoles.some(
                (row) => row.memberId === entry.memberId && row.roleId === entry.roleId,
              )
            )
              memberRoles.push(entry);
          }
        },
      ),
      deleteMany: vi.fn(
        async ({
          where,
        }: {
          where: { memberId: string; roleId: string; organizationId: string };
        }) => {
          const index = memberRoles.findIndex(
            (row) =>
              row.memberId === where.memberId &&
              row.roleId === where.roleId &&
              row.organizationId === where.organizationId,
          );
          if (index >= 0) memberRoles.splice(index, 1);
        },
      ),
    },
    authorizationMemberDepartment: {
      createMany: vi.fn(
        async ({
          data,
        }: {
          data: Array<{ memberId: string; departmentId: string; organizationId: string }>;
        }) => {
          for (const entry of data) {
            if (
              !memberDepartments.some(
                (row) => row.memberId === entry.memberId && row.departmentId === entry.departmentId,
              )
            )
              memberDepartments.push(entry);
          }
        },
      ),
      deleteMany: vi.fn(
        async ({
          where,
        }: {
          where: { memberId: string; departmentId: string; organizationId: string };
        }) => {
          const index = memberDepartments.findIndex(
            (row) =>
              row.memberId === where.memberId &&
              row.departmentId === where.departmentId &&
              row.organizationId === where.organizationId,
          );
          if (index >= 0) memberDepartments.splice(index, 1);
        },
      ),
    },
    authorizationPolicyState: {
      findUnique: vi.fn(async () => ({ version: 4 })),
    },
  };
  const prisma = {
    ...tx,
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  return { prisma: prisma as unknown as PrismaClient, roles, departments, members, tx };
}

beforeEach(() => {
  vi.mocked(resolveAuthorizationContext).mockReset().mockResolvedValue(owner);
});

describe("authorization management", () => {
  it("creates, updates, lists and deletes a custom role without touching system roles", async () => {
    const { prisma, roles } = fakeDb();
    const created = await createAuthorizationRole(prisma, {
      ...actor,
      organizationId,
      key: "support",
      name: "Support",
      permissions: [{ key: "bot:manage", scope: "space" }],
    });
    expect(created).toMatchObject({ policyVersion: 4 });
    expect(created.value).toMatchObject({ key: "support", kind: "custom" });
    expect(created.value.permissions).toEqual([{ key: "bot:manage", scope: "space" }]);

    const updated = await updateAuthorizationRole(prisma, {
      ...actor,
      organizationId,
      id: created.value.id,
      name: "Support lead",
      permissions: [{ key: "audit:read", scope: "organization" }],
    });
    expect(updated.value.permissions).toEqual([{ key: "audit:read", scope: "organization" }]);
    expect(
      (await listAuthorizationRoles(prisma, { ...actor, organizationId })).map((r) => r.key),
    ).toEqual(["owner", "support"]);

    await expect(
      updateAuthorizationRole(prisma, {
        ...actor,
        organizationId,
        id: "system-owner",
        name: "Changed",
      }),
    ).rejects.toThrow(/System roles/);
    await expect(
      deleteAuthorizationRole(prisma, { ...actor, organizationId, id: "system-owner" }),
    ).rejects.toThrow(/System roles/);
    await deleteAuthorizationRole(prisma, {
      ...actor,
      organizationId,
      id: created.value.id,
    });
    expect(roles.map((role) => role.key)).toEqual(["owner"]);
  });

  it("refuses duplicate role keys", async () => {
    const { prisma } = fakeDb();
    const input = {
      ...actor,
      organizationId,
      key: "support",
      name: "Support",
      permissions: [],
    };
    await createAuthorizationRole(prisma, input);
    await expect(createAuthorizationRole(prisma, input)).rejects.toThrow(/already exists/);
  });

  it.each(["member", "guest"] as const)(
    "denies a %s before reading or changing access",
    async (role) => {
      const { prisma, tx } = fakeDb();
      vi.mocked(resolveAuthorizationContext).mockResolvedValue({
        ...owner,
        organizationRole: role,
        spaceRole: role,
        permissions: role === "member" ? [{ key: "organization:read", scope: "organization" }] : [],
      });
      await expect(listAuthorizationRoles(prisma, { ...actor, organizationId })).rejects.toThrow(
        /cannot manage/,
      );
      await expect(
        createAuthorizationRole(prisma, {
          ...actor,
          organizationId,
          key: "support",
          name: "Support",
          permissions: [],
        }),
      ).rejects.toThrow(/cannot manage/);
      expect(tx.authorizationRole.findMany).not.toHaveBeenCalled();
      expect(tx.authorizationRole.create).not.toHaveBeenCalled();
    },
  );

  it("denies a subject whose organization does not match the requested resource", async () => {
    const { prisma, tx } = fakeDb();
    await expect(
      listAuthorizationRoles(prisma, { ...actor, organizationId: "org-2" }),
    ).rejects.toThrow(/cannot manage/);
    expect(tx.authorizationRole.findMany).not.toHaveBeenCalled();
  });

  it("maintains a same-organization department tree and rejects cycles and non-leaf deletion", async () => {
    const { prisma } = fakeDb();
    const root = await createAuthorizationDepartment(prisma, {
      ...actor,
      organizationId,
      name: "Support",
    });
    const child = await createAuthorizationDepartment(prisma, {
      ...actor,
      organizationId,
      name: "Billing",
      parentId: root.value.id,
    });
    const listed = await listAuthorizationDepartments(prisma, { ...actor, organizationId });
    expect(
      listed.map((department) => [department.name, department.parentId, department.memberCount]),
    ).toEqual([
      ["Billing", root.value.id, 0],
      ["Support", null, 0],
    ]);

    await expect(
      updateAuthorizationDepartment(prisma, {
        ...actor,
        organizationId,
        id: root.value.id,
        parentId: child.value.id,
      }),
    ).rejects.toThrow(/cycle/);
    await expect(
      updateAuthorizationDepartment(prisma, {
        ...actor,
        organizationId,
        id: root.value.id,
        parentId: "foreign-department",
      }),
    ).rejects.toThrow(/Department not found/);
    await expect(
      deleteAuthorizationDepartment(prisma, { ...actor, organizationId, id: root.value.id }),
    ).rejects.toThrow(/children/);
    await deleteAuthorizationDepartment(prisma, { ...actor, organizationId, id: child.value.id });
    await deleteAuthorizationDepartment(prisma, { ...actor, organizationId, id: root.value.id });
  });

  it("assigns only same-organization custom roles and departments to members", async () => {
    const { prisma } = fakeDb();
    const role = await createAuthorizationRole(prisma, {
      ...actor,
      organizationId,
      key: "support",
      name: "Support",
      permissions: [],
    });
    const department = await createAuthorizationDepartment(prisma, {
      ...actor,
      organizationId,
      name: "Support",
    });
    const assigned = await assignMemberAuthorizationRole(prisma, {
      ...actor,
      organizationId,
      memberId: "member-2",
      roleId: role.value.id,
    });
    await assignMemberAuthorizationRole(prisma, {
      ...actor,
      organizationId,
      memberId: "member-2",
      roleId: role.value.id,
    });
    expect(assigned.value.roleIds).toEqual([role.value.id]);
    const assignedDepartment = await assignMemberAuthorizationDepartment(prisma, {
      ...actor,
      organizationId,
      memberId: "member-2",
      departmentId: department.value.id,
    });
    expect(assignedDepartment.value.departmentIds).toEqual([department.value.id]);
    expect((await listAuthorizationMembers(prisma, { ...actor, organizationId }))[1]).toMatchObject(
      {
        memberId: "member-2",
        roleIds: [role.value.id],
        departmentIds: [department.value.id],
      },
    );

    await expect(
      assignMemberAuthorizationRole(prisma, {
        ...actor,
        organizationId,
        memberId: "foreign-member",
        roleId: role.value.id,
      }),
    ).rejects.toThrow(/Member not found/);
    await expect(
      assignMemberAuthorizationRole(prisma, {
        ...actor,
        organizationId,
        memberId: "member-2",
        roleId: "system-owner",
      }),
    ).rejects.toThrow(/custom role/);
    await expect(
      unassignMemberAuthorizationRole(prisma, {
        ...actor,
        organizationId,
        memberId: "member-2",
        roleId: "foreign-role",
      }),
    ).rejects.toThrow(/Role not found/);

    await expect(
      unassignMemberAuthorizationDepartment(prisma, {
        ...actor,
        organizationId,
        memberId: "member-2",
        departmentId: "foreign-department",
      }),
    ).rejects.toThrow(/Department not found/);
    await unassignMemberAuthorizationDepartment(prisma, {
      ...actor,
      organizationId,
      memberId: "member-2",
      departmentId: department.value.id,
    });

    await unassignMemberAuthorizationRole(prisma, {
      ...actor,
      organizationId,
      memberId: "member-2",
      roleId: role.value.id,
    });
    expect((await listAuthorizationMembers(prisma, { ...actor, organizationId }))[1]).toMatchObject(
      {
        roleIds: [],
        departmentIds: [],
      },
    );
  });
});

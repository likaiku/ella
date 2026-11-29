import type {
  AssignAuthorizationDepartmentInput,
  AssignAuthorizationRoleInput,
  AuthorizationDepartment,
  AuthorizationMember,
  AuthorizationRole,
  AuthorizationSubject,
  CreateAuthorizationDepartmentInput,
  CreateAuthorizationRoleInput,
  UpdateAuthorizationDepartmentInput,
  UpdateAuthorizationRoleInput,
} from "@ella/contracts";
import {
  CreateAuthorizationDepartmentInputSchema,
  CreateAuthorizationRoleInputSchema,
  UpdateAuthorizationDepartmentInputSchema,
  UpdateAuthorizationRoleInputSchema,
} from "@ella/contracts";
import { ClientError, evaluateAuthorization } from "@ella/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { isUniqueViolation } from "../database/prisma-errors.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { resolveAuthorizationContext } from "./context.js";

export interface AuthorizationActor {
  userId: string;
  spaceId: string;
}

export interface AuthorizationChange<T> {
  value: T;
  policyVersion: number;
}

type AuthorizationDb = Pick<
  PrismaClient,
  | "member"
  | "spaceMember"
  | "authorizationRole"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
>;
type RoleRow = Prisma.AuthorizationRoleGetPayload<{ include: { permissions: true } }>;
type DepartmentRow = Prisma.AuthorizationDepartmentGetPayload<{
  include: { _count: { select: { members: true } } };
}>;
type MemberRow = Prisma.MemberGetPayload<{
  include: {
    user: { select: { name: true; email: true } };
    authorizationRoles: { select: { roleId: true } };
    authorizationDepartments: { select: { departmentId: true } };
  };
}>;

class AuthorizationManagementError extends ClientError {
  constructor(kind: "FORBIDDEN" | "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT", message: string) {
    super(kind, message);
    this.name = "AuthorizationManagementError";
  }
}

function invalidInput(message: string): never {
  throw new AuthorizationManagementError("BAD_REQUEST", message);
}

function parseInput<T>(
  schema: {
    safeParse: (value: unknown) => {
      success: boolean;
      data?: T;
      error?: { issues: Array<{ message: string }> };
    };
  },
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success || !parsed.data)
    invalidInput(parsed.error?.issues[0]?.message ?? "Invalid authorization input");
  return parsed.data;
}

async function requireManager(
  db: AuthorizationDb,
  input: AuthorizationActor & { organizationId: string },
): Promise<AuthorizationSubject> {
  const subject = await resolveAuthorizationContext(db, {
    userId: input.userId,
    workspaceId: input.spaceId,
    organizationId: input.organizationId,
  });
  if (!subject)
    throw new AuthorizationManagementError("FORBIDDEN", "You cannot manage organization access");
  const decision = evaluateAuthorization(subject, {
    action: "organization:members:manage",
    resource: {
      type: "organization",
      id: input.organizationId,
      organizationId: input.organizationId,
    },
  });
  if (!decision.allowed)
    throw new AuthorizationManagementError("FORBIDDEN", "You cannot manage organization access");
  return subject;
}

async function policyVersion(
  db: Pick<Prisma.TransactionClient, "authorizationPolicyState">,
  subject: AuthorizationSubject,
): Promise<number> {
  const state = await db.authorizationPolicyState.findUnique({
    where: { organizationId: subject.organizationId },
    select: { version: true },
  });
  return state?.version ?? subject.policyVersion;
}

function roleDto(row: RoleRow): AuthorizationRole {
  return {
    id: row.id,
    organizationId: row.organizationId,
    key: row.key,
    name: row.name,
    kind: row.kind === "system" ? "system" : "custom",
    permissions: row.permissions.map((permission) => ({
      key: permission.permissionKey,
      scope: permission.scope,
    })) as AuthorizationRole["permissions"],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function departmentDto(row: DepartmentRow): AuthorizationDepartment {
  return {
    id: row.id,
    organizationId: row.organizationId,
    parentId: row.parentId,
    name: row.name,
    memberCount: row._count.members,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function memberDto(row: MemberRow): AuthorizationMember {
  return {
    memberId: row.id,
    userId: row.userId,
    name: row.user.name,
    email: row.user.email,
    roleIds: row.authorizationRoles.map((entry) => entry.roleId),
    departmentIds: row.authorizationDepartments.map((entry) => entry.departmentId),
  };
}

const roleInclude = { permissions: true } as const;
const departmentInclude = { _count: { select: { members: true } } } as const;
const memberInclude = {
  user: { select: { name: true, email: true } },
  authorizationRoles: { select: { roleId: true } },
  authorizationDepartments: { select: { departmentId: true } },
} as const;

async function readRole(
  db: Pick<Prisma.TransactionClient, "authorizationRole">,
  organizationId: string,
  id: string,
): Promise<RoleRow> {
  const role = await db.authorizationRole.findFirst({
    where: { id, organizationId },
    include: roleInclude,
  });
  if (!role) throw new AuthorizationManagementError("NOT_FOUND", "Role not found");
  return role;
}

async function requireCustomRole(
  db: Pick<Prisma.TransactionClient, "authorizationRole">,
  organizationId: string,
  id: string,
): Promise<RoleRow> {
  const role = await readRole(db, organizationId, id);
  if (role.kind !== "custom")
    throw new AuthorizationManagementError("BAD_REQUEST", "System roles cannot be changed");
  return role;
}

async function readDepartment(
  db: Pick<Prisma.TransactionClient, "authorizationDepartment">,
  organizationId: string,
  id: string,
): Promise<DepartmentRow> {
  const department = await db.authorizationDepartment.findFirst({
    where: { id, organizationId },
    include: departmentInclude,
  });
  if (!department) throw new AuthorizationManagementError("NOT_FOUND", "Department not found");
  return department;
}

async function requireMember(
  db: Pick<Prisma.TransactionClient, "member">,
  organizationId: string,
  id: string,
) {
  const member = await db.member.findFirst({
    where: { id, organizationId },
    select: { id: true },
  });
  if (!member) throw new AuthorizationManagementError("NOT_FOUND", "Member not found");
}

async function readMember(
  db: Pick<Prisma.TransactionClient, "member">,
  organizationId: string,
  id: string,
): Promise<MemberRow> {
  const member = await db.member.findFirst({
    where: { id, organizationId },
    include: memberInclude,
  });
  if (!member) throw new AuthorizationManagementError("NOT_FOUND", "Member not found");
  return member;
}

async function requireDepartmentParent(
  db: Pick<Prisma.TransactionClient, "authorizationDepartment">,
  organizationId: string,
  parentId: string | null | undefined,
) {
  if (!parentId) return;
  const parent = await db.authorizationDepartment.findUnique({
    where: { id_organizationId: { id: parentId, organizationId } },
    select: { id: true },
  });
  if (!parent) throw new AuthorizationManagementError("NOT_FOUND", "Department not found");
}

async function requireNoDepartmentCycle(
  db: Pick<Prisma.TransactionClient, "authorizationDepartment">,
  organizationId: string,
  id: string,
  parentId: string | null,
) {
  if (!parentId) return;
  const visited = new Set<string>();
  let cursor: string | null = parentId;
  while (cursor) {
    if (cursor === id)
      throw new AuthorizationManagementError("CONFLICT", "A department move cannot create a cycle");
    if (visited.has(cursor))
      throw new AuthorizationManagementError("CONFLICT", "The department tree contains a cycle");
    visited.add(cursor);
    const department: { parentId: string | null } | null =
      await db.authorizationDepartment.findUnique({
        where: { id_organizationId: { id: cursor, organizationId } },
        select: { parentId: true },
      });
    if (!department) throw new AuthorizationManagementError("NOT_FOUND", "Department not found");
    cursor = department.parentId;
  }
}

export async function listAuthorizationRoles(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string },
): Promise<AuthorizationRole[]> {
  await requireManager(prisma, input);
  const roles = await prisma.authorizationRole.findMany({
    where: { organizationId: input.organizationId },
    include: roleInclude,
    orderBy: [{ kind: "desc" }, { name: "asc" }],
  });
  return roles.map(roleDto);
}

export async function createAuthorizationRole(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & CreateAuthorizationRoleInput,
): Promise<AuthorizationChange<AuthorizationRole>> {
  const parsed = parseInput(CreateAuthorizationRoleInputSchema, {
    key: input.key,
    name: input.name,
    permissions: input.permissions,
  });
  return withTransactionRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const subject = await requireManager(tx, input);
        const created = await tx.authorizationRole.create({
          data: {
            organizationId: input.organizationId,
            key: parsed.key,
            name: parsed.name,
            kind: "custom",
          },
          select: { id: true },
        });
        if (parsed.permissions.length)
          await tx.authorizationRolePermission.createMany({
            data: parsed.permissions.map((permission) => ({
              roleId: created.id,
              permissionKey: permission.key,
              scope: permission.scope,
            })),
          });
        const role = await readRole(tx, input.organizationId, created.id);
        return { value: roleDto(role), policyVersion: await policyVersion(tx, subject) };
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AuthorizationManagementError("CONFLICT", "A role with this key already exists");
      throw error;
    }
  });
}

export async function updateAuthorizationRole(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & UpdateAuthorizationRoleInput,
): Promise<AuthorizationChange<AuthorizationRole>> {
  const parsed = parseInput(UpdateAuthorizationRoleInputSchema, {
    id: input.id,
    name: input.name,
    permissions: input.permissions,
  });
  return withTransactionRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const subject = await requireManager(tx, input);
        await requireCustomRole(tx, input.organizationId, parsed.id);
        await tx.authorizationRole.update({
          where: { id: parsed.id },
          data: { name: parsed.name },
        });
        if (parsed.permissions) {
          await tx.authorizationRolePermission.deleteMany({ where: { roleId: parsed.id } });
          if (parsed.permissions.length)
            await tx.authorizationRolePermission.createMany({
              data: parsed.permissions.map((permission) => ({
                roleId: parsed.id,
                permissionKey: permission.key,
                scope: permission.scope,
              })),
            });
        }
        const role = await readRole(tx, input.organizationId, parsed.id);
        return { value: roleDto(role), policyVersion: await policyVersion(tx, subject) };
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AuthorizationManagementError("CONFLICT", "A role with this key already exists");
      throw error;
    }
  });
}

export async function deleteAuthorizationRole(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string; id: string },
): Promise<AuthorizationChange<{ ok: true }>> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const subject = await requireManager(tx, input);
      await requireCustomRole(tx, input.organizationId, input.id);
      await tx.authorizationRole.delete({ where: { id: input.id } });
      return { value: { ok: true as const }, policyVersion: await policyVersion(tx, subject) };
    }),
  );
}

export async function listAuthorizationDepartments(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string },
): Promise<AuthorizationDepartment[]> {
  await requireManager(prisma, input);
  const departments = await prisma.authorizationDepartment.findMany({
    where: { organizationId: input.organizationId },
    include: departmentInclude,
    orderBy: [{ name: "asc" }],
  });
  return departments.map(departmentDto);
}

export async function createAuthorizationDepartment(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & CreateAuthorizationDepartmentInput,
): Promise<AuthorizationChange<AuthorizationDepartment>> {
  const parsed = parseInput(CreateAuthorizationDepartmentInputSchema, {
    name: input.name,
    parentId: input.parentId,
  });
  return withTransactionRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const subject = await requireManager(tx, input);
        await requireDepartmentParent(tx, input.organizationId, parsed.parentId);
        const created = await tx.authorizationDepartment.create({
          data: {
            organizationId: input.organizationId,
            name: parsed.name,
            parentId: parsed.parentId ?? null,
          },
          select: { id: true },
        });
        const department = await readDepartment(tx, input.organizationId, created.id);
        return {
          value: departmentDto(department),
          policyVersion: await policyVersion(tx, subject),
        };
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AuthorizationManagementError(
          "CONFLICT",
          "A department with this name already exists",
        );
      throw error;
    }
  });
}

export async function updateAuthorizationDepartment(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & UpdateAuthorizationDepartmentInput,
): Promise<AuthorizationChange<AuthorizationDepartment>> {
  const parsed = parseInput(UpdateAuthorizationDepartmentInputSchema, {
    id: input.id,
    name: input.name,
    parentId: input.parentId,
  });
  return withTransactionRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const subject = await requireManager(tx, input);
        const current = await readDepartment(tx, input.organizationId, parsed.id);
        if (parsed.parentId !== undefined) {
          await requireDepartmentParent(tx, input.organizationId, parsed.parentId);
          await requireNoDepartmentCycle(
            tx,
            input.organizationId,
            parsed.id,
            parsed.parentId ?? null,
          );
        }
        await tx.authorizationDepartment.update({
          where: { id: parsed.id },
          data: { name: parsed.name, parentId: parsed.parentId },
        });
        const department = await readDepartment(tx, input.organizationId, current.id);
        return {
          value: departmentDto(department),
          policyVersion: await policyVersion(tx, subject),
        };
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AuthorizationManagementError(
          "CONFLICT",
          "A department with this name already exists",
        );
      throw error;
    }
  });
}

export async function deleteAuthorizationDepartment(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string; id: string },
): Promise<AuthorizationChange<{ ok: true }>> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const subject = await requireManager(tx, input);
      const department = await readDepartment(tx, input.organizationId, input.id);
      if (department._count.members)
        throw new AuthorizationManagementError(
          "CONFLICT",
          "Remove the department's members before deleting it",
        );
      const child = await tx.authorizationDepartment.findFirst({
        where: { organizationId: input.organizationId, parentId: input.id },
        select: { id: true },
      });
      if (child)
        throw new AuthorizationManagementError(
          "CONFLICT",
          "A department with children cannot be deleted",
        );
      await tx.authorizationDepartment.delete({ where: { id: input.id } });
      return { value: { ok: true as const }, policyVersion: await policyVersion(tx, subject) };
    }),
  );
}

export async function listAuthorizationMembers(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string },
): Promise<AuthorizationMember[]> {
  await requireManager(prisma, input);
  const members = await prisma.member.findMany({
    where: { organizationId: input.organizationId, role: { not: "guest" } },
    include: memberInclude,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return members.map(memberDto);
}

export async function assignMemberAuthorizationRole(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & AssignAuthorizationRoleInput,
): Promise<AuthorizationChange<AuthorizationMember>> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const subject = await requireManager(tx, input);
      await requireMember(tx, input.organizationId, input.memberId);
      const role = await readRole(tx, input.organizationId, input.roleId);
      if (role.kind !== "custom")
        throw new AuthorizationManagementError("BAD_REQUEST", "Only a custom role can be assigned");
      await tx.authorizationMemberRole.createMany({
        data: [
          { memberId: input.memberId, roleId: input.roleId, organizationId: input.organizationId },
        ],
        skipDuplicates: true,
      });
      const member = await readMember(tx, input.organizationId, input.memberId);
      return { value: memberDto(member), policyVersion: await policyVersion(tx, subject) };
    }),
  );
}

export async function unassignMemberAuthorizationRole(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & AssignAuthorizationRoleInput,
): Promise<AuthorizationChange<AuthorizationMember>> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const subject = await requireManager(tx, input);
      await requireMember(tx, input.organizationId, input.memberId);
      await readRole(tx, input.organizationId, input.roleId);
      await tx.authorizationMemberRole.deleteMany({
        where: {
          memberId: input.memberId,
          roleId: input.roleId,
          organizationId: input.organizationId,
        },
      });
      const member = await readMember(tx, input.organizationId, input.memberId);
      return { value: memberDto(member), policyVersion: await policyVersion(tx, subject) };
    }),
  );
}

export async function assignMemberAuthorizationDepartment(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & AssignAuthorizationDepartmentInput,
): Promise<AuthorizationChange<AuthorizationMember>> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const subject = await requireManager(tx, input);
      await requireMember(tx, input.organizationId, input.memberId);
      await readDepartment(tx, input.organizationId, input.departmentId);
      await tx.authorizationMemberDepartment.createMany({
        data: [
          {
            memberId: input.memberId,
            departmentId: input.departmentId,
            organizationId: input.organizationId,
          },
        ],
        skipDuplicates: true,
      });
      const member = await readMember(tx, input.organizationId, input.memberId);
      return { value: memberDto(member), policyVersion: await policyVersion(tx, subject) };
    }),
  );
}

export async function unassignMemberAuthorizationDepartment(
  prisma: PrismaClient,
  input: AuthorizationActor & { organizationId: string } & AssignAuthorizationDepartmentInput,
): Promise<AuthorizationChange<AuthorizationMember>> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const subject = await requireManager(tx, input);
      await requireMember(tx, input.organizationId, input.memberId);
      await readDepartment(tx, input.organizationId, input.departmentId);
      await tx.authorizationMemberDepartment.deleteMany({
        where: {
          memberId: input.memberId,
          departmentId: input.departmentId,
          organizationId: input.organizationId,
        },
      });
      const member = await readMember(tx, input.organizationId, input.memberId);
      return { value: memberDto(member), policyVersion: await policyVersion(tx, subject) };
    }),
  );
}

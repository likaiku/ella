import type { Actor } from "@ella/contracts";
import type { AuthorizationChange } from "@ella/db";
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
  recordAuditEvent,
  runAsSystem,
  unassignMemberAuthorizationDepartment,
  unassignMemberAuthorizationRole,
  updateAuthorizationDepartment,
  updateAuthorizationRole,
} from "@ella/db";
import type { RouterContext } from "./context.js";

type AuthorizationContext = {
  actor: Actor;
};

function actorInput(
  context: AuthorizationContext,
  input: { organizationId: string },
): { userId: string; spaceId: string; organizationId: string } {
  return {
    userId: context.actor.userId,
    spaceId: context.actor.spaceId,
    organizationId: input.organizationId,
  };
}

function managementInput<T extends { organizationId: string }>(
  context: AuthorizationContext,
  input: T,
): T & { userId: string; spaceId: string } {
  return { ...input, ...actorInput(context, input) };
}

async function manageAuthorization<T>(
  deps: RouterContext["deps"],
  context: AuthorizationContext,
  input: { organizationId: string },
  action: string,
  target:
    | { type: string; id: string; label?: string | null }
    | ((value: T) => { type: string; id: string; label?: string | null }),
  change: () => Promise<AuthorizationChange<T>>,
): Promise<T> {
  return runAsSystem("manage organization authorization", async () => {
    const changed = await change();
    await recordAuditEvent({
      action,
      actor: { type: "user", id: context.actor.userId },
      organizationId: input.organizationId,
      target: typeof target === "function" ? target(changed.value) : target,
      metadata: { authorizationPolicyVersion: changed.policyVersion },
    });
    void deps.events?.publishOrganizationChange?.(input.organizationId);
    return changed.value;
  });
}

export function organizationAuthorizationRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    authorization: {
      roles: {
        list: authed.organizations.authorization.roles.list.handler(({ context, input }) =>
          runAsSystem("list organization roles for an access manager", () =>
            listAuthorizationRoles(ctx.deps.prisma, actorInput(context, input)),
          ),
        ),
        create: authed.organizations.authorization.roles.create.handler(({ context, input }) =>
          manageAuthorization(
            deps,
            context,
            input,
            "authorization.role.created",
            (role) => ({ type: "role", id: role.id, label: role.name }),
            () => createAuthorizationRole(ctx.deps.prisma, managementInput(context, input)),
          ),
        ),
        update: authed.organizations.authorization.roles.update.handler(({ context, input }) =>
          manageAuthorization(
            deps,
            context,
            input,
            "authorization.role.updated",
            (role) => ({ type: "role", id: role.id, label: role.name }),
            () => updateAuthorizationRole(ctx.deps.prisma, managementInput(context, input)),
          ),
        ),
        remove: authed.organizations.authorization.roles.remove.handler(({ context, input }) =>
          manageAuthorization(
            deps,
            context,
            input,
            "authorization.role.deleted",
            { type: "role", id: input.id },
            () => deleteAuthorizationRole(ctx.deps.prisma, managementInput(context, input)),
          ),
        ),
      },
      departments: {
        list: authed.organizations.authorization.departments.list.handler(({ context, input }) =>
          runAsSystem("list organization departments for an access manager", () =>
            listAuthorizationDepartments(ctx.deps.prisma, actorInput(context, input)),
          ),
        ),
        create: authed.organizations.authorization.departments.create.handler(
          ({ context, input }) =>
            manageAuthorization(
              deps,
              context,
              input,
              "authorization.department.created",
              (department) => ({
                type: "department",
                id: department.id,
                label: department.name,
              }),
              () => createAuthorizationDepartment(ctx.deps.prisma, managementInput(context, input)),
            ),
        ),
        update: authed.organizations.authorization.departments.update.handler(
          ({ context, input }) =>
            manageAuthorization(
              deps,
              context,
              input,
              "authorization.department.updated",
              (department) => ({
                type: "department",
                id: department.id,
                label: department.name,
              }),
              () => updateAuthorizationDepartment(ctx.deps.prisma, managementInput(context, input)),
            ),
        ),
        remove: authed.organizations.authorization.departments.remove.handler(
          ({ context, input }) =>
            manageAuthorization(
              deps,
              context,
              input,
              "authorization.department.deleted",
              { type: "department", id: input.id },
              () => deleteAuthorizationDepartment(ctx.deps.prisma, managementInput(context, input)),
            ),
        ),
      },
      members: {
        list: authed.organizations.authorization.members.list.handler(({ context, input }) =>
          runAsSystem("list organization members for an access manager", () =>
            listAuthorizationMembers(ctx.deps.prisma, actorInput(context, input)),
          ),
        ),
        assignRole: authed.organizations.authorization.members.assignRole.handler(
          ({ context, input }) =>
            manageAuthorization(
              deps,
              context,
              input,
              "authorization.member.role_assigned",
              { type: "member", id: input.memberId },
              () => assignMemberAuthorizationRole(ctx.deps.prisma, managementInput(context, input)),
            ),
        ),
        unassignRole: authed.organizations.authorization.members.unassignRole.handler(
          ({ context, input }) =>
            manageAuthorization(
              deps,
              context,
              input,
              "authorization.member.role_unassigned",
              { type: "member", id: input.memberId },
              () =>
                unassignMemberAuthorizationRole(ctx.deps.prisma, managementInput(context, input)),
            ),
        ),
        assignDepartment: authed.organizations.authorization.members.assignDepartment.handler(
          ({ context, input }) =>
            manageAuthorization(
              deps,
              context,
              input,
              "authorization.member.department_assigned",
              { type: "member", id: input.memberId },
              () =>
                assignMemberAuthorizationDepartment(
                  ctx.deps.prisma,
                  managementInput(context, input),
                ),
            ),
        ),
        unassignDepartment: authed.organizations.authorization.members.unassignDepartment.handler(
          ({ context, input }) =>
            manageAuthorization(
              deps,
              context,
              input,
              "authorization.member.department_unassigned",
              { type: "member", id: input.memberId },
              () =>
                unassignMemberAuthorizationDepartment(
                  ctx.deps.prisma,
                  managementInput(context, input),
                ),
            ),
        ),
      },
    },
  };
}

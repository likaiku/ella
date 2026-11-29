import { ClientError } from "@ella/core";
import {
  createOrganizationIntegration,
  createOrganizationIntegrationGrant,
  disableOrganizationIntegration,
  listOrganizationIntegrationGrants,
  listOrganizationIntegrations,
  removeOrganizationIntegration,
  removeOrganizationIntegrationGrant,
  simulateOrganizationIntegrationGrant,
  updateOrganizationIntegration,
  updateOrganizationIntegrationGrant,
} from "@ella/db";
import {
  beginEnterpriseCredential,
  completeEnterpriseCredential,
  listEnterpriseCredentials,
  revokeEnterpriseCredential,
  rotateEnterpriseCredential,
} from "../integrations/organization-integration-credentials.js";
import type { RouterContext } from "./context.js";

export function organizationIntegrationRoutes(ctx: RouterContext) {
  const { authed, deps } = ctx;

  function actor(
    context: {
      actor: { userId: string; spaceId: string };
      workspace?: { organizationId: string } | null;
    },
    organizationId: string,
  ) {
    if (!context.workspace || context.workspace.organizationId !== organizationId)
      throw new ClientError("FORBIDDEN", "You cannot manage this organization");
    return {
      userId: context.actor.userId,
      spaceId: context.actor.spaceId,
      organizationId,
    };
  }

  return {
    integrations: {
      list: authed.organizations.integrations.list.handler(({ context, input }) =>
        listOrganizationIntegrations(ctx.deps.prisma, actor(context, input.organizationId)),
      ),
      create: authed.organizations.integrations.create.handler(({ context, input }) =>
        createOrganizationIntegration(ctx.deps.prisma, actor(context, input.organizationId), input),
      ),
      update: authed.organizations.integrations.update.handler(({ context, input }) =>
        updateOrganizationIntegration(ctx.deps.prisma, actor(context, input.organizationId), input),
      ),
      disable: authed.organizations.integrations.disable.handler(({ context, input }) =>
        disableOrganizationIntegration(
          ctx.deps.prisma,
          actor(context, input.organizationId),
          input.id,
        ),
      ),
      remove: authed.organizations.integrations.remove.handler(async ({ context, input }) => {
        await removeOrganizationIntegration(
          ctx.deps.prisma,
          actor(context, input.organizationId),
          input.id,
        );
        return { ok: true as const };
      }),
      credentials: {
        begin: authed.organizations.integrations.credentials.begin.handler(({ context, input }) =>
          beginEnterpriseCredential(ctx.deps, actor(context, input.organizationId), input),
        ),
        complete: authed.organizations.integrations.credentials.complete.handler(
          ({ context, input }) =>
            completeEnterpriseCredential(ctx.deps, actor(context, input.organizationId), input),
        ),
        rotate: authed.organizations.integrations.credentials.rotate.handler(({ context, input }) =>
          rotateEnterpriseCredential(ctx.deps, actor(context, input.organizationId), input),
        ),
        revoke: authed.organizations.integrations.credentials.revoke.handler(({ context, input }) =>
          revokeEnterpriseCredential(ctx.deps, actor(context, input.organizationId), input),
        ),
        status: authed.organizations.integrations.credentials.status.handler(({ context, input }) =>
          listEnterpriseCredentials(ctx.deps, actor(context, input.organizationId), input),
        ),
      },
      grants: {
        list: authed.organizations.integrations.grants.list.handler(({ context, input }) =>
          listOrganizationIntegrationGrants(
            ctx.deps.prisma,
            actor(context, input.organizationId),
            input,
          ),
        ),
        create: authed.organizations.integrations.grants.create.handler(
          async ({ context, input }) => {
            const grant = await createOrganizationIntegrationGrant(
              ctx.deps.prisma,
              actor(context, input.organizationId),
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            return grant;
          },
        ),
        update: authed.organizations.integrations.grants.update.handler(
          async ({ context, input }) => {
            const grant = await updateOrganizationIntegrationGrant(
              ctx.deps.prisma,
              actor(context, input.organizationId),
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            return grant;
          },
        ),
        remove: authed.organizations.integrations.grants.remove.handler(
          async ({ context, input }) => {
            await removeOrganizationIntegrationGrant(
              ctx.deps.prisma,
              actor(context, input.organizationId),
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            return { ok: true as const };
          },
        ),
        simulate: authed.organizations.integrations.grants.simulate.handler(({ context, input }) =>
          simulateOrganizationIntegrationGrant(
            ctx.deps.prisma,
            actor(context, input.organizationId),
            input,
          ),
        ),
      },
    },
  };
}

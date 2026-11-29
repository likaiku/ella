import { ClientError } from "@ella/core";
import {
  createOrganizationIntegration,
  disableOrganizationIntegration,
  listOrganizationIntegrations,
  removeOrganizationIntegration,
  updateOrganizationIntegration,
} from "@ella/db";
import type { RouterContext } from "./context.js";

export function organizationIntegrationRoutes(ctx: RouterContext) {
  const { authed } = ctx;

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
    },
  };
}

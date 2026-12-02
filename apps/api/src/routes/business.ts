import { ClientError, evaluateAuthorization } from "@ella/core";
import { businessMetrics, submitTicketSatisfaction, ticketSatisfaction } from "@ella/db";
import type { RouterContext } from "./context.js";

/** Read-only aggregates for the signed-in space. The call does not accept a space id. */
export function businessRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    business: {
      satisfaction: {
        get: authed.business.satisfaction.get.handler(({ context, input }) =>
          ticketSatisfaction(deps.prisma, context.actor, input.subjectId),
        ),
        submit: authed.business.satisfaction.submit.handler(({ context, input }) =>
          submitTicketSatisfaction(deps.prisma, context.actor, input),
        ),
      },
      metrics: authed.business.metrics.handler(({ context: { actor, workspace } }) => {
        if (
          !workspace ||
          !evaluateAuthorization(
            {
              ...workspace,
              userId: actor.userId,
              spaceId: workspace.workspaceId,
              permissions: workspace.effectivePermissions,
            },
            {
              action: "space:manage",
              resource: {
                type: "space",
                spaceId: actor.spaceId,
                organizationId: workspace.organizationId,
              },
            },
          ).allowed
        ) {
          throw new ClientError(
            "FORBIDDEN",
            "Space management permission is required to read business metrics",
          );
        }
        return businessMetrics(deps.prisma, actor);
      }),
    },
  };
}

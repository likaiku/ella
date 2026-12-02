import { organizationMemberOffboardingInventory, runAsSystem } from "@ella/db";
import type { RouterContext } from "./context.js";

/** Read-only. Membership removal and account deactivation stay on their existing procedures. */
export function organizationMemberOffboardingRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    offboarding: authed.organizations.members.offboarding.handler(({ context, input }) =>
      runAsSystem("list a member's resources in an organization", () =>
        organizationMemberOffboardingInventory(deps.prisma, {
          organizationId: input.organizationId,
          userId: context.actor.userId,
          memberUserId: input.userId,
        }),
      ),
    ),
  };
}

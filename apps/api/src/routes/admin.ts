import type { AdminOverview } from "@ella/contracts";
import { requireAdmin } from "../auth/admins.js";
import {
  createDeploymentPlugin,
  listDeploymentPlugins,
  pluginSettings,
  removeDeploymentPlugin,
  updateDeploymentPlugin,
  updatePluginSettings,
} from "../deployment-plugins.js";
import type { RouterContext } from "./context.js";

/** Admins only: the deployment's plugin marketplace and its own plugin listings. */
export function adminRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const requireAdminActor = (userId: string) => requireAdmin(deps, userId);
  return {
    admin: {
      overview: authed.admin.overview.handler(async ({ context }): Promise<AdminOverview> => {
        await requireAdminActor(context.actor.userId);
        const [pending, approved, plugins, enabled, settings] = await Promise.all([
          deps.prisma.pluginSubmission.count({ where: { status: "pending" } }),
          deps.prisma.pluginSubmission.count({ where: { status: "approved" } }),
          deps.prisma.deploymentPlugin.count(),
          deps.prisma.deploymentPlugin.count({ where: { enabled: true } }),
          pluginSettings(deps.prisma),
        ]);
        return {
          pendingSubmissions: pending,
          approvedSubmissions: approved,
          deploymentPlugins: plugins,
          enabledDeploymentPlugins: enabled,
          settings,
        };
      }),
      settings: {
        get: authed.admin.settings.get.handler(async ({ context }) => {
          await requireAdminActor(context.actor.userId);
          return pluginSettings(deps.prisma);
        }),
        update: authed.admin.settings.update.handler(async ({ context, input }) => {
          await requireAdminActor(context.actor.userId);
          return updatePluginSettings(deps.prisma, input);
        }),
      },
      plugins: {
        list: authed.admin.plugins.list.handler(async ({ context }) => {
          await requireAdminActor(context.actor.userId);
          return listDeploymentPlugins(deps.prisma);
        }),
        create: authed.admin.plugins.create.handler(async ({ context, input }) => {
          await requireAdminActor(context.actor.userId);
          return createDeploymentPlugin(deps.prisma, input);
        }),
        update: authed.admin.plugins.update.handler(async ({ context, input }) => {
          await requireAdminActor(context.actor.userId);
          return updateDeploymentPlugin(deps.prisma, input.id, input.plugin);
        }),
        remove: authed.admin.plugins.remove.handler(async ({ context, input }) => {
          await requireAdminActor(context.actor.userId);
          await removeDeploymentPlugin(deps.prisma, input.id);
          return { ok: true as const };
        }),
      },
    },
  };
}

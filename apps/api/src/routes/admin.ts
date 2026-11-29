import {
  auditForwardingStatus,
  auditLogConfig,
  cancelComputerRunWork,
  screenLeaseIdForRun,
  sendAuditTestEvent,
  toComputerRef,
} from "@ella/adapters";
import type { AdminAccess, AdminOverview, AdminPermission } from "@ella/contracts";
import { ADMIN_PERMISSIONS } from "@ella/contracts";
import { ClientError } from "@ella/core";
import {
  adminDashboard,
  cancelAdminRun,
  expireComputerExecutionLeases,
  getAdminOrganization,
  getAdminUser,
  grantAdmin,
  listAdminDevices,
  listAdminGrants,
  listAdminModelProviders,
  listAdminOrganizations,
  listAdminRuns,
  listAdminUsers,
  listPlatformAuditEvents,
  recordAuditEvent,
  revokeAdmin,
  revokeAdminDevice,
} from "@ella/db";
import { bestEffort } from "@ella/logging";
import { requireAdmin, requireAdminPermission } from "../auth/admins.js";
import {
  createDeploymentPlugin,
  listDeploymentPlugins,
  pluginSettings,
  removeDeploymentPlugin,
  updateDeploymentPlugin,
  updatePluginSettings,
} from "../deployment-plugins.js";
import type { RouterContext } from "./context.js";

/** Admins only: deployment administration, with platform data kept out of tenant reads. */
export function adminRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const audit = async (
    actorId: string,
    action: string,
    outcome: "success" | "failure" | "denied",
    target: { type: string; id?: string | null },
    metadata: Record<string, string | number | boolean | null | undefined> = {},
  ) => {
    await bestEffort(
      `audit ${action}`,
      recordAuditEvent({
        action,
        actor: { type: "user", id: actorId },
        scope: "platform",
        target,
        outcome,
        metadata,
      }),
    );
  };
  const authorize = async (
    userId: string,
    permission: AdminPermission | null,
    action: string,
    target: { type: string; id?: string | null },
    superAdmin = false,
    metadata: Record<string, string | number | boolean | null | undefined> = {},
  ): Promise<AdminAccess> => {
    try {
      const access = permission
        ? await requireAdminPermission(deps, userId, permission)
        : await requireAdmin(deps, userId);
      if (superAdmin && access.role !== "super_admin")
        throw new ClientError("FORBIDDEN", "Super administrator access required");
      return access;
    } catch (error) {
      if (error instanceof ClientError && error.kind === "FORBIDDEN")
        await audit(userId, action, "denied", target, { permission, ...metadata });
      throw error;
    }
  };
  const sensitive = async <T>(
    userId: string,
    permission: AdminPermission,
    action: string,
    target: { type: string; id?: string | null },
    work: (access: AdminAccess) => Promise<T>,
    superAdmin = false,
    metadata: Record<string, string | number | boolean | null | undefined> = {},
    successMetadata?: (result: T) => Record<string, string | number | boolean | null | undefined>,
  ): Promise<T> => {
    const access = await authorize(userId, permission, action, target, superAdmin, metadata);
    try {
      const result = await work(access);
      await audit(userId, action, "success", target, {
        permission,
        ...metadata,
        ...successMetadata?.(result),
      });
      return result;
    } catch (error) {
      await audit(
        userId,
        action,
        error instanceof ClientError && error.kind === "FORBIDDEN" ? "denied" : "failure",
        target,
        { permission, ...metadata },
      );
      throw error;
    }
  };
  const finishCancellation = async (result: Awaited<ReturnType<typeof cancelAdminRun>>) => {
    const runs = new Map((result.runs ?? []).map((run) => [run.id, run]));
    const computerById = new Map(result.computers.map((computer) => [computer.id, computer]));
    await Promise.all(
      result.leases.map(async (lease) => {
        const computer = computerById.get(lease.computerId);
        const run = runs.get(lease.runId);
        if (!computer?.providerRef || !run) return;
        const ref = toComputerRef(computer);
        const context = {
          operationId: "admin-cancel",
          traceId: "admin-cancel",
          spaceId: run.spaceId,
          userId: run.userId,
          botId: lease.botId,
          runId: lease.runId,
          screenLeaseId: screenLeaseIdForRun(lease, lease.runId),
          cancelRunWork: true,
          signal: new AbortController().signal,
        };
        await bestEffort(
          "stop cancelled platform computer work",
          cancelComputerRunWork(deps.sandbox, ref, computer.id, lease.runId, context),
        );
        await bestEffort(
          "release cancelled platform screen",
          deps.sandbox.releaseScreen?.(ref, context),
        );
      }),
    );
    await bestEffort(
      "expire cancelled platform computer leases",
      expireComputerExecutionLeases(deps.prisma, { runId: { in: result.runIds } }),
    );
    for (const spaceId of new Set(result.spaceIds))
      await bestEffort(
        "publish cancelled platform run",
        deps.events.publishSpaceChange?.(spaceId, "runs"),
      );
  };
  return {
    admin: {
      access: authed.admin.access.handler(async ({ context }) =>
        authorize(context.actor.userId, null, "admin.access", { type: "platform" }),
      ),
      dashboard: authed.admin.dashboard.handler(async ({ context, input }) => {
        const access = await authorize(
          context.actor.userId,
          ADMIN_PERMISSIONS.DASHBOARD_READ,
          "admin.dashboard",
          { type: "platform" },
        );
        const from = new Date(input.from);
        const to = new Date(input.to);
        if (from.getTime() >= to.getTime())
          throw new ClientError("BAD_REQUEST", "Dashboard range must end after it starts");
        const includeAudit = access.permissions.includes(ADMIN_PERMISSIONS.AUDIT_READ);
        const dashboard = await adminDashboard(deps.prisma, { from, to, includeAudit });
        return includeAudit ? dashboard : { ...dashboard, recentActivity: [] };
      }),
      users: {
        list: authed.admin.users.list.handler(async ({ context, input }) => {
          await authorize(context.actor.userId, ADMIN_PERMISSIONS.USERS_READ, "admin.users.list", {
            type: "platform",
          });
          return listAdminUsers(deps.prisma, input);
        }),
        get: authed.admin.users.get.handler(async ({ context, input }) => {
          await authorize(context.actor.userId, ADMIN_PERMISSIONS.USERS_READ, "admin.users.get", {
            type: "user",
            id: input.id,
          });
          return getAdminUser(deps.prisma, input.id);
        }),
      },
      organizations: {
        list: authed.admin.organizations.list.handler(async ({ context, input }) => {
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.ORGANIZATIONS_READ,
            "admin.organizations.list",
            { type: "platform" },
          );
          return listAdminOrganizations(deps.prisma, input);
        }),
        get: authed.admin.organizations.get.handler(async ({ context, input }) => {
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.ORGANIZATIONS_READ,
            "admin.organizations.get",
            { type: "organization", id: input.id },
          );
          return getAdminOrganization(deps.prisma, input.id);
        }),
      },
      devices: {
        list: authed.admin.devices.list.handler(async ({ context, input }) => {
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.DEVICES_READ,
            "admin.devices.list",
            { type: "platform" },
          );
          return listAdminDevices(deps.prisma, input);
        }),
        revoke: authed.admin.devices.revoke.handler(async ({ context, input }) => {
          const result = await sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.DEVICES_REVOKE,
            "admin.device.revoked",
            { type: "device", id: input.id },
            async () => {
              const revoked = await revokeAdminDevice(deps.prisma, {
                id: input.id,
                actorId: context.actor.userId,
                reason: input.reason,
              });
              await bestEffort(
                "disconnect an administrator-revoked device",
                deps.userDevices?.disconnect(input.id),
              );
              return revoked;
            },
          );
          return result;
        }),
      },
      runs: {
        list: authed.admin.runs.list.handler(async ({ context, input }) => {
          await authorize(context.actor.userId, ADMIN_PERMISSIONS.RUNS_READ, "admin.runs.list", {
            type: "platform",
          });
          return listAdminRuns(deps.prisma, input);
        }),
        cancel: authed.admin.runs.cancel.handler(async ({ context, input }) => {
          const result = await sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.RUNS_CANCEL,
            "admin.run.cancel",
            { type: "run", id: input.id },
            () => cancelAdminRun(deps.prisma, { id: input.id }),
          );
          await finishCancellation(result);
          return { ok: true as const };
        }),
      },
      models: {
        list: authed.admin.models.list.handler(async ({ context }) => {
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.MODELS_READ,
            "admin.models.list",
            { type: "platform" },
          );
          return { items: await listAdminModelProviders(deps.prisma) };
        }),
      },
      audit: {
        list: authed.admin.audit.list.handler(async ({ context, input }) => {
          await authorize(context.actor.userId, ADMIN_PERMISSIONS.AUDIT_READ, "admin.audit.list", {
            type: "platform",
          });
          return listPlatformAuditEvents(deps.prisma, input);
        }),
        forwarding: authed.admin.audit.forwarding.handler(async ({ context }) => {
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.AUDIT_READ,
            "admin.audit.forwarding",
            { type: "platform" },
          );
          return auditForwardingStatus(deps.prisma, auditLogConfig());
        }),
        testForwarding: authed.admin.audit.testForwarding.handler(async ({ context }) =>
          sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.AUDIT_READ,
            "admin.audit.forwarding.test",
            { type: "platform" },
            async () => {
              const webhook = auditLogConfig().webhook;
              if (!webhook)
                throw new ClientError(
                  "BAD_REQUEST",
                  "Set AUDIT_LOG_WEBHOOK_URL on the server to forward the audit log",
                );
              const delivery = await sendAuditTestEvent(webhook);
              return delivery.ok
                ? { ok: true, status: null, error: null }
                : { ok: false, status: delivery.status ?? null, error: delivery.error };
            },
          ),
        ),
      },
      admins: {
        list: authed.admin.admins.list.handler(async ({ context }) => {
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.SETTINGS_MANAGE,
            "admin.admins.list",
            { type: "platform" },
            true,
          );
          return {
            items: await listAdminGrants(deps.prisma, {
              environmentEmails: deps.env.adminEmails ?? [],
            }),
          };
        }),
        grant: authed.admin.admins.grant.handler(async ({ context, input }) => {
          const target = { type: "user" };
          const requestedMetadata = {
            role: input.role,
            permissions: input.permissions.join(","),
            expiresAt: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
          };
          const access = await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.SETTINGS_MANAGE,
            "admin.grant",
            target,
            true,
            requestedMetadata,
          );
          try {
            const grant = await grantAdmin(deps.prisma, {
              actorId: context.actor.userId,
              actorRole: access.role,
              actorPermissions: access.permissions,
              email: input.email,
              role: input.role,
              permissions: input.permissions,
              expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
            });
            await audit(
              context.actor.userId,
              "admin.grant",
              "success",
              {
                type: "user",
                id: grant.userId,
              },
              {
                permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE,
                role: grant.role,
                permissions: grant.permissions.join(","),
                expiresAt: grant.expiresAt,
              },
            );
            return grant;
          } catch (error) {
            await audit(
              context.actor.userId,
              "admin.grant",
              error instanceof ClientError && error.kind === "FORBIDDEN" ? "denied" : "failure",
              target,
              {
                permission: ADMIN_PERMISSIONS.SETTINGS_MANAGE,
                ...requestedMetadata,
              },
            );
            throw error;
          }
        }),
        revoke: authed.admin.admins.revoke.handler(async ({ context, input }) =>
          sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.SETTINGS_MANAGE,
            "admin.grant.revoked",
            { type: "user", id: input.userId },
            () =>
              revokeAdmin(deps.prisma, {
                userId: input.userId,
                actorId: context.actor.userId,
                environmentEmails: deps.env.adminEmails ?? [],
              }),
            true,
          ),
        ),
      },
      overview: authed.admin.overview.handler(async ({ context }): Promise<AdminOverview> => {
        await authorize(context.actor.userId, ADMIN_PERMISSIONS.SETTINGS_MANAGE, "admin.overview", {
          type: "platform",
        });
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
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.SETTINGS_MANAGE,
            "admin.settings.get",
            { type: "platform" },
          );
          return pluginSettings(deps.prisma);
        }),
        update: authed.admin.settings.update.handler(async ({ context, input }) =>
          sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.SETTINGS_MANAGE,
            "admin.settings.update",
            { type: "platform" },
            () => updatePluginSettings(deps.prisma, input),
            false,
            input,
          ),
        ),
      },
      plugins: {
        list: authed.admin.plugins.list.handler(async ({ context }) => {
          await authorize(
            context.actor.userId,
            ADMIN_PERMISSIONS.PLUGINS_MANAGE,
            "admin.plugins.list",
            { type: "platform" },
          );
          return listDeploymentPlugins(deps.prisma);
        }),
        create: authed.admin.plugins.create.handler(async ({ context, input }) =>
          sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.PLUGINS_MANAGE,
            "admin.plugins.create",
            { type: "platform" },
            () => createDeploymentPlugin(deps.prisma, input),
            false,
            { enabled: input.enabled },
            (plugin) => ({ pluginId: plugin.id, pluginName: plugin.name }),
          ),
        ),
        update: authed.admin.plugins.update.handler(async ({ context, input }) =>
          sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.PLUGINS_MANAGE,
            "admin.plugins.update",
            { type: "plugin", id: input.id },
            () => updateDeploymentPlugin(deps.prisma, input.id, input.plugin),
            false,
            { pluginId: input.id, enabled: input.plugin.enabled },
            (plugin) => ({ pluginName: plugin.name }),
          ),
        ),
        remove: authed.admin.plugins.remove.handler(async ({ context, input }) => {
          await sensitive(
            context.actor.userId,
            ADMIN_PERMISSIONS.PLUGINS_MANAGE,
            "admin.plugins.remove",
            { type: "plugin", id: input.id },
            async () => {
              await removeDeploymentPlugin(deps.prisma, input.id);
              return { ok: true as const };
            },
            false,
            { pluginId: input.id },
          );
          return { ok: true as const };
        }),
      },
    },
  };
}

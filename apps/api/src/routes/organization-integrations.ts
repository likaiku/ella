import { recordMcpServerHealth } from "@ella/adapters";
import { ClientError } from "@ella/core";
import {
  assignOrganizationIntegrationMcpBot,
  configureOrganizationIntegrationMcpServer,
  createOrganizationIntegration,
  createOrganizationIntegrationGrant,
  disableOrganizationIntegration,
  getOrganizationIntegrationDetail,
  getOrganizationIntegrationHealth,
  listOrganizationIntegrationGrants,
  listOrganizationIntegrationHealth,
  listOrganizationIntegrationMcpServers,
  listOrganizationIntegrations,
  organizationIntegrationAudit,
  organizationIntegrationOverview,
  organizationIntegrationUsage,
  publishOrganizationIntegration,
  removeOrganizationIntegration,
  removeOrganizationIntegrationGrant,
  removeOrganizationIntegrationMcpServer,
  requireOrganizationIntegrationManager,
  simulateOrganizationIntegrationGrant,
  unassignOrganizationIntegrationMcpBot,
  updateOrganizationIntegration,
  updateOrganizationIntegrationGrant,
  updateOrganizationIntegrationMcpServer,
} from "@ella/db";
import { bestEffort } from "@ella/logging";
import { assertMcpRemoteEndpoint } from "../integrations/mcp-servers.js";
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

  const circuitEnabled = deps.env.mcpCircuitBreakerEnabled === true;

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

  /** The probe records its verdict before subscribers are told to re-read it. */
  async function probeOrganizationMcpServer(
    scoped: { userId: string; spaceId: string; organizationId: string },
    integrationId: string,
  ): Promise<void> {
    if (!deps.mcp) return;
    const server = await deps.prisma.mcpServer.findFirst({
      where: { integrationId, integration: { organizationId: scoped.organizationId } },
    });
    if (!server) return;
    const result = await bestEffort(
      "organization mcp probe",
      deps.mcp.probe(server, { spaceId: scoped.spaceId, userId: scoped.userId }),
    );
    if (result === undefined)
      await recordMcpServerHealth(
        deps.prisma,
        server.id,
        { status: "error", message: "Could not check this MCP server" },
        server.revision,
      );
    void deps.events?.publishOrganizationChange?.(scoped.organizationId);
  }

  return {
    integrations: {
      list: authed.organizations.integrations.list.handler(({ context, input }) =>
        listOrganizationIntegrations(ctx.deps.prisma, actor(context, input.organizationId)),
      ),
      get: authed.organizations.integrations.get.handler(({ context, input }) =>
        getOrganizationIntegrationDetail(
          ctx.deps.prisma,
          actor(context, input.organizationId),
          input,
          circuitEnabled,
        ),
      ),
      overview: authed.organizations.integrations.overview.handler(({ context, input }) =>
        organizationIntegrationOverview(
          ctx.deps.prisma,
          actor(context, input.organizationId),
          input,
        ),
      ),
      health: authed.organizations.integrations.health.handler(({ context, input }) =>
        listOrganizationIntegrationHealth(
          ctx.deps.prisma,
          actor(context, input.organizationId),
          input,
          circuitEnabled,
        ),
      ),
      usage: authed.organizations.integrations.usage.handler(({ context, input }) =>
        organizationIntegrationUsage(ctx.deps.prisma, actor(context, input.organizationId), input),
      ),
      audit: authed.organizations.integrations.audit.handler(({ context, input }) =>
        organizationIntegrationAudit(ctx.deps.prisma, actor(context, input.organizationId), input),
      ),
      /** Checks the shared server now; a failed check becomes health, not a failed request. */
      probe: authed.organizations.integrations.probe.handler(async ({ context, input }) => {
        const scoped = actor(context, input.organizationId);
        await requireOrganizationIntegrationManager(ctx.deps.prisma, scoped);
        await probeOrganizationMcpServer(scoped, input.integrationId);
        return getOrganizationIntegrationHealth(ctx.deps.prisma, scoped, input, circuitEnabled);
      }),
      publish: authed.organizations.integrations.publish.handler(async ({ context, input }) => {
        const published = await publishOrganizationIntegration(
          ctx.deps.prisma,
          actor(context, input.organizationId),
          input,
        );
        void deps.events?.publishOrganizationChange?.(input.organizationId);
        return published;
      }),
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
      mcpServers: {
        list: authed.organizations.integrations.mcpServers.list.handler(({ context, input }) =>
          listOrganizationIntegrationMcpServers(
            ctx.deps.prisma,
            actor(context, input.organizationId),
            circuitEnabled,
          ),
        ),
        configure: authed.organizations.integrations.mcpServers.configure.handler(
          async ({ context, input }) => {
            const scoped = actor(context, input.organizationId);
            await assertMcpRemoteEndpoint(input.endpoint, deps);
            const server = await configureOrganizationIntegrationMcpServer(
              ctx.deps.prisma,
              scoped,
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            void bestEffort(
              "check configured organization MCP server",
              probeOrganizationMcpServer(scoped, input.integrationId),
            );
            return server;
          },
        ),
        update: authed.organizations.integrations.mcpServers.update.handler(
          async ({ context, input }) => {
            const scoped = actor(context, input.organizationId);
            if (input.endpoint !== undefined) await assertMcpRemoteEndpoint(input.endpoint, deps);
            const server = await updateOrganizationIntegrationMcpServer(
              ctx.deps.prisma,
              scoped,
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            if (input.endpoint !== undefined)
              void bestEffort(
                "check updated organization MCP server",
                probeOrganizationMcpServer(scoped, input.integrationId),
              );
            return server;
          },
        ),
        remove: authed.organizations.integrations.mcpServers.remove.handler(
          async ({ context, input }) => {
            await removeOrganizationIntegrationMcpServer(
              ctx.deps.prisma,
              actor(context, input.organizationId),
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            return { ok: true as const };
          },
        ),
        assign: authed.organizations.integrations.mcpServers.assign.handler(
          async ({ context, input }) => {
            const assignment = await assignOrganizationIntegrationMcpBot(
              ctx.deps.prisma,
              actor(context, input.organizationId),
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            return assignment;
          },
        ),
        unassign: authed.organizations.integrations.mcpServers.unassign.handler(
          async ({ context, input }) => {
            await unassignOrganizationIntegrationMcpBot(
              ctx.deps.prisma,
              actor(context, input.organizationId),
              input,
            );
            void deps.events?.publishOrganizationChange?.(input.organizationId);
            return { ok: true as const };
          },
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

import type { Actor, BusinessBotSettings } from "@ella/contracts";
import { BOT_TEMPLATE_IMPORT_KEY_PREFIX } from "@ella/contracts";
import {
  businessCapabilityLabel,
  ClientError,
  evaluateAuthorization,
  findBotTemplate,
} from "@ella/core";
import type { WorkspaceContext } from "@ella/db";
import {
  businessMetrics,
  readBusinessApprovalModes,
  readBusinessProfileForBot,
  requireSpaceOwner,
  saveBusinessApprovalModes,
  saveBusinessProfileDraft,
  submitTicketSatisfaction,
  ticketSatisfaction,
} from "@ella/db";
import type { RouterContext } from "./context.js";

function canManageSpace(actor: Actor, workspace: WorkspaceContext | null | undefined): boolean {
  return Boolean(
    workspace &&
      evaluateAuthorization(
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
      ).allowed,
  );
}

/** Read-only aggregates for the signed-in space. The call does not accept a space id. */
export function businessRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;

  async function settingsFor(
    actor: Actor,
    workspace: WorkspaceContext | null | undefined,
    botId: string,
  ): Promise<BusinessBotSettings> {
    const bot = await deps.prisma.bot.findFirst({
      where: { id: botId, spaceId: actor.spaceId },
      select: { userId: true },
    });
    if (!bot) throw new ClientError("NOT_FOUND", "Bot not found");
    const [profile, approvalModes] = await Promise.all([
      readBusinessProfileForBot(deps.prisma, { spaceId: actor.spaceId, botId }),
      readBusinessApprovalModes(deps.prisma, actor.spaceId),
    ]);
    const imported = await deps.prisma.agentImport.findFirst({
      where: {
        spaceId: actor.spaceId,
        botId,
        source: "template",
        importKey: { startsWith: BOT_TEMPLATE_IMPORT_KEY_PREFIX },
      },
      select: { importKey: true },
      orderBy: { createdAt: "desc" },
    });
    const templateId = imported?.importKey?.slice(BOT_TEMPLATE_IMPORT_KEY_PREFIX.length);
    const business = templateId ? findBotTemplate(templateId)?.business : undefined;
    const canManage = canManageSpace(actor, workspace);
    return {
      profile,
      approvalModes,
      capabilities: (business?.capabilities ?? []).map(businessCapabilityLabel),
      unavailableActions: (business?.highRiskActions ?? []).map(businessCapabilityLabel),
      canEditProfile: bot.userId === actor.userId || canManage,
      canEditPolicy: canManage,
      canReadMetrics: canManage,
    };
  }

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
      settings: {
        get: authed.business.settings.get.handler(({ context, input }) =>
          settingsFor(context.actor, context.workspace, input.botId),
        ),
        saveProfile: authed.business.settings.saveProfile.handler(async ({ context, input }) => {
          const current = await settingsFor(context.actor, context.workspace, input.botId);
          if (!current.canEditProfile) {
            throw new ClientError("FORBIDDEN", "You cannot edit this bot's business profile");
          }
          const saved = await saveBusinessProfileDraft(deps.prisma, {
            spaceId: context.actor.spaceId,
            botId: input.botId,
            userId: context.actor.userId,
            profile: input.profile,
          });
          if (!saved) throw new ClientError("NOT_FOUND", "Bot not found");
          return settingsFor(context.actor, context.workspace, input.botId);
        }),
        saveApprovalModes: authed.business.settings.saveApprovalModes.handler(
          async ({ context, input }) => {
            if (!canManageSpace(context.actor, context.workspace)) {
              throw new ClientError(
                "FORBIDDEN",
                "Space management permission is required to change approvals",
              );
            }
            await requireSpaceOwner(deps.prisma, context.actor);
            return saveBusinessApprovalModes(
              deps.prisma,
              context.actor.spaceId,
              input.approvalModes,
            );
          },
        ),
      },
      metrics: authed.business.metrics.handler(({ context: { actor, workspace } }) => {
        if (!canManageSpace(actor, workspace)) {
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

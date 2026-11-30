import type { Actor } from "@ella/contracts";
import { agentConfigService } from "../bots/agent-config-services.js";
import type { RouterContext } from "./context.js";

export function createAgentConfigRouter(ctx: RouterContext) {
  const { os } = ctx;
  return {
    agentConfig: {
      draft: os.agentConfig.draft.handler(({ context, input }) =>
        agentConfigService(ctx).readDraft({
          botId: input.botId,
          ...identity(context.actor as Actor),
        }),
      ),
      saveDraft: os.agentConfig.saveDraft.handler(({ context, input }) =>
        agentConfigService(ctx).saveDraft({
          ...input,
          ...identity(context.actor as Actor),
        }),
      ),
      preflight: os.agentConfig.preflight.handler(async ({ context, input }) => {
        const service = agentConfigService(ctx);
        const config =
          input.config ??
          (await service.readDraft({ botId: input.botId, ...identity(context.actor as Actor) }))
            .config;
        return service.preflight({
          botId: input.botId,
          revisionId: "draft",
          config,
          ...identity(context.actor as Actor),
        });
      }),
      publish: os.agentConfig.publish.handler(({ context, input }) =>
        agentConfigService(ctx).publish({
          ...input,
          ...identity(context.actor as Actor),
        }),
      ),
      revisions: os.agentConfig.revisions.handler(({ context, input }) =>
        agentConfigService(ctx).revisions({
          botId: input.botId,
          ...identity(context.actor as Actor),
        }),
      ),
      revision: os.agentConfig.revision.handler(({ context, input }) =>
        agentConfigService(ctx).revision({
          ...input,
          ...identity(context.actor as Actor),
        }),
      ),
      dependencies: os.agentConfig.dependencies.handler(({ context, input }) =>
        agentConfigService(ctx).dependencies({
          ...input,
          ...identity(context.actor as Actor),
        }),
      ),
      configDiff: os.agentConfig.configDiff.handler(({ context, input }) =>
        agentConfigService(ctx).configDiff({
          botId: input.botId,
          ...identity(context.actor as Actor),
        }),
      ),
      health: os.agentConfig.health.handler(({ context, input }) =>
        agentConfigService(ctx).health({
          botId: input.botId,
          ...identity(context.actor as Actor),
        }),
      ),
      rollback: os.agentConfig.rollback.handler(({ context, input }) =>
        agentConfigService(ctx).rollback({
          ...input,
          ...identity(context.actor as Actor),
        }),
      ),
    },
  };
}

function identity(actor: Actor) {
  return { spaceId: actor.spaceId, actorUserId: actor.userId };
}

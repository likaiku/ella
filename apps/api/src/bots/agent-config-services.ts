import { createAgentConfigService, createAgentDependencyReader } from "@ella/adapters";
import * as agentConfigRepository from "@ella/db";
import { authorizeAgentConfiguration } from "@ella/db";
import type { RouterContext } from "../routes/context.js";

export function agentConfigService(context: RouterContext) {
  const { deps } = context;
  return createAgentConfigService({
    prisma: deps.prisma,
    repository: {
      readAgentDraft: agentConfigRepository.readAgentDraft,
      initializeAgentDraft: agentConfigRepository.initializeAgentDraft,
      updateAgentDraft: agentConfigRepository.updateAgentDraft,
      listAgentRevisions: agentConfigRepository.listAgentRevisions,
      readAgentRevision: agentConfigRepository.readAgentRevision,
      readAgentRevisionOperation: agentConfigRepository.readAgentRevisionOperation,
      publishAgentRevision: agentConfigRepository.publishAgentRevision,
      rollbackAgentRevision: agentConfigRepository.rollbackAgentRevision,
    },
    reader: createAgentDependencyReader({
      prisma: deps.prisma,
      secretStore: deps.secrets,
      hostedProvider: deps.billing?.modelCreditsEnabled ? deps.env.defaultProvider : undefined,
      ...(deps.mcp
        ? {
            mcpToolCatalog: (scope, serverId) =>
              deps.mcp!.toolCatalog(
                {
                  operationId: `agent-config:${scope.revisionId}`,
                  traceId: scope.revisionId,
                  spaceId: scope.spaceId,
                  userId: scope.actorUserId,
                  botId: scope.botId,
                  signal: new AbortController().signal,
                },
                serverId,
              ),
          }
        : {}),
      authorize: async (scope) => {
        await authorizeAgentConfiguration(deps.prisma, scope, "bot:manage");
        return true;
      },
    }),
    authorizeBot: (scope) => authorizeAgentConfiguration(deps.prisma, scope),
  });
}

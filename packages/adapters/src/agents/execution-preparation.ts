import type { SecretStore } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import * as repository from "@ella/db";
import { authorizeAgentConfiguration } from "@ella/db";
import type { McpConnector } from "../mcp/mcp-connector.js";
import { createAgentDependencyReader } from "./agent-config-reader.js";
import { createAgentConfigService } from "./agent-config-service.js";

export function createExecutionPreparation(
  prisma: PrismaClient,
  secretStore: Pick<SecretStore, "load">,
  mcp?: Pick<McpConnector, "toolCatalog">,
  hostedProvider?: string,
) {
  return createAgentConfigService({
    prisma,
    repository: {
      readAgentDraft: repository.readAgentDraft,
      initializeAgentDraft: repository.initializeAgentDraft,
      updateAgentDraft: repository.updateAgentDraft,
      listAgentRevisions: repository.listAgentRevisions,
      readAgentRevision: repository.readAgentRevision,
      readAgentRevisionOperation: repository.readAgentRevisionOperation,
      publishAgentRevision: repository.publishAgentRevision,
      rollbackAgentRevision: repository.rollbackAgentRevision,
    },
    reader: createAgentDependencyReader({
      prisma,
      secretStore,
      ...(hostedProvider ? { hostedProvider } : {}),
      ...(mcp
        ? {
            mcpToolCatalog: (scope, serverId) =>
              mcp.toolCatalog(
                {
                  operationId: `agent-config:${scope.revisionId}`,
                  traceId: scope.revisionId,
                  spaceId: scope.spaceId,
                  userId: scope.actorUserId,
                  botId: scope.botId,
                  runId: undefined,
                  signal: new AbortController().signal,
                },
                serverId,
              ),
          }
        : {}),
      authorize: async (scope) => {
        await authorizeAgentConfiguration(prisma, scope, "bot:run");
        return true;
      },
    }),
    authorizeBot: (scope, action) => authorizeAgentConfiguration(prisma, scope, action),
  }).prepareExecution;
}

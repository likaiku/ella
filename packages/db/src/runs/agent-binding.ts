import type { PrismaClient } from "../database/client.js";

export const RUN_AGENT_BINDING_STATUSES = ["PINNED", "LEGACY_UNPINNED", "INVALID"] as const;
export type RunAgentBindingStatus = (typeof RUN_AGENT_BINDING_STATUSES)[number];

export interface RunAgentBindingFields {
  agentRevisionId: string | null;
  agentConfigDigest: string | null;
  agentConfigSchemaVersion: number | null;
  agentRevisionNumber: number | null;
  agentBindingStatus: RunAgentBindingStatus;
  agentBoundAt: Date | null;
}

export function normalizeRunAgentBindingStatus(value: string): RunAgentBindingStatus {
  return (RUN_AGENT_BINDING_STATUSES as readonly string[]).includes(value)
    ? (value as RunAgentBindingStatus)
    : "LEGACY_UNPINNED";
}

function unpinned(): RunAgentBindingFields {
  return {
    agentRevisionId: null,
    agentConfigDigest: null,
    agentConfigSchemaVersion: null,
    agentRevisionNumber: null,
    agentBindingStatus: "LEGACY_UNPINNED",
    agentBoundAt: null,
  };
}

/**
 * The revision a new run is created with, read from the bot's published pointer in the
 * caller's transaction. The run is bound to exactly the revision returned here; a publish
 * racing the create simply means the run keeps the older or newer one, never a mix.
 */
export async function readRunAgentBinding(
  client: Pick<PrismaClient, "bot">,
  input: { botId: string; spaceId: string; now?: Date },
): Promise<RunAgentBindingFields> {
  const bot = await client.bot.findFirst({
    where: { id: input.botId, spaceId: input.spaceId },
    select: {
      publishedRevision: {
        select: { id: true, revisionNumber: true, schemaVersion: true, configDigest: true },
      },
    },
  });
  if (!bot) throw new Error("Cannot bind a run to a bot that does not exist in its space");
  if (!bot.publishedRevision) return unpinned();
  return {
    agentRevisionId: bot.publishedRevision.id,
    agentConfigDigest: bot.publishedRevision.configDigest,
    agentConfigSchemaVersion: bot.publishedRevision.schemaVersion,
    agentRevisionNumber: bot.publishedRevision.revisionNumber,
    agentBindingStatus: "PINNED",
    agentBoundAt: input.now ?? new Date(),
  };
}

export type RunAgentBindingSource = {
  agentRevisionId: string | null;
  agentConfigDigest: string | null;
  agentConfigSchemaVersion: number | null;
  agentRevisionNumber: number | null;
  agentBindingStatus: string | null;
  agentBoundAt: Date | null;
};

/** Retry stays on the run it retries: the binding is copied, never re-read from the bot. */
export function copyRunAgentBinding(run: RunAgentBindingSource): RunAgentBindingFields {
  return {
    agentRevisionId: run.agentRevisionId,
    agentConfigDigest: run.agentConfigDigest,
    agentConfigSchemaVersion: run.agentConfigSchemaVersion,
    agentRevisionNumber: run.agentRevisionNumber,
    agentBindingStatus: run.agentBindingStatus
      ? normalizeRunAgentBindingStatus(run.agentBindingStatus)
      : "LEGACY_UNPINNED",
    agentBoundAt: run.agentBoundAt,
  };
}

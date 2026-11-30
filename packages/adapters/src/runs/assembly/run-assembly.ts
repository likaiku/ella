import type { ExecutionPreparationResult } from "@ella/contracts";
import { bestEffort } from "@ella/logging";
import { isMeetingChat, recentChatMeetings } from "../../meetings/meeting-chat.js";
import { recentMeetingContext } from "../../meetings/meeting-chat.prompt.js";
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import type { RunExecutorServices, RunHold } from "../lifecycle/run-attempt.js";
import {
  failRunBeforeTurn,
  mayOpenModelStream,
  requeueComputerRun,
} from "../lifecycle/run-lifecycle.js";
import { takeoverCheckpointOf } from "../turn/takeover-resume.js";
import {
  loadComputerInstructions,
  prepareRunComputer,
  resolveRunCapabilities,
  selectRunTools,
  startTurnModel,
} from "./run-assembly-capabilities.js";
import { applyCompiledAgentConfig } from "./run-assembly-compiled-config.js";
import { buildTurnPrompt, createRunContext } from "./run-assembly-context.js";
import { loadTurnContext, readThreadHistory } from "./run-assembly-history.js";
import { loadModelFallbacks } from "./run-assembly-model-fallbacks.js";
import type { ConnectedRun } from "./run-assembly-records.js";
import { connectRun, loadRunRecords, loadSavedTurn } from "./run-assembly-records.js";

/** Undefined when setup ended the run or handed it back, so there is no turn to run. */
export async function assembleRunTurn(services: RunExecutorServices, hold: RunHold) {
  const saved = await loadSavedTurn(services, hold);
  let records = await loadRunRecords(services, hold, { saved });
  const prepared = await preparePublishedAgent(services, hold, records.bot.publishedRevisionId);
  if (!prepared) return;
  if (prepared.compiledConfig) records = applyCompiledAgentConfig(records, prepared.compiledConfig);
  const connected = await connectRun(services, hold, { records });
  const thread = await readThreadHistory(hold, { records });
  const turnContext = await loadTurnContext(hold, { records, connected, thread });
  const model = await startTurnModel(hold, { saved, records });
  if (!model) return;
  const computer = await prepareRunComputer(hold, { records, connected, turnContext, model });
  const capabilities = await resolveRunCapabilities(services, hold, {
    saved,
    records,
    connected,
    thread,
    model,
    computer,
  });
  const meetingChat = isMeetingChat(hold.run, records.thread, capabilities.sourceMessage);
  const meetings = meetingChat
    ? ((await bestEffort(
        "load recent meetings for direct chat",
        recentChatMeetings(hold.deps.prisma, hold.run),
      )) ?? [])
    : [];
  const tools = await selectRunTools(services, hold, {
    saved,
    records,
    connected,
    turnContext,
    capabilities,
    meetingTranscriptsAvailable: meetings.some(({ status }) => status === "ready"),
  });
  const computerInstructions = await loadComputerInstructions(hold, {
    records,
    connected,
    computer,
    capabilities,
    tools,
  });
  const ctx = await createRunContext(services, hold, {
    saved,
    records,
    connected,
    turnContext,
    model,
    computer,
    capabilities,
    tools,
    computerInstructions,
    meetingChat,
  });
  const prompt = await buildTurnPrompt(hold, {
    saved,
    records,
    connected,
    thread,
    turnContext,
    model,
    computer,
    capabilities,
    tools,
    ctx,
    meetingContext: recentMeetingContext(
      meetings,
      tools.tools.some(({ name }) => name === READ_MEETING_TRANSCRIPT),
    ),
  });
  if (!(await turnMayStillStart(hold, { connected }))) return;
  const fallbacks = await loadModelFallbacks(hold, { records, model, capabilities });
  return {
    saved,
    records,
    connected,
    thread,
    turnContext,
    model,
    computer,
    capabilities,
    tools,
    computerInstructions,
    ctx,
    prompt,
    fallbacks,
  };
}

export async function preparePublishedAgent(
  services: RunExecutorServices,
  hold: RunHold,
  revisionId: string | null,
): Promise<ExecutionPreparationResult | undefined> {
  if (!revisionId) return undefined;
  if (!services.prepareExecution || !hold.run.userId) {
    await failRunBeforeTurn(
      hold.deps,
      hold.run,
      "Bot",
      { attemptId: hold.attempt.id, workerId: hold.workerId, fence: hold.fence },
      "The published agent configuration cannot be prepared for execution",
    );
    return undefined;
  }
  const prepared = await services.prepareExecution({
    botId: hold.run.botId,
    revisionId,
    spaceId: hold.run.spaceId,
    actorUserId: hold.run.userId,
    runId: hold.runId,
  });
  if (prepared.status === "READY") return prepared;
  const issue = prepared.report.issues.find(
    ({ severity }) => severity === "ERROR" || severity === "CRITICAL",
  );
  await failRunBeforeTurn(
    hold.deps,
    hold.run,
    "Bot",
    { attemptId: hold.attempt.id, workerId: hold.workerId, fence: hold.fence },
    issue?.message ?? "The published agent configuration is no longer ready to run",
  );
  return undefined;
}

export type AssembledTurn = NonNullable<Awaited<ReturnType<typeof assembleRunTurn>>>;

/** False when the run was released from a takeover, stopped or reclaimed while it was set up. */
async function turnMayStillStart(
  hold: RunHold,
  parts: { connected: ConnectedRun },
): Promise<boolean> {
  const { deps, runId, workerId, fence, lease } = hold;
  const { heldForTakeover } = hold.takeover;
  const { runAbortController } = parts.connected;
  if (heldForTakeover) {
    const releasedCheckpoint = takeoverCheckpointOf(
      (
        await deps.prisma.run.findUnique({
          where: { id: runId },
          select: { checkpoint: true },
        })
      )?.checkpoint,
    );
    if (releasedCheckpoint) {
      await requeueComputerRun(deps, runId, workerId, fence, releasedCheckpoint, false);
      return false;
    }
  }

  // Stop during setup must not still open the model. A reclaimed lease can
  // leave status "running" under a new owner, and the stream loop only
  // notices cancellation after the provider request has started.
  const beforeModel = await deps.prisma.run.findUnique({
    where: { id: runId },
    select: { status: true, leaseOwner: true, leaseFence: true },
  });
  if (
    !mayOpenModelStream(
      beforeModel,
      workerId,
      fence,
      !lease.valid || Boolean(runAbortController?.signal.aborted),
    )
  ) {
    return false;
  }
  return true;
}

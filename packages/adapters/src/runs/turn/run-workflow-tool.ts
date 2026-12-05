import {
  findSensitivePayloadKey,
  readWorkflowToolPrompt,
  workflowToolExecutionId,
} from "@ella/contracts";
import { RunDeadlineExceededError } from "@ella/core";
import { workflowJson, workflowNodeRunFromNonce } from "@ella/db";
import { isToolPauseResult } from "../../approvals/approval-effect.js";
import type { RunContext } from "../assembly/run-context.js";
import { completeRun } from "../lifecycle/run-complete.js";
import { failRun } from "../lifecycle/run-fail.js";
import { applyTool, isToolError } from "../tools/run-tools.js";

type ToolRunModel = {
  ownCredential: boolean | undefined;
  active: Record<"model.provider" | "model.id", string>;
};

/** What a finished tool result means for the workflow run. A pause is not success. */
export function workflowToolResultDisposition(result: unknown): "pause" | "fail" | "complete" {
  if (isToolPauseResult(result)) return "pause";
  if (isToolError(result)) return "fail";
  return "complete";
}

/**
 * Executes the stored one-shot action inside this claimed run.
 * The node can succeed only after this returns a real tool result and the run completes.
 */
export async function runWorkflowToolAction(ctx: RunContext, model: ToolRunModel): Promise<void> {
  const stored = readWorkflowToolPrompt(ctx.task.prompt);
  const link = workflowNodeRunFromNonce(ctx.run.clientNonce);
  if (
    stored === "absent" ||
    stored === "invalid" ||
    !link ||
    stored.botId !== ctx.bot.id ||
    stored.executionId !== workflowToolExecutionId(link.nodeExecutionId, link.ordinal)
  ) {
    await failRun(ctx, new Error("workflow.tool.denied"), model);
    return;
  }
  // The run user is the initiator. applyTool also applies the selected bot's tool policy.
  const result = await applyTool(ctx, stored.toolName, stored.arguments, stored.executionId);
  const deadline = ctx.context.signal.reason;
  if (deadline instanceof RunDeadlineExceededError) {
    await failRun(ctx, deadline, model);
    return;
  }
  const disposition = workflowToolResultDisposition(result);
  if (ctx.state.approval.pausePending || disposition === "pause") return;
  if (disposition === "fail") {
    await failRun(ctx, new Error("workflow.tool.failed"), model);
    return;
  }
  await ctx.deps.prisma.workflowNodeExecution.update({
    where: { id_spaceId: { id: link.nodeExecutionId, spaceId: ctx.run.spaceId } },
    data: { output: durableToolOutput(result) },
  });
  ctx.state.reply.assembled = "Done.";
  await completeRun(ctx);
}

export function durableToolOutput(result: unknown) {
  try {
    const encoded = JSON.parse(JSON.stringify(result)) as unknown;
    if (encoded === undefined || encoded === null || findSensitivePayloadKey(encoded)) {
      return workflowJson(encoded === null ? { value: null } : { redacted: true });
    }
    return workflowJson(encoded);
  } catch {
    return workflowJson({ redacted: true });
  }
}

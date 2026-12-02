import { WorkflowExecutionError } from "@ella/core";
import { parseBusinessWorkflowToolName } from "../../business/business-workflow.tool-definition.js";
import { startBoundBusinessWorkflow } from "../../business/business-workflow-binding.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-call.js";

/** Starts one approved published workflow. Node execution stays on the workflow runner. */
export async function businessWorkflowTool(ctx: RunContext, call: ToolCall): Promise<unknown> {
  const parsed = parseBusinessWorkflowToolName(call.name);
  if (!parsed) return call.finish({ error: "This workflow cannot be started." });
  try {
    const started = await startBoundBusinessWorkflow(
      { prisma: ctx.deps.prisma, jobs: ctx.deps.jobs },
      {
        spaceId: ctx.run.spaceId,
        botId: ctx.bot.id,
        userId: ctx.run.userId,
        runId: ctx.runId,
        definitionId: parsed.definitionId,
        versionNumber: parsed.versionNumber,
        input: call.args,
      },
    );
    return call.finish({
      executionId: started.id,
      workflowVersionId: started.workflowVersionId,
      status: started.status,
    });
  } catch (error) {
    if (error instanceof WorkflowExecutionError) return call.finish({ error: error.message });
    throw error;
  }
}

import { readWorkflowToolPrompt, workflowToolActionPrompt } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { approvalPausedToolResult } from "../../approvals/approval-effect.js";
import { workflowToolResultDisposition } from "./run-workflow-tool.js";
import { refusal } from "./tool-refusal.js";

describe("workflow tool action", () => {
  it("keeps a secret-shaped action from being read as a runnable call", () => {
    const prompt = workflowToolActionPrompt({
      kind: "workflow.tool",
      botId: "bot-1",
      toolName: "tickets.read",
      arguments: { ticketId: "T-1" },
      executionId: "workflow-tool:node-1:1",
    }).replace("ticketId", "token");
    expect(readWorkflowToolPrompt(prompt)).toBe("invalid");
    expect(readWorkflowToolPrompt("Workflow node call")).toBe("absent");
  });

  it("does not treat a refusal or an approval pause as success", () => {
    expect(workflowToolResultDisposition(refusal("authorization_denied", "no"))).toBe("fail");
    expect(workflowToolResultDisposition(approvalPausedToolResult())).toBe("pause");
    expect(workflowToolResultDisposition({ ticketId: "T-1" })).toBe("complete");
  });
});

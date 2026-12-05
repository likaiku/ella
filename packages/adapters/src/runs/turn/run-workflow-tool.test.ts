import { readWorkflowToolPrompt, workflowToolActionPrompt } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { approvalPausedToolResult } from "../../approvals/approval-effect.js";
import { durableToolOutput, workflowToolResultDisposition } from "./run-workflow-tool.js";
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

describe("durableToolOutput", () => {
  it("stores an ordinary result unchanged", () => {
    expect(durableToolOutput({ ticketId: "T-1", count: 2 })).toEqual({
      ticketId: "T-1",
      count: 2,
    });
  });

  it("redacts a result that carries a secret-shaped field", () => {
    expect(durableToolOutput({ token: "sk-live", nested: { apiKey: "x" } })).toEqual({
      redacted: true,
    });
    expect(durableToolOutput({ headers: { authorization: "Bearer x" } })).toEqual({
      redacted: true,
    });
  });

  it("redacts a value that cannot be stored as JSON", () => {
    expect(durableToolOutput(undefined)).toEqual({ redacted: true });
    expect(durableToolOutput(() => undefined)).toEqual({ redacted: true });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(durableToolOutput(cyclic)).toEqual({ redacted: true });
  });
});

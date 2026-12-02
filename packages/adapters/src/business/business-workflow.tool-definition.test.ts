import type { ToolEffect, ToolRisk } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import { businessRiskFor } from "./business-risk.js";
import {
  businessWorkflowCapabilityId,
  businessWorkflowConnectorTool,
  parseBusinessWorkflowToolName,
  workflowTriggerBusinessRisk,
} from "./business-workflow.tool-definition.js";

function manifests(
  entries: Array<[string, ToolEffect, ToolRisk]>,
): Map<string, { effect: ToolEffect; risk: ToolRisk }> {
  return new Map(entries.map(([name, effect, risk]) => [name, { effect, risk }]));
}

const readAndSend = {
  nodes: [
    { type: "tool", config: { toolName: "read_file" } },
    { type: "agent", config: {} },
    { type: "tool", config: { toolName: "message_user" } },
  ],
};

describe("workflow trigger risk", () => {
  it("uses the highest TOOL node business risk", () => {
    const known = manifests([
      ["read_file", "read", "L0"],
      ["message_user", "message_send", "L3"],
      ["request_purchase", "payment", "L4"],
    ]);
    expect(workflowTriggerBusinessRisk(readAndSend, known)).toBe("EXTERNAL_COMMUNICATION");
    expect(
      workflowTriggerBusinessRisk(
        {
          nodes: [...readAndSend.nodes, { type: "tool", config: { toolName: "request_purchase" } }],
        },
        known,
      ),
    ).toBe("FINANCIAL");
  });

  it("fails closed when a TOOL node has no known manifest", () => {
    const known = manifests([["read_file", "read", "L0"]]);
    expect(
      workflowTriggerBusinessRisk(
        { nodes: [{ type: "tool", config: { toolName: "tickets.write" } }] },
        known,
      ),
    ).toBe("HIGH_RISK_WRITE");
    expect(workflowTriggerBusinessRisk({ nodes: [{ type: "end", config: {} }] }, known)).toBe(
      "HIGH_RISK_WRITE",
    );
  });

  it("puts that risk on the capability manifest", () => {
    const risk = workflowTriggerBusinessRisk(
      readAndSend,
      manifests([
        ["read_file", "read", "L0"],
        ["message_user", "message_send", "L3"],
      ]),
    );
    const tool = businessWorkflowConnectorTool({
      definitionId: "def-1",
      versionNumber: 2,
      versionId: "ver-9",
      workflowName: "Refund review",
      risk,
    });
    expect(tool.name).toBe(businessWorkflowCapabilityId("def-1", 2));
    expect(parseBusinessWorkflowToolName(tool.name)).toEqual({
      definitionId: "def-1",
      versionNumber: 2,
    });
    expect(businessRiskFor(tool.manifest!)).toBe("EXTERNAL_COMMUNICATION");
    expect(tool.manifest?.destinations).toEqual([{ kind: "internal", id: "ver-9" }]);
    expect(parseBusinessWorkflowToolName("workflow:def-1")).toBeNull();
    expect(parseBusinessWorkflowToolName("workflow:def-1@0")).toBeNull();
  });
});

// @vitest-environment jsdom

import { validateWorkflowDefinition } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  addNodeToFlow,
  definitionToFlow,
  flowToDefinition,
  issueNodeKey,
  nextNodeKey,
  nodeKeysWithIssues,
  starterWorkflowDefinition,
} from "./workflow-canvas-model";

describe("workflow canvas model", () => {
  it("keeps node identity when the canvas moves a node", () => {
    const definition = starterWorkflowDefinition();
    const flow = definitionToFlow(definition);
    const moved = flow.nodes.map((node) =>
      node.id === "agent-1" ? { ...node, position: { x: 320, y: 240 } } : node,
    );
    const next = flowToDefinition(moved, flow.edges, {
      schemaVersion: 1,
      ioVersion: 2,
      failurePolicy: "fail_fast",
    });

    expect(next.nodes.map((node) => node.nodeKey)).toEqual(["agent-1", "end-1"]);
    expect(next.nodes[0]?.ui).toEqual({ x: 320, y: 240 });
    expect(next.edges).toEqual([{ source: "agent-1", target: "end-1" }]);
    expect(next.failurePolicy).toBe("fail_fast");
  });

  it("adds a node with a fresh key, a default config, and a free position", () => {
    const definition = starterWorkflowDefinition();
    const flow = definitionToFlow(definition);
    const added = addNodeToFlow(flow.nodes, definition, "approval");

    expect(added.node.id).toBe("approval-1");
    expect(added.node.data.node.config).toEqual({ riskLevel: "HIGH_RISK_WRITE" });
    expect(added.nodes).toHaveLength(3);
    expect(nextNodeKey(definition, "agent")).toBe("agent-2");
    expect(added.node.position.x).toBeGreaterThan(flow.nodes[0]!.position.x);
  });

  it("points a validation issue back at the node it describes", () => {
    const definition = starterWorkflowDefinition();
    const report = validateWorkflowDefinition({
      ...definition,
      edges: [],
    });
    const keys = nodeKeysWithIssues(definition, report.issues);

    expect(keys).toEqual(new Set(["agent-1", "end-1"]));
    expect(issueNodeKey(definition, ["nodes", 1, "type"])).toBe("end-1");
    expect(issueNodeKey(definition, ["edges", 0, "target"])).toBe("agent-1");
  });

  it("starts with a graph the server accepts", () => {
    expect(validateWorkflowDefinition(starterWorkflowDefinition()).status).toBe("ok");
  });
});

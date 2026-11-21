import { describe, expect, it } from "vitest";
import type { WorkflowGraph, WorkflowStep } from "./workflow-graph.js";
import {
  readyWorkflowNodes,
  workflowHasOpenLoop,
  workflowLoopEntry,
  workflowRunStopped,
} from "./workflow-graph.js";

const node = (
  id: string,
  kind: WorkflowGraph["nodes"][number]["kind"],
  x = 0,
  y = 0,
): WorkflowGraph["nodes"][number] => ({ id, kind, x, y });

function done(nodeId: string, revision = 1, answer?: "yes" | "no"): WorkflowStep {
  return { nodeId, status: "completed", revision, ...(answer ? { answer } : {}) };
}

describe("readyWorkflowNodes", () => {
  it("starts a node once every input that still applies has completed", () => {
    const graph: WorkflowGraph = {
      nodes: [node("ask", "agent"), node("write", "output")],
      edges: [{ source: "ask", target: "write" }],
    };
    expect(readyWorkflowNodes(graph, [])).toEqual(["ask"]);
    const started: WorkflowStep = { nodeId: "ask", status: "started", revision: 1 };
    expect(readyWorkflowNodes(graph, [started])).toEqual([]);
    expect(readyWorkflowNodes(graph, [done("ask")])).toEqual(["write"]);
    expect(readyWorkflowNodes(graph, [done("ask"), done("write")])).toEqual([]);
  });

  it("keeps only the branch a condition answered", () => {
    const graph: WorkflowGraph = {
      nodes: [node("check", "condition"), node("yes", "agent"), node("no", "output")],
      edges: [
        { source: "check", target: "yes", when: "yes" },
        { source: "check", target: "no", when: "no" },
      ],
    };
    expect(readyWorkflowNodes(graph, [done("check", 1, "yes")])).toEqual(["yes"]);
    expect(readyWorkflowNodes(graph, [done("check", 1, "no")])).toEqual(["no"]);
    expect(workflowRunStopped([done("check")], graph)).toBe(true);
    expect(readyWorkflowNodes(graph, [done("check")])).toEqual([]);
  });

  it("stops the run when an approval is rejected or a step fails", () => {
    const graph: WorkflowGraph = {
      nodes: [node("gate", "approval"), node("send", "output")],
      edges: [{ source: "gate", target: "send" }],
    };
    const rejected: WorkflowStep = { nodeId: "gate", status: "rejected", revision: 1 };
    const failed: WorkflowStep = { nodeId: "gate", status: "failed", revision: 1 };
    expect(workflowRunStopped([rejected])).toBe(true);
    expect(readyWorkflowNodes(graph, [rejected])).toEqual([]);
    expect(readyWorkflowNodes(graph, [failed])).toEqual([]);
  });

  it("runs a loop entry again after a newer step comes back to it", () => {
    const graph: WorkflowGraph = {
      nodes: [node("again", "agent", 0, 0), node("body", "model", 80, 0)],
      edges: [
        { source: "again", target: "body" },
        { source: "body", target: "again" },
      ],
    };
    expect(readyWorkflowNodes(graph, [])).toEqual(["again"]);
    expect(readyWorkflowNodes(graph, [done("again", 1)])).toEqual(["body"]);
    expect(readyWorkflowNodes(graph, [done("again", 1), done("body", 2)])).toEqual(["again"]);
    expect(workflowHasOpenLoop(graph)).toBe(true);
  });

  it("does not call a loop open when a condition can leave it", () => {
    const graph: WorkflowGraph = {
      nodes: [node("again", "condition", 0, 0), node("body", "agent", 80, 0)],
      edges: [
        { source: "again", target: "body", when: "yes" },
        { source: "body", target: "again" },
      ],
    };
    expect(workflowHasOpenLoop(graph)).toBe(false);
  });
});

describe("workflowLoopEntry", () => {
  it("picks the leftmost outside entry, then the topmost", () => {
    const graph: WorkflowGraph = {
      nodes: [
        node("right", "agent", 40, 0),
        node("left-low", "agent", 0, 20),
        node("left-high", "model", 0, 0),
      ],
      edges: [
        { source: "outside", target: "right" },
        { source: "outside", target: "left-low" },
        { source: "outside", target: "left-high" },
      ],
    };
    expect(workflowLoopEntry(graph, ["right", "left-low", "left-high"])).toBe("left-high");
  });
});

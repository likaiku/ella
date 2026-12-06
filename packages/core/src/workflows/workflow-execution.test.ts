import type { WorkflowDefinition, WorkflowNodeExecutionStatus } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  assertWorkflowExecutionTransition,
  assertWorkflowNodeExecutionTransition,
  failedBySkippedPredecessorKeys,
  readyWorkflowNodeKeys,
  WorkflowExecutionError,
  workflowAutomaticRetryOrdinal,
  workflowEndsAreDone,
  workflowFailureStopsRun,
  workflowInFlightCount,
  workflowNodeAllowsAutomaticRetry,
  workflowReadyWithinCap,
} from "./workflow-execution.js";

const agent = (nodeKey: string) => ({
  nodeKey,
  type: "agent" as const,
  config: { botId: "bot_1" },
});

const end = (nodeKey: string) => ({
  nodeKey,
  type: "end" as const,
  config: {},
});

function graph(
  nodes: WorkflowDefinition["nodes"],
  edges: WorkflowDefinition["edges"],
): WorkflowDefinition {
  return { schemaVersion: 1, nodes, edges };
}

function states(
  entries: [string, WorkflowNodeExecutionStatus][],
): Map<string, WorkflowNodeExecutionStatus> {
  return new Map(entries);
}

describe("workflow execution transitions", () => {
  it("rejects illegal execution status changes", () => {
    expect(() => assertWorkflowExecutionTransition("succeeded", "running")).toThrow(
      WorkflowExecutionError,
    );
    expect(() => assertWorkflowExecutionTransition("cancelled", "queued")).toThrow(
      WorkflowExecutionError,
    );
    expect(assertWorkflowExecutionTransition("queued", "running")).toBe("running");
    expect(assertWorkflowExecutionTransition("running", "waiting_approval")).toBe(
      "waiting_approval",
    );
  });

  it("rejects illegal node execution status changes", () => {
    expect(() => assertWorkflowNodeExecutionTransition("succeeded", "running")).toThrow(
      WorkflowExecutionError,
    );
    expect(() => assertWorkflowNodeExecutionTransition("cancelled", "queued")).toThrow(
      WorkflowExecutionError,
    );
    expect(assertWorkflowNodeExecutionTransition("pending", "ready")).toBe("ready");
    expect(assertWorkflowNodeExecutionTransition("queued", "running")).toBe("running");
    expect(assertWorkflowNodeExecutionTransition("running", "timed_out")).toBe("timed_out");
    expect(() => assertWorkflowNodeExecutionTransition("cancelled", "timed_out")).toThrow(
      WorkflowExecutionError,
    );
    expect(() => assertWorkflowNodeExecutionTransition("retry_wait", "timed_out")).toThrow(
      WorkflowExecutionError,
    );
  });
});

describe("readyWorkflowNodeKeys", () => {
  it("exposes entry nodes when they are still pending", () => {
    const definition = graph([agent("start"), end("done")], [{ source: "start", target: "done" }]);
    const statusMap = states([
      ["start", "pending"],
      ["done", "pending"],
    ]);
    expect(readyWorkflowNodeKeys(definition, statusMap)).toEqual(["start"]);
  });

  it("waits for all_success joins before fan-in nodes become ready", () => {
    const definition = graph(
      [agent("a"), agent("b"), agent("c"), end("join")],
      [
        { source: "a", target: "join" },
        { source: "b", target: "join" },
        { source: "c", target: "join" },
      ],
    );
    const onlyOne = states([
      ["a", "succeeded"],
      ["b", "pending"],
      ["c", "pending"],
      ["join", "pending"],
    ]);
    expect(readyWorkflowNodeKeys(definition, onlyOne)).toEqual(["b", "c"]);
    const readyToJoin = states([
      ["a", "succeeded"],
      ["b", "succeeded"],
      ["c", "succeeded"],
      ["join", "pending"],
    ]);
    expect(readyWorkflowNodeKeys(definition, readyToJoin)).toEqual(["join"]);
  });

  it("does not schedule nodes whose upstream branch was skipped", () => {
    const definition = graph(
      [
        agent("start"),
        {
          nodeKey: "branch",
          type: "condition" as const,
          config: { when: { op: "exists", path: "x" } },
        },
        end("taken"),
        end("skipped_arm"),
      ],
      [
        { source: "start", target: "branch" },
        { source: "branch", target: "taken", when: "true" },
        { source: "branch", target: "skipped_arm", when: "false" },
      ],
    );
    const statusMap = states([
      ["start", "succeeded"],
      ["branch", "succeeded"],
      ["taken", "pending"],
      ["skipped_arm", "skipped"],
    ]);
    expect(readyWorkflowNodeKeys(definition, statusMap)).toEqual(["taken"]);
  });
});

describe("failedBySkippedPredecessorKeys", () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    ioVersion: 2,
    nodes: [agent("branch"), end("downstream"), end("other")],
    edges: [
      { source: "branch", target: "downstream", when: "false" },
      { source: "branch", target: "other", when: "true" },
    ],
  };

  it("fails a pending v2 node whose direct predecessor was skipped", () => {
    const statuses = states([
      ["branch", "skipped"],
      ["downstream", "pending"],
      ["other", "pending"],
    ]);
    expect(failedBySkippedPredecessorKeys(definition, statuses)).toEqual(["downstream", "other"]);
  });

  it("does not apply the new failure semantics to v1", () => {
    expect(
      failedBySkippedPredecessorKeys(
        { ...definition, ioVersion: undefined },
        states([
          ["branch", "skipped"],
          ["downstream", "pending"],
          ["other", "pending"],
        ]),
      ),
    ).toEqual([]);
  });
});

describe("workflowEndsAreDone", () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    ioVersion: 2,
    nodes: [end("finish"), end("skipped")],
    edges: [{ source: "finish", target: "skipped" }],
  };

  it("counts a skipped end as done only in v2", () => {
    const statuses = states([
      ["finish", "succeeded"],
      ["skipped", "skipped"],
    ]);
    expect(workflowEndsAreDone(definition, statuses)).toBe(true);
    expect(workflowEndsAreDone({ ...definition, ioVersion: undefined }, statuses)).toBe(false);
  });
});

describe("workflow run limits", () => {
  it("stops a run after a failed node unless the definition continues", () => {
    expect(workflowFailureStopsRun(undefined, ["succeeded", "failed"])).toBe(true);
    expect(workflowFailureStopsRun(undefined, ["timed_out"])).toBe(true);
    expect(workflowFailureStopsRun("continue", ["failed"])).toBe(false);
    expect(workflowFailureStopsRun("continue", ["timed_out"])).toBe(false);
    expect(workflowFailureStopsRun("fail_fast", ["succeeded"])).toBe(false);
    expect(workflowFailureStopsRun(undefined, ["retry_wait"])).toBe(false);
  });

  it("leaves ready nodes pending once the concurrency cap is full", () => {
    expect(workflowInFlightCount(["running", "queued", "pending", "succeeded"])).toBe(2);
    expect(workflowReadyWithinCap(["a", "b", "c"], 7, 8)).toEqual(["a"]);
    expect(workflowReadyWithinCap(["a", "b"], 8, 8)).toEqual([]);
  });
});

describe("automatic retry policy", () => {
  it("retries only nodes without an external side effect", () => {
    for (const type of ["condition", "transform", "delay", "end"]) {
      expect(workflowNodeAllowsAutomaticRetry(type)).toBe(true);
    }
    for (const type of ["agent", "tool", "approval"]) {
      expect(workflowNodeAllowsAutomaticRetry(type)).toBe(false);
    }
  });

  it("counts maxRetries as retries after the first attempt", () => {
    expect(workflowAutomaticRetryOrdinal({ maxRetries: 0, currentOrdinal: 1 })).toBeNull();
    expect(workflowAutomaticRetryOrdinal({ maxRetries: 1, currentOrdinal: 1 })).toBe(2);
    expect(workflowAutomaticRetryOrdinal({ maxRetries: 1, currentOrdinal: 2 })).toBeNull();
    expect(workflowAutomaticRetryOrdinal({ maxRetries: 3, currentOrdinal: null })).toBe(2);
  });
});

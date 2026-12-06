import { describe, expect, it } from "vitest";
import { WorkflowExecutionError } from "./workflow-execution.js";
import type { WorkflowConditionExpr } from "./workflow-expressions.js";
import {
  applyWorkflowTransform,
  evaluateWorkflowCondition,
  nodesToSkipAfterCondition,
  planWorkflowDelayWake,
  validateWorkflowNodeExpressions,
  workflowDelayIsDue,
  workflowDelaySchedule,
} from "./workflow-expressions.js";

const graph = {
  schemaVersion: 1 as const,
  nodes: [
    {
      nodeKey: "branch",
      type: "condition" as const,
      config: { when: { op: "exists", path: "x" } },
    },
    { nodeKey: "taken", type: "end" as const, config: {} },
    { nodeKey: "skipped_arm", type: "end" as const, config: {} },
    { nodeKey: "after", type: "end" as const, config: {} },
  ],
  edges: [
    { source: "branch", target: "taken", when: "true" },
    { source: "branch", target: "skipped_arm", when: "false" },
    { source: "skipped_arm", target: "after" },
  ],
};

describe("evaluateWorkflowCondition", () => {
  it("rejects eval and other operators outside the allowlist", () => {
    expect(() => evaluateWorkflowCondition({ op: "eval", path: "x" }, { x: 1 })).toThrow(
      WorkflowExecutionError,
    );
    expect(() =>
      evaluateWorkflowCondition({ op: "new Function", path: "x", value: "1" }, {}),
    ).toThrow(WorkflowExecutionError);
  });

  it("rejects a condition nested past the depth limit", () => {
    let expr: WorkflowConditionExpr = { op: "exists", path: "x" };
    for (let depth = 0; depth < 9; depth += 1) expr = { op: "not", arg: expr };
    expect(() => evaluateWorkflowCondition(expr, { x: 1 })).toThrow(/too deep/);
  });

  it("evaluates equals, contains, and boolean combinations", () => {
    const input = { status: "open", tags: ["vip"] };
    expect(
      evaluateWorkflowCondition(
        {
          op: "and",
          args: [
            { op: "equals", path: "status", value: "open" },
            { op: "contains", path: "tags", value: "vip" },
          ],
        },
        input,
      ),
    ).toBe(true);
    expect(() => evaluateWorkflowCondition({ op: "gt", path: "missing", value: 1 }, input)).toThrow(
      /numbers/,
    );
  });
});

describe("applyWorkflowTransform", () => {
  it("copies literals and a single path template", () => {
    expect(
      applyWorkflowTransform({ status: "open", name: "{{customer}}" }, { customer: "Ada" }),
    ).toEqual({
      status: "open",
      name: "Ada",
    });
  });

  it("rejects interpolated code and over-wide assignments", () => {
    expect(() =>
      applyWorkflowTransform({ name: "{{customer}} extra" }, { customer: "Ada" }),
    ).toThrow(/single path/);
    const set: Record<string, string> = {};
    for (let index = 0; index < 33; index += 1) set[`f${index}`] = "x";
    expect(() => applyWorkflowTransform(set, {})).toThrow(/too many/);
  });

  it("bounds copied input and refuses structured or prototype paths", () => {
    expect(() =>
      applyWorkflowTransform({ name: "{{text}}" }, { text: "x".repeat(65_537) }),
    ).toThrow(/input is too large/);
    expect(() =>
      applyWorkflowTransform({ name: "{{customer}}" }, { customer: { name: "Ada" } }),
    ).toThrow(/literal/);
    expect(() => applyWorkflowTransform({ name: "{{constructor}}" }, {})).toThrow(
      /path is not allowed/,
    );
  });
});

describe("validateWorkflowNodeExpressions", () => {
  const definition = {
    schemaVersion: 1 as const,
    nodes: [
      {
        nodeKey: "check",
        type: "condition" as const,
        config: {
          when: {
            op: "and",
            args: [
              { op: "exists", path: "customer.name" },
              {
                op: "not",
                arg: { op: "gte", path: "score", value: 3 },
              },
            ],
          },
        },
      },
      {
        nodeKey: "transform",
        type: "transform" as const,
        config: { set: { customer_name: "{{customer.name}}", active: true } },
      },
    ],
    edges: [],
  };

  it("accepts definitions using the executable condition and transform subset", () => {
    expect(validateWorkflowNodeExpressions(definition)).toEqual([]);
  });

  it("locates invalid operators, paths, and templates", () => {
    const issues = validateWorkflowNodeExpressions({
      ...definition,
      nodes: [
        { nodeKey: "check", type: "condition", config: { when: { op: "eval", path: "x" } } },
        {
          nodeKey: "nested",
          type: "condition",
          config: { when: { op: "exists", path: "constructor" } },
        },
        {
          nodeKey: "transform",
          type: "transform",
          config: { set: { name: "{{customer}} extra" } },
        },
      ],
    });

    expect(issues).toHaveLength(3);
    expect(issues[0]).toMatchObject({
      code: "workflow.expression.operator",
      path: ["nodes", 0, "config", "when"],
    });
    expect(issues[1]).toMatchObject({
      code: "workflow.expression.path",
      path: ["nodes", 1, "config", "when"],
    });
    expect(issues[2]).toMatchObject({
      code: "workflow.transform.template",
      path: ["nodes", 2, "config", "set", "name"],
    });
  });

  it("requires a condition expression and a transform set at publish time", () => {
    const issues = validateWorkflowNodeExpressions({
      ...definition,
      nodes: [
        { nodeKey: "check", type: "condition", config: {} },
        { nodeKey: "transform", type: "transform", config: {} },
      ],
    });
    expect(issues.map((issue) => issue.path)).toEqual([
      ["nodes", 0, "config", "when"],
      ["nodes", 1, "config", "set"],
    ]);
  });

  it("rejects comparison values that cannot satisfy the numeric runtime operator", () => {
    const issues = validateWorkflowNodeExpressions({
      ...definition,
      nodes: [
        {
          nodeKey: "check",
          type: "condition",
          config: { when: { op: "gt", path: "score", value: "3" } },
        },
      ],
    });
    expect(issues[0]).toMatchObject({ code: "workflow.expression.type" });
  });
});

describe("nodesToSkipAfterCondition", () => {
  it("skips the untaken arm and nodes that only follow it", () => {
    expect(nodesToSkipAfterCondition(graph, "branch", true)).toEqual(["after", "skipped_arm"]);
    expect(nodesToSkipAfterCondition(graph, "branch", false)).toEqual(["taken"]);
  });
});

describe("workflowDelayIsDue", () => {
  it("stays waiting until the scheduled instant", () => {
    const scheduledAt = new Date("2026-12-02T00:00:10.000Z");
    expect(workflowDelayIsDue(scheduledAt, new Date("2026-12-02T00:00:09.000Z"))).toBe(false);
    expect(workflowDelayIsDue(scheduledAt, new Date("2026-12-02T00:00:10.000Z"))).toBe(true);
  });
});

describe("workflowDelaySchedule", () => {
  const startedAt = new Date("2026-12-02T00:00:00.000Z");

  it("keeps the first ready instant when the attempt is delivered again", () => {
    const first = workflowDelaySchedule({
      startedAt,
      delayMs: 10_000,
      persistedReadyAt: null,
      timeoutMs: undefined,
    });
    const restarted = workflowDelaySchedule({
      startedAt: new Date("2026-12-02T00:05:00.000Z"),
      delayMs: 10_000,
      persistedReadyAt: first.readyAt,
      timeoutMs: undefined,
    });
    expect(first).toEqual({
      readyAt: new Date("2026-12-02T00:00:10.000Z"),
      wakeAt: new Date("2026-12-02T00:00:10.000Z"),
    });
    expect(restarted).toEqual(first);
  });

  it("wakes at the timeout when the delay cannot finish by then and keeps that schedule", () => {
    const first = workflowDelaySchedule({
      startedAt,
      delayMs: 30_000,
      persistedReadyAt: null,
      timeoutMs: 10_000,
    });
    const restarted = workflowDelaySchedule({
      startedAt,
      delayMs: 30_000,
      persistedReadyAt: first.readyAt,
      timeoutMs: 10_000,
    });
    expect(first).toEqual({
      readyAt: new Date("2026-12-02T00:00:30.000Z"),
      wakeAt: new Date("2026-12-02T00:00:10.000Z"),
    });
    expect(restarted).toEqual(first);
  });
});

describe("planWorkflowDelayWake", () => {
  const startedAt = new Date("2026-12-02T00:00:00.000Z");
  const readyAt = new Date("2026-12-02T00:00:10.000Z");

  it("waits for an early wake and finishes a late wake when no timeout is set", () => {
    expect(
      planWorkflowDelayWake({
        now: new Date("2026-12-02T00:00:09.000Z"),
        readyAt,
        startedAt,
        timeoutMs: undefined,
      }),
    ).toEqual({ action: "wait" });
    expect(
      planWorkflowDelayWake({
        now: new Date("2026-12-02T00:00:10.000Z"),
        readyAt,
        startedAt: null,
        timeoutMs: undefined,
      }),
    ).toEqual({ action: "finish", status: "succeeded" });
  });

  it("succeeds on a late wake when the delay could finish within its timeout", () => {
    expect(
      planWorkflowDelayWake({
        now: new Date("2026-12-02T00:00:20.000Z"),
        readyAt,
        startedAt,
        timeoutMs: 10_000,
      }),
    ).toEqual({ action: "finish", status: "succeeded" });
  });

  it("waits before the timeout and times out once the delay cannot finish", () => {
    const laterReadyAt = new Date("2026-12-02T00:00:30.000Z");
    expect(
      planWorkflowDelayWake({
        now: new Date("2026-12-02T00:00:09.000Z"),
        readyAt: laterReadyAt,
        startedAt,
        timeoutMs: 10_000,
      }),
    ).toEqual({ action: "wait" });
    expect(
      planWorkflowDelayWake({
        now: new Date("2026-12-02T00:00:10.000Z"),
        readyAt: laterReadyAt,
        startedAt,
        timeoutMs: 10_000,
      }),
    ).toEqual({ action: "finish", status: "timed_out" });
    expect(
      planWorkflowDelayWake({
        now: new Date("2026-12-02T00:00:40.000Z"),
        readyAt: laterReadyAt,
        startedAt,
        timeoutMs: 10_000,
      }),
    ).toEqual({ action: "finish", status: "timed_out" });
  });

  it("finishes a zero delay at a zero timeout and times out a longer delay immediately", () => {
    expect(
      planWorkflowDelayWake({
        now: startedAt,
        readyAt: startedAt,
        startedAt,
        timeoutMs: 0,
      }),
    ).toEqual({ action: "finish", status: "succeeded" });
    expect(
      planWorkflowDelayWake({
        now: startedAt,
        readyAt,
        startedAt,
        timeoutMs: 0,
      }),
    ).toEqual({ action: "finish", status: "timed_out" });
  });
});

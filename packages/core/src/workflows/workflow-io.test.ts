import type { WorkflowDefinition, WorkflowNode } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { evaluateWorkflowCondition } from "./workflow-expressions.js";
import {
  createWorkflowNodeContext,
  projectWorkflowNodeOutput,
  readWorkflowIoPath,
  validateWorkflowIoReferences,
} from "./workflow-io.js";

function node(nodeKey: string, type: WorkflowNode["type"]): WorkflowNode {
  return { nodeKey, type, config: {} };
}

function definition(nodes: WorkflowNode[], edges: WorkflowDefinition["edges"]): WorkflowDefinition {
  return { schemaVersion: 1, ioVersion: 2, nodes, edges };
}

function context(
  input: {
    definition?: WorkflowDefinition;
    nodeKey?: string;
    runInput?: Record<string, unknown>;
    predecessors?: Array<{
      nodeKey: string;
      status: "succeeded" | "skipped" | "running";
      output?: unknown;
      currentOrdinal?: number | null;
    }>;
  } = {},
) {
  const graph =
    input.definition ??
    definition(
      [node("fetch", "tool"), node("check", "condition")],
      [{ source: "fetch", target: "check" }],
    );
  return createWorkflowNodeContext({
    definition: graph,
    nodeKey: input.nodeKey ?? "check",
    runInput: input.runInput ?? { customer: "Ada" },
    predecessors: input.predecessors ?? [
      { nodeKey: "fetch", status: "succeeded", output: { customer: null, items: [1, 2] } },
    ],
  });
}

describe("workflow v2 outputMapping", () => {
  it("projects output paths and preserves null", () => {
    expect(
      projectWorkflowNodeOutput(
        { outputMapping: { title: "{{ output.text }}", total: "{{ output.total }}" } },
        { text: "Done", total: null },
      ),
    ).toEqual({ title: "Done", total: null });
  });

  it("does not apply outputMapping for legacy definitions", () => {
    expect(
      projectWorkflowNodeOutput(
        { outputMapping: { title: "{{ output.text }}" } },
        { text: "Legacy" },
        1,
      ),
    ).toBeUndefined();
  });

  it("fails on absent and inherited output fields", () => {
    expect(() =>
      projectWorkflowNodeOutput({ outputMapping: { title: "{{ output.missing }}" } }, {}),
    ).toThrowError(expect.objectContaining({ code: "workflow.context.missing" }));
    expect(() =>
      projectWorkflowNodeOutput({ outputMapping: { title: "{{ output.toString }}" } }, {}),
    ).toThrowError(expect.objectContaining({ code: "workflow.context.missing" }));
  });

  it("rejects run-input references in an output mapping at publish time", () => {
    const graph = definition(
      [
        {
          ...node("tool", "tool"),
          outputMapping: { title: "{{ run.input.title }}" },
        },
      ],
      [],
    );

    expect(validateWorkflowIoReferences(graph)).toEqual([
      expect.objectContaining({
        code: "workflow.context.reference",
        path: ["nodes", 0, "outputMapping"],
      }),
    ]);
  });
});

describe("workflow direct-predecessor I/O", () => {
  it("reads flat run input and structured output from a direct predecessor", () => {
    const state = context();

    expect(readWorkflowIoPath(state, "run.input.customer")).toBe("Ada");
    expect(readWorkflowIoPath(state, "nodes.fetch.output.items")).toEqual([1, 2]);
  });

  it("passes null through and distinguishes an absent field", () => {
    const state = context();

    expect(readWorkflowIoPath(state, "nodes.fetch.output.customer")).toBeNull();
    expect(() => readWorkflowIoPath(state, "nodes.fetch.output.missing")).toThrowError(
      expect.objectContaining({ code: "workflow.context.missing" }),
    );
    expect(() => readWorkflowIoPath(state, "nodes.fetch.output.customer.name")).toThrowError(
      expect.objectContaining({ code: "workflow.context.missing" }),
    );
    expect(() => readWorkflowIoPath(state, "nodes.fetch.output.toString")).toThrowError(
      expect.objectContaining({ code: "workflow.context.missing" }),
    );
  });

  it("treats an absent path as false only for exists", () => {
    const state = context({
      predecessors: [{ nodeKey: "fetch", status: "succeeded", output: {} }],
    });
    const read = (path: string) => readWorkflowIoPath(state, path);

    expect(
      evaluateWorkflowCondition({ op: "exists", path: "nodes.fetch.output.missing" }, {}, read),
    ).toBe(false);
    expect(() =>
      evaluateWorkflowCondition(
        { op: "equals", path: "nodes.fetch.output.missing", value: null },
        {},
        read,
      ),
    ).toThrowError(expect.objectContaining({ code: "workflow.context.missing" }));
  });

  it("allows join.selected metadata only for the current join", () => {
    const graph = definition(
      [
        node("first", "tool"),
        node("second", "tool"),
        {
          ...node("join", "transform"),
          config: {
            set: {
              source: "{{ join.selected.nodeKey }}",
              order: "{{ join.selected.ordinal }}",
              attempt: "{{ join.selected.attemptOrdinal }}",
              policy: "{{ join.policy }}",
            },
          },
        },
      ],
      [
        { source: "first", target: "join", joinPolicy: "any_success" },
        { source: "second", target: "join", joinPolicy: "any_success" },
      ],
    );

    expect(validateWorkflowIoReferences(graph)).toEqual([]);
    const state = context({
      definition: graph,
      nodeKey: "join",
      predecessors: [{ nodeKey: "first", status: "succeeded", output: { id: "first" } }],
    });
    expect(readWorkflowIoPath(state, "join.selected.nodeKey")).toBe("first");
    expect(readWorkflowIoPath(state, "join.selected.ordinal")).toBe(1);
  });

  it("rejects join metadata in an output mapping or a non-join node", () => {
    const graph = definition(
      [
        node("first", "tool"),
        {
          ...node("agent", "agent"),
          inputMapping: { prompt: "{{ join.selected.nodeKey }}" },
          outputMapping: { source: "{{ join.selected.nodeKey }}" },
        },
      ],
      [{ source: "first", target: "agent" }],
    );

    expect(validateWorkflowIoReferences(graph).map((issue) => issue.path)).toEqual([
      ["nodes", 1, "inputMapping"],
      ["nodes", 1, "outputMapping"],
    ]);
  });

  it("fails when a direct predecessor was skipped", () => {
    expect(() => context({ predecessors: [{ nodeKey: "fetch", status: "skipped" }] })).toThrowError(
      expect.objectContaining({ code: "workflow.context.skipped" }),
    );
  });

  it("selects the first successful any_success predecessor in definition order", () => {
    const graph = definition(
      [node("first", "tool"), node("second", "tool"), node("join", "transform")],
      [
        { source: "first", target: "join", joinPolicy: "any_success" },
        { source: "second", target: "join", joinPolicy: "any_success" },
      ],
    );
    const state = context({
      definition: graph,
      nodeKey: "join",
      predecessors: [
        { nodeKey: "second", status: "succeeded", output: { id: "second" }, currentOrdinal: 3 },
        { nodeKey: "first", status: "succeeded", output: { id: "first" }, currentOrdinal: 7 },
      ],
    });

    expect(state.join.policy).toBe("any_success");
    expect(state.join.selected).toEqual({ nodeKey: "first", ordinal: 1, attemptOrdinal: 7 });
    expect(state.nodes).toEqual({
      first: { output: { id: "first" }, ordinal: 1, attemptOrdinal: 7 },
      second: { output: { id: "second" }, ordinal: 2, attemptOrdinal: 3 },
    });
  });

  it("does not choose a predecessor that has not succeeded", () => {
    const graph = definition(
      [node("first", "tool"), node("second", "tool"), node("join", "transform")],
      [
        { source: "first", target: "join", joinPolicy: "any_success" },
        { source: "second", target: "join", joinPolicy: "any_success" },
      ],
    );

    expect(() =>
      context({
        definition: graph,
        nodeKey: "join",
        predecessors: [
          { nodeKey: "first", status: "running" },
          { nodeKey: "second", status: "succeeded", output: { id: "second" } },
        ],
      }),
    ).not.toThrow();
  });

  it("rejects references to ancestors and nested run input at publish time", () => {
    const graph = definition(
      [
        node("root", "tool"),
        node("fetch", "tool"),
        {
          ...node("check", "condition"),
          config: {
            when: { op: "exists", path: "nodes.root.output.id" },
          },
        },
        {
          ...node("transform", "transform"),
          config: { set: { name: "{{ run.input.customer.name }}" } },
          inputMapping: { query: "{{ nodes.fetch.output.query }}" },
        },
      ],
      [
        { source: "root", target: "fetch" },
        { source: "fetch", target: "check" },
        { source: "check", target: "transform" },
      ],
    );

    const issues = validateWorkflowIoReferences(graph);

    expect(issues).toHaveLength(3);
    expect(issues.map((issue) => issue.path)).toEqual([
      ["nodes", 2, "config", "when"],
      ["nodes", 3, "config", "set"],
      ["nodes", 3, "inputMapping"],
    ]);
  });

  it("validates every prompt template and outputMapping root", () => {
    const graph = definition(
      [
        node("fetch", "tool"),
        {
          ...node("agent", "agent"),
          inputMapping: {
            prompt: "First {{ nodes.fetch.output.text }} then {{ nodes.root.output.id }}",
          },
          outputMapping: {
            text: "{{ output.text }}",
            bad: "{{ nodes.fetch.output.id }}",
          },
        },
      ],
      [{ source: "fetch", target: "agent" }],
    );

    expect(validateWorkflowIoReferences(graph)).toEqual([
      expect.objectContaining({
        code: "workflow.context.reference",
        path: ["nodes", 1, "inputMapping"],
      }),
      expect.objectContaining({
        code: "workflow.context.reference",
        path: ["nodes", 1, "outputMapping"],
      }),
    ]);
  });

  it("rejects non-literal output mapping values before publishing", () => {
    const graph = definition(
      [
        {
          ...node("tool", "tool"),
          outputMapping: { nested: { value: "{{ output.id }}" } },
        },
      ],
      [],
    );

    expect(validateWorkflowIoReferences(graph)).toEqual([
      expect.objectContaining({
        code: "workflow.transform.type",
        path: ["nodes", 0, "outputMapping", "nested"],
      }),
    ]);
  });

  it("accepts direct predecessor references in condition, transform, tool, and agent values", () => {
    const graph = definition(
      [
        node("fetch", "tool"),
        {
          ...node("check", "condition"),
          config: {
            when: {
              op: "and",
              args: [
                { op: "exists", path: "nodes.fetch.output.items" },
                { op: "equals", path: "run.input.customer", value: "Ada" },
              ],
            },
          },
        },
        {
          ...node("transform", "transform"),
          config: { set: { first: "{{ nodes.fetch.output.items.0 }}" } },
        },
        {
          ...node("tool", "tool"),
          inputMapping: { query: "{{ nodes.fetch.output.query }}" },
        },
        {
          ...node("agent", "agent"),
          inputMapping: { prompt: "Summarize {{ nodes.fetch.output.text }}" },
        },
      ],
      [
        { source: "fetch", target: "check" },
        { source: "fetch", target: "transform" },
        { source: "fetch", target: "tool" },
        { source: "fetch", target: "agent" },
      ],
    );

    expect(validateWorkflowIoReferences(graph)).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { WorkflowDefinitionV1 } from "./workflow-definition.js";
import {
  canonicalizeWorkflowDefinition,
  parseWorkflowDefinition,
  validateWorkflowDefinition,
  WORKFLOW_DEFINITION_SCHEMA_VERSION,
  WorkflowDefinitionValidationError,
} from "./workflow-definition.js";

function definition(overrides: Partial<WorkflowDefinitionV1> = {}): WorkflowDefinitionV1 {
  return {
    schemaVersion: WORKFLOW_DEFINITION_SCHEMA_VERSION,
    nodes: [
      { nodeKey: "start", type: "agent", config: { prompt: "hi" } },
      { nodeKey: "end", type: "end", config: {} },
    ],
    edges: [{ source: "start", target: "end" }],
    ...overrides,
  };
}

describe("parseWorkflowDefinition", () => {
  it("accepts a minimal acyclic definition", () => {
    const parsed = parseWorkflowDefinition(definition());
    expect(parsed.schemaVersion).toBe(WORKFLOW_DEFINITION_SCHEMA_VERSION);
    expect(parsed.nodes.map((node) => node.nodeKey)).toEqual(["start", "end"]);
  });

  it("rejects an unsupported schema version", () => {
    expect(() => parseWorkflowDefinition({ ...definition(), schemaVersion: 999 })).toThrow(
      WorkflowDefinitionValidationError,
    );
  });

  it("rejects unknown top-level keys", () => {
    expect(() =>
      parseWorkflowDefinition({
        ...definition(),
        surprise: true,
      } as unknown as WorkflowDefinitionV1),
    ).toThrow(WorkflowDefinitionValidationError);
  });

  it("rejects a definition without nodes", () => {
    expect(() => parseWorkflowDefinition({ ...definition(), nodes: [], edges: [] })).toThrow(
      WorkflowDefinitionValidationError,
    );
  });

  it("rejects duplicate nodeKey values", () => {
    const duplicate = definition({
      nodes: [
        { nodeKey: "a", type: "end", config: {} },
        { nodeKey: "a", type: "end", config: {} },
      ],
      edges: [],
    });
    expect(() => parseWorkflowDefinition(duplicate)).toThrow(WorkflowDefinitionValidationError);
  });

  it("rejects an edge that references an unknown source node", () => {
    expect(() =>
      parseWorkflowDefinition(definition({ edges: [{ source: "ghost", target: "end" }] })),
    ).toThrow(WorkflowDefinitionValidationError);
  });

  it("rejects an edge that references an unknown target node", () => {
    expect(() =>
      parseWorkflowDefinition(definition({ edges: [{ source: "start", target: "ghost" }] })),
    ).toThrow(WorkflowDefinitionValidationError);
  });

  it("rejects a self loop edge at the structural level too", () => {
    const loop = definition({
      nodes: [{ nodeKey: "a", type: "end", config: {} }],
      edges: [{ source: "a", target: "a" }],
    });
    expect(() => parseWorkflowDefinition(loop)).toThrow(WorkflowDefinitionValidationError);
  });

  it("rejects sensitive values nested inside node config", () => {
    const secret = definition({
      nodes: [{ nodeKey: "a", type: "tool", config: { nested: { apiKey: "sk-leaked" } } }],
      edges: [],
    });
    let error: unknown;
    try {
      parseWorkflowDefinition(secret);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(WorkflowDefinitionValidationError);
    expect(
      (error as WorkflowDefinitionValidationError).issues.some(
        (issue) => issue.code === "sensitive_field",
      ),
    ).toBe(true);
  });

  it("allows benign id/ref fields that merely look sensitive by suffix", () => {
    const benign = definition({
      nodes: [
        { nodeKey: "a", type: "tool", config: { connectionId: "conn_1", secretRef: "ref_1" } },
      ],
      edges: [],
    });
    expect(() => parseWorkflowDefinition(benign)).not.toThrow();
  });
});

describe("validateWorkflowDefinition", () => {
  it("passes an acyclic, fully reachable graph", () => {
    expect(validateWorkflowDefinition(definition()).status).toBe("ok");
  });

  it.each(["parallel", "join", "notification", "webhook"] as const)(
    "blocks a %s node that the first phase does not execute",
    (type) => {
      const report = validateWorkflowDefinition(
        definition({
          nodes: [
            { nodeKey: "start", type, config: {} },
            { nodeKey: "end", type: "end", config: {} },
          ],
          edges: [{ source: "start", target: "end" }],
        }),
      );
      expect(report.status).toBe("blocked");
      expect(report.issues).toContainEqual(
        expect.objectContaining({ code: "unsupported_node_type", path: ["nodes", 0, "type"] }),
      );
    },
  );

  it("blocks a cycle", () => {
    const cyclic = definition({
      nodes: [
        { nodeKey: "a", type: "end", config: {} },
        { nodeKey: "b", type: "end", config: {} },
      ],
      edges: [
        { source: "a", target: "b" },
        { source: "b", target: "a" },
      ],
    });
    const report = validateWorkflowDefinition(cyclic);
    expect(report.status).toBe("blocked");
    expect(report.issues.some((issue) => issue.code === "graph_cycle")).toBe(true);
  });

  it("blocks an isolated node that participates in no edge", () => {
    const isolated = definition({
      nodes: [
        { nodeKey: "a", type: "end", config: {} },
        { nodeKey: "orphan", type: "end", config: {} },
      ],
      edges: [],
    });
    expect(validateWorkflowDefinition(isolated).status).toBe("blocked");
  });

  it("blocks a node that is not reachable from any root", () => {
    const unreachable = definition({
      nodes: [
        { nodeKey: "root", type: "end", config: {} },
        { nodeKey: "mid", type: "end", config: {} },
        { nodeKey: "leaf", type: "end", config: {} },
      ],
      edges: [
        { source: "root", target: "mid" },
        { source: "mid", target: "root" },
      ],
    });
    const report = validateWorkflowDefinition(unreachable);
    expect(report.status).toBe("blocked");
    expect(report.issues.some((issue) => issue.code === "unreachable_node")).toBe(true);
  });

  it("blocks a chain deeper than the maximum depth", () => {
    const depth = 60;
    const nodes = Array.from({ length: depth }, (_, index) => ({
      nodeKey: `n${index}`,
      type: "end" as const,
      config: {},
    }));
    const edges = Array.from({ length: depth - 1 }, (_, index) => ({
      source: `n${index}`,
      target: `n${index + 1}`,
    }));
    expect(validateWorkflowDefinition(definition({ nodes, edges })).status).toBe("blocked");
  });

  it("accepts an approval node with a business risk or with the level omitted", () => {
    const named = definition({
      nodes: [
        { nodeKey: "gate", type: "approval", config: { riskLevel: "FINANCIAL" } },
        { nodeKey: "end", type: "end", config: {} },
      ],
      edges: [{ source: "gate", target: "end" }],
    });
    const omitted = definition({
      nodes: [
        { nodeKey: "gate", type: "approval", config: {} },
        { nodeKey: "end", type: "end", config: {} },
      ],
      edges: [{ source: "gate", target: "end" }],
    });
    expect(validateWorkflowDefinition(named).status).toBe("ok");
    expect(validateWorkflowDefinition(omitted).status).toBe("ok");
  });

  it("blocks an approval node whose risk level is not a business risk", () => {
    const report = validateWorkflowDefinition(
      definition({
        nodes: [
          { nodeKey: "gate", type: "approval", config: { riskLevel: "low" } },
          { nodeKey: "end", type: "end", config: {} },
        ],
        edges: [{ source: "gate", target: "end" }],
      }),
    );
    expect(report.status).toBe("blocked");
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "approval_risk",
        path: ["nodes", 0, "config", "riskLevel"],
      }),
    );
  });

  it("allows condition branches where only the taken branch is followed", () => {
    const branched = definition({
      nodes: [
        { nodeKey: "check", type: "condition", config: {} },
        { nodeKey: "yes", type: "end", config: {} },
        { nodeKey: "no", type: "end", config: {} },
      ],
      edges: [
        { source: "check", target: "yes", when: "yes" },
        { source: "check", target: "no", when: "no" },
      ],
    });
    expect(validateWorkflowDefinition(branched).status).toBe("ok");
  });
});

describe("canonicalizeWorkflowDefinition", () => {
  it("strips canvas coordinates and ignores node/edge array order for identity", () => {
    const withCoords = definition({
      nodes: [
        { nodeKey: "start", type: "agent", config: { prompt: "hi" }, ui: { x: 10, y: 20 } },
        { nodeKey: "end", type: "end", config: {} },
      ],
    });
    const reordered = definition({
      nodes: [
        { nodeKey: "end", type: "end", config: {} },
        { nodeKey: "start", type: "agent", config: { prompt: "hi" }, ui: { x: 999, y: -5 } },
      ],
      edges: [{ source: "start", target: "end" }],
    });
    expect(canonicalizeWorkflowDefinition(withCoords)).toEqual(
      canonicalizeWorkflowDefinition(reordered),
    );
  });

  it("preserves stable nodeKey identity while sorting deterministically", () => {
    const canonical = canonicalizeWorkflowDefinition(
      definition({
        nodes: [
          { nodeKey: "zeta", type: "end", config: {} },
          { nodeKey: "alpha", type: "end", config: {} },
        ],
        edges: [{ source: "alpha", target: "zeta" }],
      }),
    );
    expect(canonical.nodes.map((node) => node.nodeKey)).toEqual(["alpha", "zeta"]);
    expect(canonical.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      "alpha->zeta",
    ]);
    expect(canonical.nodes.every((node) => node.ui === undefined)).toBe(true);
  });

  it("round-trips through parse without changing the canonical form", () => {
    const original = definition();
    expect(canonicalizeWorkflowDefinition(parseWorkflowDefinition(original))).toEqual(
      canonicalizeWorkflowDefinition(original),
    );
  });
});

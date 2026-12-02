import type { WorkflowDefinitionV1 } from "@ella/contracts";
import { WORKFLOW_DEFINITION_SCHEMA_VERSION } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  workflowDefinitionCanonicalJson,
  workflowDefinitionDigest,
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

describe("workflowDefinitionCanonicalJson", () => {
  it("matches an independently authored, key-sorted, ui-stripped JSON string", () => {
    // Hand-authored expectation: top-level keys sorted (edges, nodes, schemaVersion),
    // nodes sorted by nodeKey (end before start), each node's keys sorted
    // (config, nodeKey, type), and canvas `ui` omitted.
    const expected =
      '{"edges":[{"source":"start","target":"end"}],"nodes":[{"config":{},"nodeKey":"end","type":"end"},{"config":{"prompt":"hi"},"nodeKey":"start","type":"agent"}],"schemaVersion":1}';
    expect(workflowDefinitionCanonicalJson(definition())).toBe(expected);
  });
});

describe("workflowDefinitionDigest", () => {
  it("is stable for equivalent definitions regardless of array order or canvas coordinates", () => {
    const baseline = definition();
    const reordered = definition({
      nodes: [
        { nodeKey: "end", type: "end", config: {} },
        {
          nodeKey: "start",
          type: "agent",
          config: { prompt: "hi" },
          ui: { x: 50, y: 60 },
        },
      ],
    });
    expect(workflowDefinitionDigest(baseline)).toBe(workflowDefinitionDigest(reordered));
  });

  it("changes when the graph structure changes", () => {
    const baseline = definition();
    const extended = definition({
      nodes: [
        { nodeKey: "start", type: "agent", config: { prompt: "hi" } },
        { nodeKey: "mid", type: "transform", config: {} },
        { nodeKey: "end", type: "end", config: {} },
      ],
      edges: [
        { source: "start", target: "mid" },
        { source: "mid", target: "end" },
      ],
    });
    expect(workflowDefinitionDigest(baseline)).not.toBe(workflowDefinitionDigest(extended));
  });

  it("matches the sha256 of the independently authored canonical JSON", () => {
    // Expected value computed outside the unit under test:
    //   printf '%s' '<canonical json>' | shasum -a 256
    expect(workflowDefinitionDigest(definition())).toBe(
      "sha256:852e9935877b1cba855201436e94abb80aff3e9d3aad9a342ce07ae162877ccf",
    );
  });

  it("always uses the sha256 prefix and 64 lowercase hex characters", () => {
    expect(workflowDefinitionDigest(definition())).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});

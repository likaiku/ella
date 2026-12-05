import type { WorkflowDefinition } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  assertWorkflowDefinitionWithinQuota,
  assertWorkflowPayloadWithinQuota,
  assertWorkflowRunConcurrency,
  DEFAULT_WORKFLOW_QUOTA,
  resolveWorkflowQuota,
  workflowJsonByteSize,
} from "./workflow-quota.js";

function definitionOf(
  nodes: WorkflowDefinition["nodes"],
  edges: WorkflowDefinition["edges"] = [],
): WorkflowDefinition {
  return { schemaVersion: 1, nodes, edges };
}

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe("workflow quotas", () => {
  it("lets a Space override its organization, which overrides the rollout defaults", () => {
    const quota = resolveWorkflowQuota(
      { maxNodes: 10, maxConcurrentRuns: 4 },
      { maxNodes: 5, maxPayloadBytes: 1_000 },
    );

    expect(quota.maxNodes).toBe(5);
    expect(quota.maxConcurrentRuns).toBe(4);
    expect(quota.maxPayloadBytes).toBe(1_000);
    expect(quota.maxRunDurationMs).toBe(DEFAULT_WORKFLOW_QUOTA.maxRunDurationMs);
  });

  it("rejects a definition with more nodes than the Space allows", () => {
    const definition = definitionOf([
      { nodeKey: "a", type: "end", config: {} },
      { nodeKey: "b", type: "end", config: {} },
    ]);

    expect(
      codeOf(() =>
        assertWorkflowDefinitionWithinQuota(definition, {
          ...DEFAULT_WORKFLOW_QUOTA,
          maxNodes: 1,
        }),
      ),
    ).toBe("workflow.quota.nodes");
  });

  it("rejects a declared delay or timeout budget longer than a run may last", () => {
    const definition = definitionOf([
      { nodeKey: "wait", type: "delay", config: { delayMs: 900 } },
      { nodeKey: "slow", type: "agent", config: {}, timeoutMs: 500 },
    ]);

    expect(
      codeOf(() =>
        assertWorkflowDefinitionWithinQuota(definition, {
          ...DEFAULT_WORKFLOW_QUOTA,
          maxRunDurationMs: 1_000,
        }),
      ),
    ).toBe("workflow.quota.duration");
  });

  it("rejects a definition or input payload larger than the Space allows", () => {
    const definition = definitionOf([
      { nodeKey: "a", type: "transform", config: { set: { text: "x".repeat(200) } } },
    ]);

    expect(
      codeOf(() =>
        assertWorkflowDefinitionWithinQuota(definition, {
          ...DEFAULT_WORKFLOW_QUOTA,
          maxPayloadBytes: 80,
        }),
      ),
    ).toBe("workflow.quota.payload");
    expect(
      codeOf(() =>
        assertWorkflowPayloadWithinQuota(
          { text: "x".repeat(200) },
          {
            ...DEFAULT_WORKFLOW_QUOTA,
            maxPayloadBytes: 80,
          },
          "workflow.quota.payload",
        ),
      ),
    ).toBe("workflow.quota.payload");
  });

  it("rejects a start once the Space is at its concurrent-run limit", () => {
    expect(
      codeOf(() =>
        assertWorkflowRunConcurrency(3, { ...DEFAULT_WORKFLOW_QUOTA, maxConcurrentRuns: 3 }),
      ),
    ).toBe("workflow.quota.concurrency");
    expect(() =>
      assertWorkflowRunConcurrency(2, { ...DEFAULT_WORKFLOW_QUOTA, maxConcurrentRuns: 3 }),
    ).not.toThrow();
  });

  it("measures payloads as UTF-8 JSON bytes", () => {
    expect(workflowJsonByteSize(undefined)).toBe(0);
    expect(workflowJsonByteSize({ a: 1 })).toBe(new TextEncoder().encode('{"a":1}').byteLength);
  });
});

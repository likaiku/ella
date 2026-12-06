import type {
  WorkflowDefinitionV1,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeType,
  WorkflowValidationStatus,
} from "@ella/contracts";
import { WORKFLOW_EXECUTABLE_NODE_TYPES } from "@ella/contracts";
import type { Edge, Node } from "@xyflow/react";
import { MarkerType } from "@xyflow/react";

export type WorkflowNodeData = {
  node: WorkflowNode;
  issue?: boolean;
};

export type WorkflowFlowNode = Node<WorkflowNodeData, "workflow">;
export type WorkflowFlowEdge = Edge<{ when?: string; joinPolicy?: "all_success" | "any_success" }>;

export const WORKFLOW_BUILDER_NODE_TYPES: readonly WorkflowNodeType[] =
  WORKFLOW_EXECUTABLE_NODE_TYPES;

const NODE_WIDTH = 208;
const COLUMN_GAP = 96;

/** Where a node without a saved position is drawn: a column grid that keeps identities stable. */
function fallbackPosition(index: number): { x: number; y: number } {
  return { x: 56 + (index % 3) * (NODE_WIDTH + COLUMN_GAP), y: 56 + Math.floor(index / 3) * 132 };
}

export function edgeId(edge: Pick<WorkflowEdge, "source" | "target" | "when">, index = 0): string {
  return `${edge.source}->${edge.target}${edge.when ? `?${edge.when}` : ""}#${index}`;
}

export function definitionToFlow(definition: WorkflowDefinitionV1): {
  nodes: WorkflowFlowNode[];
  edges: WorkflowFlowEdge[];
} {
  return {
    nodes: definition.nodes.map((node, index) => ({
      id: node.nodeKey,
      type: "workflow" as const,
      position: node.ui ?? fallbackPosition(index),
      data: { node },
    })),
    edges: definition.edges.map((edge, index) => ({
      id: edgeId(edge, index),
      source: edge.source,
      target: edge.target,
      type: "smoothstep",
      markerEnd: { type: MarkerType.ArrowClosed },
      label: edge.when === "true" ? "true" : edge.when === "false" ? "false" : undefined,
      data: { when: edge.when, joinPolicy: edge.joinPolicy },
    })),
  };
}

/**
 * The definition a canvas currently expresses. Node identity is the React Flow id (the stable
 * nodeKey), so dragging a node only changes its saved position.
 */
export function flowToDefinition(
  nodes: readonly WorkflowFlowNode[],
  edges: readonly WorkflowFlowEdge[],
  base: Omit<WorkflowDefinitionV1, "nodes" | "edges">,
): WorkflowDefinitionV1 {
  return {
    ...base,
    nodes: nodes.map((node) => ({
      ...node.data.node,
      nodeKey: node.id,
      ui: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
    })),
    edges: edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      ...(edge.data?.when ? { when: edge.data.when } : {}),
      ...(edge.data?.joinPolicy ? { joinPolicy: edge.data.joinPolicy } : {}),
    })),
  };
}

/** A unused node key for a new node of this type, never derived from a canvas position. */
export function nextNodeKey(definition: WorkflowDefinitionV1, type: WorkflowNodeType): string {
  const used = new Set(definition.nodes.map((node) => node.nodeKey));
  for (let index = 1; ; index += 1) {
    const key = `${type}-${index}`;
    if (!used.has(key)) return key;
  }
}

function defaultConfig(type: WorkflowNodeType): Record<string, unknown> {
  if (type === "condition") return { when: { op: "exists", path: "value" } };
  if (type === "transform") return { set: {} };
  if (type === "delay") return { delayMs: 60_000 };
  if (type === "approval") return { riskLevel: "HIGH_RISK_WRITE" };
  return {};
}

/** Draws a new node beside the widest column so it never lands on top of another node. */
export function addNodeToFlow(
  nodes: readonly WorkflowFlowNode[],
  definition: WorkflowDefinitionV1,
  type: WorkflowNodeType,
): { nodes: WorkflowFlowNode[]; node: WorkflowFlowNode } {
  const rightmost = nodes.reduce((max, node) => Math.max(max, node.position.x), 0);
  const nodeKey = nextNodeKey(definition, type);
  const node: WorkflowFlowNode = {
    id: nodeKey,
    type: "workflow",
    position: { x: rightmost + NODE_WIDTH + COLUMN_GAP, y: 56 },
    data: { node: { nodeKey, type, config: defaultConfig(type) } },
  };
  return { nodes: [...nodes, node], node };
}

/** The node a validation issue points at, so the canvas can focus it. */
export function issueNodeKey(
  definition: WorkflowDefinitionV1,
  path: readonly (string | number)[],
): string | undefined {
  const [collection, index] = path;
  if (typeof index !== "number") return undefined;
  if (collection === "nodes") return definition.nodes[index]?.nodeKey;
  if (collection === "edges") return definition.edges[index]?.source;
  return undefined;
}

export function nodeKeysWithIssues(
  definition: WorkflowDefinitionV1,
  issues: readonly { path: readonly (string | number)[] }[],
): Set<string> {
  const keys = new Set<string>();
  for (const issue of issues) {
    const key = issueNodeKey(definition, issue.path);
    if (key) keys.add(key);
  }
  return keys;
}

export function validationBlocksPublish(status: WorkflowValidationStatus): boolean {
  return status !== "ok";
}

/** The graph a brand-new workflow opens with: one agent feeding an end node. */
export function starterWorkflowDefinition(): WorkflowDefinitionV1 {
  return {
    schemaVersion: 1,
    ioVersion: 2,
    nodes: [
      { nodeKey: "agent-1", type: "agent", config: {}, ui: { x: 64, y: 96 } },
      { nodeKey: "end-1", type: "end", config: {}, ui: { x: 400, y: 96 } },
    ],
    edges: [{ source: "agent-1", target: "end-1" }],
  };
}

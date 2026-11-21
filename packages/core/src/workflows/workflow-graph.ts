/**
 * Which steps of a workflow graph may start.
 *
 * A workflow is a graph of agent, model, condition, approval, and output nodes.
 * A node starts when every input that still applies has completed. A condition
 * keeps only the branch it answered. A failed step or a rejected approval stops
 * the run. A loop runs its entry again once a node before it finishes a newer step.
 */

export type WorkflowNodeKind = "agent" | "model" | "condition" | "approval" | "output";

export type WorkflowNode = {
  id: string;
  kind: WorkflowNodeKind;
  x: number;
  y: number;
};

export type WorkflowEdge = {
  source: string;
  target: string;
  /** Set only on an edge that leaves a condition. */
  when?: "yes" | "no";
};

export type WorkflowStep = {
  nodeId: string;
  status: "completed" | "failed" | "rejected";
  answer?: "yes" | "no";
  /** Increases for every new step in the run, so a later step outranks an earlier one. */
  revision: number;
};

export type WorkflowGraph = {
  nodes: readonly WorkflowNode[];
  edges: readonly WorkflowEdge[];
};

type EdgeState = "satisfied" | "excluded" | "waiting";

function latestSteps(steps: readonly WorkflowStep[]) {
  const latest = new Map<string, WorkflowStep>();
  for (const step of steps) {
    const previous = latest.get(step.nodeId);
    if (!previous || step.revision > previous.revision) latest.set(step.nodeId, step);
  }
  return latest;
}

function reaches(
  edges: readonly WorkflowEdge[],
  from: string,
  to: string,
  seen: Set<string>,
): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  for (const edge of edges) {
    if (edge.source === from && reaches(edges, edge.target, to, seen)) return true;
  }
  return false;
}

function leftmost(nodes: readonly WorkflowNode[]) {
  return (
    [...nodes].sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id))[0]?.id ?? null
  );
}

/**
 * For each node in a cycle, the loop entry. An edge into that entry from inside
 * the cycle is the back edge; the other edges in the cycle stay forward.
 */
function loopEntries(graph: WorkflowGraph) {
  const entryOf = new Map<string, string>();
  const seen = new Set<string>();
  for (const node of graph.nodes) {
    if (seen.has(node.id)) continue;
    const group = graph.nodes.filter(
      (other) =>
        reaches(graph.edges, node.id, other.id, new Set()) &&
        reaches(graph.edges, other.id, node.id, new Set()),
    );
    if (group.length < 2) continue;
    for (const member of group) seen.add(member.id);
    const ids = group.map((member) => member.id);
    const entry = workflowLoopEntry(graph, ids) ?? leftmost(group);
    if (!entry) continue;
    for (const member of group) entryOf.set(member.id, entry);
  }
  return entryOf;
}

function backEdge(entryOf: ReadonlyMap<string, string>, edge: WorkflowEdge) {
  const entry = entryOf.get(edge.target);
  return entry === edge.target && entryOf.get(edge.source) === entry;
}

function edgeState(
  nodes: ReadonlyMap<string, WorkflowNode>,
  latest: ReadonlyMap<string, WorkflowStep>,
  edge: WorkflowEdge,
): EdgeState {
  const step = latest.get(edge.source);
  if (step?.status !== "completed") return "waiting";
  if (nodes.get(edge.source)?.kind === "condition") {
    return edge.when === step.answer ? "satisfied" : "excluded";
  }
  return "satisfied";
}

/** A failed step or a rejected approval ends the run, so nothing else starts. */
export function workflowRunStopped(steps: readonly WorkflowStep[]) {
  return steps.some((step) => step.status === "failed" || step.status === "rejected");
}

/**
 * The entry of a loop: the node an edge from outside the group reaches.
 * Several entries resolve to the leftmost, then the topmost.
 */
export function workflowLoopEntry(graph: WorkflowGraph, memberIds: readonly string[]) {
  const members = new Set(memberIds);
  const entries = graph.nodes.filter(
    (node) =>
      members.has(node.id) &&
      graph.edges.some((edge) => edge.target === node.id && !members.has(edge.source)),
  );
  entries.sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id));
  return entries[0]?.id ?? null;
}

/** Node ids that may start on this pass, in graph order. */
export function readyWorkflowNodes(graph: WorkflowGraph, steps: readonly WorkflowStep[]) {
  if (workflowRunStopped(steps)) return [];
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const latest = latestSteps(steps);
  const entryOf = loopEntries(graph);
  const incoming = new Map<string, WorkflowEdge[]>(graph.nodes.map((node) => [node.id, []]));
  for (const edge of graph.edges) incoming.get(edge.target)?.push(edge);

  const ready: string[] = [];
  for (const node of graph.nodes) {
    const edgesIn = incoming.get(node.id) ?? [];
    const forward = edgesIn.filter((edge) => !backEdge(entryOf, edge));
    const mine = latest.get(node.id);
    const retrigger = edgesIn.some((edge) => {
      if (edgeState(nodes, latest, edge) !== "satisfied") return false;
      return (latest.get(edge.source)?.revision ?? 0) > (mine?.revision ?? 0);
    });
    // A loop head is only reached by a back edge the first time, so it starts on its own.
    if (forward.length === 0) {
      if (!mine || retrigger) ready.push(node.id);
      continue;
    }
    const states = forward.map((edge) => ({
      edge,
      state: edgeState(nodes, latest, edge),
    }));
    const required = states.filter((item) => item.state !== "excluded");
    if (required.length === 0 || required.some((item) => item.state === "waiting")) continue;
    const inputRevision = required.reduce(
      (revision, item) => Math.max(revision, latest.get(item.edge.source)?.revision ?? 0),
      0,
    );
    if (!mine || retrigger || inputRevision > mine.revision) ready.push(node.id);
  }
  return ready;
}

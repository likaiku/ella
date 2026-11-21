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
  /** Started work is not offered again until it completes. */
  status: "started" | "completed" | "failed" | "rejected";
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

function outgoing(edges: readonly WorkflowEdge[]) {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    const targets = next.get(edge.source);
    if (targets) targets.push(edge.target);
    else next.set(edge.source, [edge.target]);
  }
  return next;
}

function reachableFrom(next: ReadonlyMap<string, readonly string[]>, start: string) {
  const seen = new Set<string>();
  const pending = [start];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined || seen.has(node)) continue;
    seen.add(node);
    const targets = next.get(node);
    if (targets) pending.push(...targets);
  }
  return seen;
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
  const next = outgoing(graph.edges);
  const reach = new Map<string, Set<string>>();
  const reachable = (id: string) => {
    const cached = reach.get(id);
    if (cached) return cached;
    const seen = reachableFrom(next, id);
    reach.set(id, seen);
    return seen;
  };
  const entryOf = new Map<string, string>();
  const seen = new Set<string>();
  for (const node of graph.nodes) {
    if (seen.has(node.id)) continue;
    const fromHere = reachable(node.id);
    const group = graph.nodes.filter(
      (other) => fromHere.has(other.id) && reachable(other.id).has(node.id),
    );
    if (group.length < 2) continue;
    for (const member of group) seen.add(member.id);
    const entry = workflowLoopEntry(
      graph,
      group.map((member) => member.id),
    );
    const chosen = entry ?? leftmost(group);
    if (!chosen) continue;
    for (const member of group) entryOf.set(member.id, chosen);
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

function conditionDidNotAnswer(graph: WorkflowGraph, steps: readonly WorkflowStep[]) {
  const latest = latestSteps(steps);
  const kinds = new Map(graph.nodes.map((node) => [node.id, node.kind]));
  for (const step of latest.values()) {
    if (kinds.get(step.nodeId) !== "condition" || step.status !== "completed") continue;
    if (step.answer !== "yes" && step.answer !== "no") return true;
  }
  return false;
}

/** A failed step, a rejected approval, or a condition with no branch ends the run. */
export function workflowRunStopped(steps: readonly WorkflowStep[], graph?: WorkflowGraph) {
  if (steps.some((step) => step.status === "failed" || step.status === "rejected")) return true;
  return graph ? conditionDidNotAnswer(graph, steps) : false;
}

/** A cycle with no condition has no branch that can end it. */
export function workflowHasOpenLoop(graph: WorkflowGraph) {
  const entryOf = loopEntries(graph);
  const groups = new Map<string, WorkflowNode[]>();
  for (const node of graph.nodes) {
    const entry = entryOf.get(node.id);
    if (!entry) continue;
    const group = groups.get(entry);
    if (group) group.push(node);
    else groups.set(entry, [node]);
  }
  for (const group of groups.values()) {
    if (!group.some((node) => node.kind === "condition")) return true;
  }
  return false;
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
  if (workflowRunStopped(steps, graph)) return [];
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const latest = latestSteps(steps);
  const entryOf = loopEntries(graph);
  const incoming = new Map<string, WorkflowEdge[]>(graph.nodes.map((node) => [node.id, []]));
  for (const edge of graph.edges) incoming.get(edge.target)?.push(edge);

  const ready: string[] = [];
  for (const node of graph.nodes) {
    const edgesIn = incoming.get(node.id) ?? [];
    const mine = latest.get(node.id);
    // A step that has started keeps its inputs; a newer one can start after it completes.
    if (mine?.status === "started") continue;
    const mineRevision = mine?.revision ?? 0;
    const states = edgesIn.map((edge) => ({
      edge,
      state: edgeState(nodes, latest, edge),
    }));
    const retrigger = states.some(
      (item) =>
        item.state === "satisfied" && (latest.get(item.edge.source)?.revision ?? 0) > mineRevision,
    );
    const forward = states.filter((item) => !backEdge(entryOf, item.edge));
    // A loop head is only reached by a back edge the first time, so it starts on its own.
    if (forward.length === 0) {
      if (!mine || retrigger) ready.push(node.id);
      continue;
    }
    const required = forward.filter((item) => item.state !== "excluded");
    if (required.length === 0 || required.some((item) => item.state === "waiting")) continue;
    if (!mine || retrigger) ready.push(node.id);
  }
  return ready;
}

import type {
  RunToolPolicySnapshot,
  ToolDestination,
  ToolPolicyDecision,
  ToolPolicyRequest,
} from "@ella/adapter-kit";
import { resolveActionApprovalDetail } from "@ella/core";

function argumentValue(args: Readonly<Record<string, unknown>>, path: string): unknown {
  let value: unknown = args;
  for (const part of path.split(".")) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function destinationTarget(value: unknown): string | null {
  if (typeof value === "string") return value.trim() ? value : null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function resolveDestinationGroup(
  destinations: readonly ToolDestination[],
  args: Readonly<Record<string, unknown>>,
  allowOmittedArgument: boolean,
): string | null {
  if (destinations.length === 0) return "none";
  if (destinations.length === 1 && destinations[0]?.kind === "none") return "none";
  const resolved = destinations.map((destination) => {
    if (destination.kind === "none") return null;
    const name = destination.kind === "external_service" ? destination.service : destination.kind;
    if (!name) return null;
    // An optional argument the call left out targets the declared base scope: the whole
    // workspace or the named service. That is broader than a path inside it, so it never grants
    // more than asked, and it keeps a tool whose destination is optional callable. A value that
    // is present but not a scalar id stays unresolved rather than silently widening. Alternatives
    // are selection paths, so a group whose choosing argument is absent was not selected.
    if (destination.argument) {
      const raw = argumentValue(args, destination.argument);
      if (raw === undefined || raw === null) return allowOmittedArgument ? name : null;
      const target = destinationTarget(raw);
      return target ? `${name}/${target}` : null;
    }
    const target = destinationTarget(destination.id);
    return target ? `${name}/${target}` : name;
  });
  return resolved.every((value) => value !== null) ? resolved.join(",") : null;
}

function resolvedDestination(request: ToolPolicyRequest): string | null {
  if (request.route?.connectorId && request.route.resourceId) {
    // A resource without a revision is still the one resource the call reaches.
    return request.route.resourceRevision === undefined
      ? `${request.route.connectorId}/${request.route.resourceId}`
      : `${request.route.connectorId}/${request.route.resourceId}@${request.route.resourceRevision}`;
  }
  const required = resolveDestinationGroup(request.destinations, request.args, true);
  if (!required) return null;
  if (request.destinationAlternatives) {
    return (
      request.destinationAlternatives
        .map((group) => resolveDestinationGroup(group, request.args, false))
        .find((destination) => destination !== null) ?? null
    );
  }
  return required;
}

/** Pure authorization floor. The runtime's existing gate may make this stricter, never looser. */
export function evaluateToolPolicy(
  snapshot: RunToolPolicySnapshot,
  request: ToolPolicyRequest,
): ToolPolicyDecision {
  const destination = resolvedDestination(request);
  const base = { policyVersion: snapshot.policyVersion, destination: destination ?? "unresolved" };
  if (request.control) {
    return { ...base, decision: "allow", reasonCode: "side_effect_free_control" };
  }
  // A builtin or skill that changes something without declaring it is a broken or unclassified
  // capability, so it cannot run. Tools reached through a connected protocol (MCP, OpenAPI,
  // GraphQL, integration) cannot declare an effect in their manifest, so their calls carry
  // `unknown`; they leave through a connector route, where the runtime's own taxonomy makes every
  // one consequential (`connectorToolRequiresApproval`), so this floor defers to that gate rather
  // than refusing the whole connector surface.
  const source = request.provenance.source;
  if (request.effect === "unknown" && (source === "builtin" || source === "skill")) {
    return { ...base, decision: "deny", reasonCode: "unknown_effect" };
  }
  if (!destination) return { ...base, decision: "deny", reasonCode: "destination_missing" };
  const resolved = resolveActionApprovalDetail({
    toolName: request.toolName,
    toolAliases: request.route?.toolName ? [request.route.toolName] : undefined,
    connectorKind: request.connectorKind,
    site: request.site,
    rules: snapshot.rules,
  });
  if (resolved.decision === "deny") {
    return { ...base, decision: "deny", reasonCode: "approval_rule" };
  }
  if (resolved.decision === "ask") {
    return { ...base, decision: "ask", reasonCode: "approval_rule" };
  }
  // Risk is not an approval rule by itself. The runtime's own taxonomy decides which calls ask
  // (`toolRequiresApproval`, outside-run triggers, payments, new sites), and it exempts tools whose
  // effect runs under another gate: a delegated helper's calls are each gated and audited on their
  // own, so asking for the delegation itself would only block the work the owner asked for.
  return {
    ...base,
    decision: "allow",
    reasonCode: resolved.source === "always_allow" ? "approval_rule" : "risk_allowed",
  };
}

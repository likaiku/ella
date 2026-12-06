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
  const resolved = destinations.map((destination): string | null | undefined => {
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
      // A conditional dimension belongs only to the other variants. Its absence, or an empty
      // value under the matching condition, is omitted rather than making the whole group
      // unresolved. A non-empty value still resolves and is bound to the call.
      const omitWhen = destination.omitWhen;
      const conditionValue = omitWhen ? argumentValue(args, omitWhen.argument) : undefined;
      const omittedUnderCondition =
        omitWhen !== undefined &&
        typeof conditionValue === "string" &&
        omitWhen.values.includes(conditionValue);
      if (raw === undefined || raw === null) {
        if (allowOmittedArgument) return name;
        return omittedUnderCondition ? undefined : null;
      }
      if (omittedUnderCondition && typeof raw === "string" && !raw.trim()) return undefined;
      if (destination.kind === "workspace" && typeof raw === "string" && !raw.trim()) return name;
      const target = destinationTarget(raw);
      return target ? `${name}/${target}` : null;
    }
    const target = destinationTarget(destination.id);
    return target ? `${name}/${target}` : name;
  });
  if (resolved.some((value) => value === null)) return null;
  const targets = resolved.filter((value): value is string => value !== undefined);
  return targets.length > 0 ? targets.join(",") : null;
}

function resolvedDestination(request: ToolPolicyRequest): string | null {
  const destination = (() => {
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
          .find((value) => value !== null) ?? null
      );
    }
    return required;
  })();
  if (!destination) return null;
  return request.browserPageUrl
    ? `${destination},browser-page/${request.browserPageUrl}`
    : destination;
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
  if (request.effect === "unknown") {
    const provenance = request.provenance;
    const contradictoryMcpAnnotations =
      provenance.source === "mcp" &&
      provenance.annotations.readOnlyHint === true &&
      provenance.annotations.destructiveHint === true;
    if (contradictoryMcpAnnotations) {
      return { ...base, decision: "deny", reasonCode: "unknown_effect" };
    }
    const declaredReadOnly =
      request.readOnly ??
      (provenance.source === "mcp" && provenance.annotations.readOnlyHint === true);
    if (request.readOnly !== true && !declaredReadOnly) {
      return { ...base, decision: "deny", reasonCode: "unknown_effect" };
    }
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

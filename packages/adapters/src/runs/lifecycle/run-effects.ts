import type { ToolApprovalRequestBinding } from "@ella/adapter-kit";
import { CATALOG_APPROVAL_TOOL } from "@ella/contracts";
import {
  isToolEffectIdempotencyKey,
  legacyScopedToolEffectIdempotencyKey,
  stableJsonValue,
} from "@ella/core/node/approval-effect-key";
import type { Prisma } from "@ella/db";
import { assertRunCanWriteHistory, RUN_TURN_CHECKPOINT_KIND } from "@ella/db";
import {
  boundDirectApprovalDetails,
  catalogApprovalConnectorId,
  catalogApprovalDetails,
  catalogApprovalInnerArgs,
  catalogExecuteToolName,
  catalogIdForRoute,
  claimApprovedEffect,
  claimIntendedEffect,
  parseCatalogApprovalTarget,
} from "../../approvals/approval-effect.js";
import { USE_TOOL } from "../../tools/builtin.tool-definition.js";
import { uniquifyInstalledToolName } from "../../tools/lazy-tool-catalog.js";
import { APPROVAL_CONTINUATION_LEAD } from "../assembly/approval-continuation.prompt.js";
import { runLeaseFor } from "../assembly/run-messages.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";

/** Effects that got past the approval gate: approved, allowed by a rule or review, or run. */
export const PASSED_EFFECT_STATUSES = ["approved", "executing", "uncertain", "completed"];

export const APPROVED_EFFECT_REPLAY_ORDER = [{ createdAt: "asc" as const }, { id: "asc" as const }];

export { CATALOG_APPROVAL_TOOL } from "@ella/contracts";

export function approvalReplayEffectToolName(
  liveName: string,
  approvedName: string | undefined,
  sameBoundResource: boolean,
): string {
  return sameBoundResource && approvedName ? approvedName : liveName;
}

export function buildApprovalContinuation(
  approvedEffects: readonly { kind: string; request: unknown }[],
  formatRequest: (request: unknown) => string,
  options?: { exposedToolNames?: ReadonlySet<string> },
): string | undefined {
  if (approvedEffects.length === 0) return undefined;
  const calls = approvedEffects.map((effect) => {
    const catalog = catalogApprovalDetails(effect.request, CATALOG_APPROVAL_TOOL);
    if (catalog) {
      const exposed = options?.exposedToolNames;
      const renamedMcpWrapper = catalogExecuteToolName("mcp");
      const wrapper =
        exposed &&
        catalog.toolName === "mcp_execute_tool" &&
        !exposed.has(catalog.toolName) &&
        exposed.has(renamedMcpWrapper)
          ? renamedMcpWrapper
          : catalog.toolName;
      if (!exposed || exposed.has(wrapper)) {
        return `${wrapper}: ${formatRequest(catalog.args)}`;
      }
      // Catalog shrank: wrapper is gone — resume as the matching direct tool.
      const innerArgs = catalogApprovalInnerArgs(catalog) ?? {};
      if (exposed.has(effect.kind)) {
        return `${effect.kind}: ${formatRequest(innerArgs)}`;
      }
      const target = parseCatalogApprovalTarget(catalog.args);
      const connectorId = catalogApprovalConnectorId(catalog.toolName);
      const uniquified =
        target && connectorId === "installed"
          ? uniquifyInstalledToolName(target.resourceId, target.toolName)
          : undefined;
      if (uniquified && exposed.has(uniquified)) {
        return `${uniquified}: ${formatRequest(innerArgs)}`;
      }
      return exposed ? undefined : `${effect.kind}: ${formatRequest(innerArgs)}`;
    }
    const bound = boundDirectApprovalDetails(effect.request, CATALOG_APPROVAL_TOOL);
    if (bound) {
      const exposed = options?.exposedToolNames;
      if (!exposed || exposed.has(effect.kind)) {
        return `${effect.kind}: ${formatRequest(bound.args)}`;
      }
      // Name collision uniquify can rename the direct tool while the catalog is still
      // small — prefer that exposed name over a catalog wrapper that does not exist yet.
      const uniquified =
        bound.route.connectorId === "installed"
          ? uniquifyInstalledToolName(bound.route.resourceId, bound.route.toolName)
          : undefined;
      if (uniquified && exposed.has(uniquified)) {
        return `${uniquified}: ${formatRequest(bound.args)}`;
      }
      const wrapper = catalogExecuteToolName(bound.route.connectorId);
      if (exposed.has(wrapper)) {
        return `${wrapper}: ${formatRequest({
          id: catalogIdForRoute(bound.route),
          arguments: bound.args,
        })}`;
      }
      return exposed ? undefined : `${uniquified ?? effect.kind}: ${formatRequest(bound.args)}`;
    }
    const exposed = options?.exposedToolNames;
    if (exposed && !exposed.has(effect.kind)) {
      return exposed.has(USE_TOOL)
        ? `${USE_TOOL}: ${formatRequest({ name: effect.kind, arguments: effect.request })}`
        : undefined;
    }
    return `${effect.kind}: ${formatRequest(effect.request)}`;
  });
  if (calls.some((call) => call === undefined)) {
    return "A previously approved tool request cannot resume because its tool is no longer available. Do not substitute another tool or run any later approved request. Ask the user to approve the action again after the tool is available.";
  }
  return [...APPROVAL_CONTINUATION_LEAD, ...calls].join("\n");
}

/** Provider tool IDs are unique only within a run, never across users or workflows. */
export function runScopedToolExecutionId(runId: string, executionId: string): string {
  return `tool:${JSON.stringify([runId, executionId])}`;
}

/** Decode only the exact backend Pi namespace shape, never an arbitrary provider ID. */
function piToolExecution(executionId: string): { agent: string; callId: string } | undefined {
  try {
    const value: unknown = JSON.parse(executionId);
    if (
      Array.isArray(value) &&
      value.length === 3 &&
      value[0] === "pi-tool" &&
      typeof value[1] === "string" &&
      value[1].length > 0 &&
      typeof value[2] === "string" &&
      value[2].length > 0
    )
      return { agent: value[1], callId: value[2] };
  } catch {
    // Other runtimes keep their existing opaque execution IDs.
  }
  return undefined;
}

export function legacyPiToolCallId(executionId: string): string | undefined {
  return piToolExecution(executionId)?.callId;
}

/** A call a helper made: Pi namespaces helper calls by the run_subagent call that started them. */
export function isSubagentToolExecution(executionId: string): boolean {
  const agent = piToolExecution(executionId)?.agent;
  return agent !== undefined && agent !== "main";
}

/** What a policy says about the card for one effect: how many people, and what it names. */
export type EffectApprovalRequirements = {
  requiredApprovals: number;
  approvalSummary?: string;
};

export async function recordEffect(
  deps: ExecutorDeps,
  run: { id: string; spaceId: string; threadId: string; botId: string },
  kind: string,
  idempotencyKey: string,
  request: unknown,
  legacyIdempotencyKey?: string,
  consumedIds?: Set<string>,
  batchActions?: string[],
  approvalBinding?: ToolApprovalRequestBinding,
  /** Joins the effect's creation: a record that must commit with the request it describes. */
  onRecorded?: (tx: Prisma.TransactionClient) => Promise<void>,
  approvalRequirements?: EffectApprovalRequirements,
) {
  if (kind === RUN_TURN_CHECKPOINT_KIND) throw new Error("Unsupported tool effect kind");
  const existing = await deps.prisma.externalEffect.findUnique({
    where: { idempotencyKey },
  });
  if (existing?.kind === RUN_TURN_CHECKPOINT_KIND || existing?.status === RUN_TURN_CHECKPOINT_KIND)
    throw new Error("Unsupported tool effect kind");
  if (existing && (existing.runId !== run.id || existing.spaceId !== run.spaceId)) {
    throw new Error("Stored tool execution does not belong to this run.");
  }
  if (existing) {
    consumedIds?.add(existing.id);
    await deps.events.append({
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      type: "effect.reconciled",
      runId: run.id,
      payload: { executionId: idempotencyKey, kind },
    });
    return { duplicate: true, effect: existing };
  }

  // Pre-fix rows used bare provider ids or scoped keys that included the
  // ephemeral model tool-call id. Same-id unique lookup still works; a restart
  // with a new id finds the row by run, tool, and request instead.
  let expectedRequest: string | undefined;
  try {
    expectedRequest = stableJsonValue(request);
  } catch {
    expectedRequest = undefined;
  }
  const rawPiId = legacyIdempotencyKey && legacyPiToolCallId(legacyIdempotencyKey);
  if (rawPiId) {
    const oldPi = await deps.prisma.externalEffect.findUnique({
      where: { idempotencyKey: rawPiId },
    });
    if (oldPi?.runId === run.id && oldPi.spaceId === run.spaceId) {
      // A bare Pi call id does not say which agent owned it. Its outcome is uncertain.
      throw uncertainEffectError(kind);
    }
  }
  if (legacyIdempotencyKey && legacyIdempotencyKey !== idempotencyKey && expectedRequest) {
    const scopedLegacy =
      request && typeof request === "object" && !Array.isArray(request)
        ? legacyScopedToolEffectIdempotencyKey(
            run.id,
            kind,
            legacyIdempotencyKey,
            request as Record<string, unknown>,
          )
        : undefined;
    for (const candidate of [scopedLegacy, legacyIdempotencyKey]) {
      if (!candidate || candidate === idempotencyKey) continue;
      const sameIdLegacy = await deps.prisma.externalEffect.findUnique({
        where: { idempotencyKey: candidate },
      });
      if (
        sameIdLegacy &&
        !consumedIds?.has(sameIdLegacy.id) &&
        sameIdLegacy.runId === run.id &&
        sameIdLegacy.spaceId === run.spaceId &&
        sameIdLegacy.kind === kind &&
        stableJsonValue(sameIdLegacy.request) === expectedRequest
      ) {
        consumedIds?.add(sameIdLegacy.id);
        await deps.events.append({
          spaceId: run.spaceId,
          threadId: run.threadId,
          botId: run.botId,
          type: "effect.reconciled",
          runId: run.id,
          payload: { executionId: candidate, kind, legacy: true },
        });
        return { duplicate: true, effect: sameIdLegacy };
      }
    }
  }

  const prior = await deps.prisma.externalEffect.findMany({
    where: { runId: run.id, spaceId: run.spaceId, kind },
    orderBy: { createdAt: "asc" },
  });
  const legacy =
    expectedRequest === undefined
      ? undefined
      : prior.find((candidate) => {
          if (consumedIds?.has(candidate.id)) return false;
          if (candidate.idempotencyKey === idempotencyKey) return false;
          if (
            candidate.runId !== run.id ||
            candidate.spaceId !== run.spaceId ||
            candidate.kind !== kind
          )
            return false;
          try {
            if (stableJsonValue(candidate.request) !== expectedRequest) return false;
          } catch {
            return false;
          }
          // Live later occurrences use a new modern key; do not steal an earlier modern row.
          return !isToolEffectIdempotencyKey(candidate.idempotencyKey, run.id, kind);
        });
  if (legacy) {
    consumedIds?.add(legacy.id);
    await deps.events.append({
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      type: "effect.reconciled",
      runId: run.id,
      payload: { executionId: legacy.idempotencyKey, kind, legacy: true },
    });
    return { duplicate: true, effect: legacy };
  }

  const create = (tx: Prisma.TransactionClient) =>
    tx.externalEffect.create({
      data: {
        spaceId: run.spaceId,
        runId: run.id,
        kind,
        idempotencyKey,
        status: "intended",
        request: request as never,
        ...(batchActions ? { batchActions } : {}),
        ...(approvalRequirements
          ? {
              requiredApprovals: approvalRequirements.requiredApprovals,
              ...(approvalRequirements.approvalSummary
                ? { approvalSummary: approvalRequirements.approvalSummary }
                : {}),
            }
          : {}),
        ...(approvalBinding
          ? {
              approvalBotId: approvalBinding.botId,
              approvalToolName: approvalBinding.toolName,
              approvalManifestVersion: approvalBinding.manifestVersion,
              approvalManifestDigest: approvalBinding.manifestDigest,
              approvalRequestedToolName: approvalBinding.requestedToolName,
              approvalRequestedManifestVersion: approvalBinding.requestedManifestVersion,
              approvalRequestHash: approvalBinding.requestHash,
              approvalDestination: approvalBinding.destination,
            }
          : {}),
      },
    });
  const effect = onRecorded
    ? await inRunTransaction(deps, run.id, async (tx) => {
        const created = await create(tx);
        await onRecorded(tx);
        return created;
      })
    : await underRunLease(deps, run.id, create);
  consumedIds?.add(effect.id);
  return { duplicate: false, effect };
}

/** Move an effect to executing. A superseded attempt is refused before its tool runs. */
export function claimEffect(
  deps: ExecutorDeps,
  runId: string,
  effectId: string,
  from: "approved" | "intended",
  approvalBinding?: ToolApprovalRequestBinding,
  /** Joins the claim: a record that must commit before the tool it starts runs. */
  onClaimed?: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  if (from === "approved" && !approvalBinding)
    throw new Error("An approved effect requires its request binding.");
  const claim = async (tx: Prisma.TransactionClient) => {
    const claimed =
      from === "approved"
        ? await claimApprovedEffect(tx, effectId, approvalBinding!)
        : await claimIntendedEffect(tx, effectId);
    if (claimed && onClaimed) await onClaimed(tx);
    return claimed;
  };
  return onClaimed ? inRunTransaction(deps, runId, claim) : underRunLease(deps, runId, claim);
}

/** Writes that let a tool's side effect go ahead check the attempt's lease in the same transaction. */
function underRunLease<T>(
  deps: ExecutorDeps,
  runId: string,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const lease = runLeaseFor(deps, runId);
  if (!lease) return write(deps.prisma);
  return inRunTransaction(deps, runId, write, lease);
}

/**
 * Always a transaction: a record the caller attaches must commit with the state change it
 * describes, so a write that cannot be recorded cannot happen either.
 */
function inRunTransaction<T>(
  deps: ExecutorDeps,
  runId: string,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  lease = runLeaseFor(deps, runId),
): Promise<T> {
  return deps.prisma.$transaction(async (tx) => {
    if (lease) await assertRunCanWriteHistory(tx, runId, { lease });
    return write(tx);
  });
}

export async function completeEffect(
  deps: ExecutorDeps,
  effectId: string,
  expectedStatus: "intended" | "executing",
  result: unknown,
  /** Joins the completion: a record that must commit with the settled effect. */
  settled?: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  return settleEffect(deps, effectId, expectedStatus, result, "completed", settled);
}

/** The compare-and-set terminal transition shared by completion, uncertainty and cancellation. */
export async function settleEffect(
  deps: ExecutorDeps,
  effectId: string,
  expectedStatus: "intended" | "executing" | "approved",
  result: unknown,
  status: "completed" | "uncertain" | "cancelled",
  /** Joins the terminal transition: a record that must commit with the settled effect. */
  settled?: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  const storedResult =
    result &&
    typeof result === "object" &&
    (result as { kind?: unknown }).kind === "agent_tool_result" &&
    "details" in result
      ? (result as { details: unknown }).details
      : result;
  if (!settled)
    return deps.prisma.externalEffect
      .updateMany({
        where: { id: effectId, status: expectedStatus },
        data: { status, result: storedResult as never },
      })
      .then(({ count }) => count === 1);
  return deps.prisma.$transaction(async (tx) => {
    const settledEffect = await tx.externalEffect.updateMany({
      where: { id: effectId, status: expectedStatus },
      data: { status, result: storedResult as never },
    });
    if (settledEffect.count !== 1) return false;
    await settled(tx);
    return true;
  });
}

export function uncertainEffectError(toolName: string): Error {
  return new Error(
    `tool ${toolName} has an earlier execution with an uncertain outcome; it may already have completed, so verify the destination before retrying`,
  );
}

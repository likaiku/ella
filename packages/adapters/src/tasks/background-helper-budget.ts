const DEFAULT_MAX_HELPER_DEPTH = 1;
const DEFAULT_MAX_HELPER_CHILDREN_PER_RUN = 8;
const DEFAULT_MAX_HELPER_TOKENS_PER_PARENT = 4_000_000;
const DEFAULT_MAX_HELPER_COST_USD_PER_PARENT = 20;
const DEFAULT_MAX_HELPER_LIFETIME_MS = 60 * 60 * 1000;
const MAX_DEPTH_HOPS = 8;
const MAX_DESCENDANT_RUNS = 100;

export interface HelperBudgetLimits {
  depth: number;
  children: number;
  tokens: number;
  costUsd: number;
  lifetimeMs: number;
}

export interface HelperUsageTotals {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export type HelperBudgetRefusal = "depth" | "children" | "tokens" | "cost" | "lifetime";

/** Structural view of the transaction client, so this stays testable without Prisma types. */
export interface HelperBudgetStore {
  run: {
    findFirst(args: unknown): Promise<{ id: string; delegatedFromRunId: string | null } | null>;
    findMany(args: unknown): Promise<Array<{ id: string }>>;
    count(args: unknown): Promise<number>;
  };
  usageRecord: {
    aggregate(args: unknown): Promise<{
      _sum?: { inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null };
    }>;
  };
}

function readWhole(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw new Error(`${name} must be a whole number of 0 or more (0 disables it), got "${raw}"`);
  return Number(raw);
}

function readAmount(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(value))
    throw new Error(`${name} must be a non-negative number (0 disables it), got "${raw}"`);
  return value;
}

/** Every value has a non-zero default; an explicit 0 turns that dimension off. */
export function helperBudgetLimits(env: NodeJS.ProcessEnv = process.env): HelperBudgetLimits {
  return {
    depth: readWhole(env, "MAX_HELPER_DEPTH", DEFAULT_MAX_HELPER_DEPTH),
    children: readWhole(env, "MAX_HELPER_CHILDREN_PER_RUN", DEFAULT_MAX_HELPER_CHILDREN_PER_RUN),
    tokens: readWhole(env, "MAX_HELPER_TOKENS_PER_PARENT", DEFAULT_MAX_HELPER_TOKENS_PER_PARENT),
    costUsd: readAmount(
      env,
      "MAX_HELPER_COST_USD_PER_PARENT",
      DEFAULT_MAX_HELPER_COST_USD_PER_PARENT,
    ),
    lifetimeMs: readWhole(env, "MAX_HELPER_LIFETIME_MS", DEFAULT_MAX_HELPER_LIFETIME_MS),
  };
}

/** How many delegation edges already sit above this run; a root run is 0. */
export async function helperDelegationDepth(
  store: HelperBudgetStore,
  start: { delegatedFromRunId?: string | null },
  maxHops = MAX_DEPTH_HOPS,
): Promise<number> {
  let depth = 0;
  let parentId = start.delegatedFromRunId ?? null;
  while (parentId && depth < maxHops) {
    const parent = await store.run.findFirst({
      where: { id: parentId },
      select: { id: true, delegatedFromRunId: true },
    });
    if (!parent) break;
    depth += 1;
    parentId = parent.delegatedFromRunId;
  }
  return depth;
}

/**
 * Spend already attributed to the parent and every run it delegated, so a helper cannot escape
 * the parent's token or cost ceiling by starting another run.
 */
export async function helperUsageTotals(
  store: HelperBudgetStore,
  rootRunId: string,
): Promise<HelperUsageTotals> {
  const ids = [rootRunId];
  const seen = new Set(ids);
  let frontier = [rootRunId];
  while (frontier.length > 0 && ids.length < MAX_DESCENDANT_RUNS) {
    const children = await store.run.findMany({
      where: { delegatedFromRunId: { in: frontier } },
      select: { id: true },
      take: MAX_DESCENDANT_RUNS,
    });
    const next: string[] = [];
    for (const child of children) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      ids.push(child.id);
      next.push(child.id);
      if (ids.length >= MAX_DESCENDANT_RUNS) break;
    }
    frontier = next;
  }
  const sum = await store.usageRecord.aggregate({
    where: { runId: { in: ids } },
    _sum: { inputTokens: true, outputTokens: true, costUsd: true },
  });
  return {
    inputTokens: Math.max(0, sum._sum?.inputTokens ?? 0),
    outputTokens: Math.max(0, sum._sum?.outputTokens ?? 0),
    costUsd: Math.max(0, sum._sum?.costUsd ?? 0),
  };
}

export function helperBudgetRefusal(
  limits: HelperBudgetLimits,
  input: {
    depth: number;
    children: number;
    usage: HelperUsageTotals;
    parentStartedAt?: Date | null;
    now?: number;
  },
): HelperBudgetRefusal | undefined {
  if (limits.depth > 0 && input.depth >= limits.depth) return "depth";
  if (limits.children > 0 && input.children >= limits.children) return "children";
  if (
    limits.lifetimeMs > 0 &&
    input.parentStartedAt &&
    (input.now ?? Date.now()) - input.parentStartedAt.getTime() >= limits.lifetimeMs
  )
    return "lifetime";
  if (limits.tokens > 0 && input.usage.inputTokens + input.usage.outputTokens >= limits.tokens)
    return "tokens";
  if (limits.costUsd > 0 && input.usage.costUsd >= limits.costUsd) return "cost";
  return undefined;
}

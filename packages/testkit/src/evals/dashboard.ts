import type { FailureCategory, TrialResult } from "./report.js";
import { percentile } from "./report.js";

/** Stable stop codes the Pi runtime writes into a run's budget failure message. */
export const BUDGET_STOP_CODES = [
  "TOOL_BUDGET_EXCEEDED",
  "MODEL_BUDGET_EXCEEDED",
  "TOKEN_BUDGET_EXCEEDED",
  "DURATION_BUDGET_EXCEEDED",
] as const;

const FAILURE_CATEGORIES: FailureCategory[] = [
  "agent",
  "product",
  "provider",
  "harness",
  "incomplete",
];

/**
 * One row of a saved eval report, read leniently so reports written before the unified schema
 * still render: fields it lacked stay absent instead of failing the whole dashboard.
 */
export type DashboardTrial = Pick<TrialResult, "status"> & {
  caseId?: string;
  strategy?: string;
  category?: FailureCategory | null;
  reason?: string | null;
  latencyMs?: number | null;
  firstResponseMs?: number | null;
  costUsd?: number | null;
  modelCalls?: number;
  toolCalls?: number;
  offeredTools?: { count: number; bytes: number };
  cacheHitRate?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  modality?: string | null;
  datasetVersion?: string | null;
  evaluatorVersion?: string | null;
  promptVersion?: string | null;
  toolsetVersion?: string | null;
  environment?: { codeRevision?: string | null } | null;
  model?: string | null;
  approvalTriggered?: boolean;
  humanConfirmationRequested?: boolean;
  retried?: boolean;
};

/** The JSON file the eval CLI writes under `--output`. */
export type EvalReport = {
  suite?: string;
  startedAt?: string;
  model?: string | null;
  trials?: DashboardTrial[];
};

export type SuiteMetrics = {
  suite: string;
  trials: number;
  attempted: number;
  passed: number;
  failed: number;
  notRun: number;
  passRate: number | null;
  costUsd: number | null;
  modelCalls: number;
  toolCalls: number;
  offeredTools: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  meanFirstResponseMs: number | null;
  cacheHitRate: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  approvals: number;
  confirmations: number;
  retried: number;
};

export type ModelMetrics = {
  model: string;
  attempted: number;
  costUsd: number | null;
  modelCalls: number;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
};

export type Dashboard = {
  reports: number;
  trials: number;
  suites: SuiteMetrics[];
  models: ModelMetrics[];
  failureMix: Array<{ category: FailureCategory; count: number }>;
  budgetStops: Array<{ code: string; count: number }>;
  comparability: {
    datasetVersions: string[];
    evaluatorVersions: string[];
    promptVersions: string[];
    toolsetVersions: string[];
    codeRevisions: string[];
  };
  modalityMix: Array<{ modality: string; count: number }>;
};

type ScopedTrial = DashboardTrial & { suite: string };

/** The rows an operator is reporting on: everything but trials the run never attempted. */
function attemptedRows(trials: DashboardTrial[]): DashboardTrial[] {
  return trials.filter((trial) => trial.status !== "not-run");
}

function sumWhenComplete(
  trials: DashboardTrial[],
  key: "costUsd" | "cacheReadTokens" | "cacheWriteTokens",
): number | null {
  return trials.length && trials.every((trial) => typeof trial[key] === "number")
    ? trials.reduce((total, trial) => total + (trial[key] as number), 0)
    : null;
}

function meanWhenComplete(
  trials: DashboardTrial[],
  key: "firstResponseMs" | "cacheHitRate",
): number | null {
  return trials.length && trials.every((trial) => typeof trial[key] === "number")
    ? trials.reduce((total, trial) => total + (trial[key] as number), 0) / trials.length
    : null;
}

function maxOfferedTools(trials: DashboardTrial[]): number | null {
  const counts = trials
    .map((trial) => trial.offeredTools?.count)
    .filter((count): count is number => typeof count === "number");
  return counts.length ? Math.max(...counts) : null;
}

function latencyPercentile(trials: DashboardTrial[], p: number): number | null {
  return percentile(
    trials
      .map((trial) => trial.latencyMs)
      .filter((latency): latency is number => typeof latency === "number"),
    p,
  );
}

function suiteMetrics(suite: string, trials: DashboardTrial[]): SuiteMetrics {
  const attempted = attemptedRows(trials);
  const passed = trials.filter((trial) => trial.status === "passed").length;
  return {
    suite,
    trials: trials.length,
    attempted: attempted.length,
    passed,
    failed: trials.filter((trial) => trial.status === "failed").length,
    notRun: trials.filter((trial) => trial.status === "not-run").length,
    passRate: attempted.length ? passed / attempted.length : null,
    costUsd: sumWhenComplete(attempted, "costUsd"),
    modelCalls: attempted.reduce((total, trial) => total + (trial.modelCalls ?? 0), 0),
    toolCalls: attempted.reduce((total, trial) => total + (trial.toolCalls ?? 0), 0),
    offeredTools: maxOfferedTools(attempted),
    latencyP50Ms: latencyPercentile(attempted, 0.5),
    latencyP95Ms: latencyPercentile(attempted, 0.95),
    meanFirstResponseMs: meanWhenComplete(attempted, "firstResponseMs"),
    cacheHitRate: meanWhenComplete(attempted, "cacheHitRate"),
    cacheReadTokens: sumWhenComplete(attempted, "cacheReadTokens"),
    cacheWriteTokens: sumWhenComplete(attempted, "cacheWriteTokens"),
    approvals: attempted.filter((trial) => trial.approvalTriggered).length,
    confirmations: attempted.filter((trial) => trial.humanConfirmationRequested).length,
    retried: attempted.filter((trial) => trial.retried).length,
  };
}

function modelMetrics(model: string, trials: DashboardTrial[]): ModelMetrics {
  const attempted = attemptedRows(trials);
  return {
    model,
    attempted: attempted.length,
    costUsd: sumWhenComplete(attempted, "costUsd"),
    modelCalls: attempted.reduce((total, trial) => total + (trial.modelCalls ?? 0), 0),
    latencyP50Ms: latencyPercentile(attempted, 0.5),
    latencyP95Ms: latencyPercentile(attempted, 0.95),
  };
}

function uniqueSorted(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort();
}

function countBy<T extends string>(
  values: T[],
  order: readonly T[],
): Array<{ key: T; count: number }> {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const known = order.map((key) => ({ key, count: counts.get(key) ?? 0 }));
  const extra = [...counts.keys()]
    .filter((key) => !order.includes(key))
    .sort()
    .map((key) => ({ key, count: counts.get(key)! }));
  return [...known, ...extra];
}

/**
 * Aggregates the panels `docs/self-host-observability.md` defines from one or more saved eval
 * reports. Everything comes from the report files, so the dashboard needs no second pipeline.
 */
export function buildDashboard(reports: EvalReport[]): Dashboard {
  const scoped: ScopedTrial[] = reports.flatMap((report) =>
    (report.trials ?? []).map((trial) => ({ ...trial, suite: report.suite ?? "unknown" })),
  );
  const suiteNames = uniqueSorted(scoped.map((trial) => trial.suite));
  const modelNames = uniqueSorted(
    scoped.map((trial) => trial.model).filter((model): model is string => Boolean(model)),
  );
  const attempted = attemptedRows(scoped);
  return {
    reports: reports.length,
    trials: scoped.length,
    suites: suiteNames.map((suite) =>
      suiteMetrics(
        suite,
        scoped.filter((trial) => trial.suite === suite),
      ),
    ),
    models: modelNames.map((model) =>
      modelMetrics(
        model,
        attempted.filter((trial) => trial.model === model),
      ),
    ),
    failureMix: countBy(
      scoped
        .filter((trial) => trial.status === "failed")
        .map((trial) => trial.category ?? "incomplete"),
      FAILURE_CATEGORIES,
    ).map(({ key, count }) => ({ category: key, count })),
    budgetStops: BUDGET_STOP_CODES.map((code) => ({
      code,
      count: scoped.filter((trial) => trial.reason?.includes(code)).length,
    })),
    comparability: {
      datasetVersions: uniqueSorted(scoped.map((trial) => trial.datasetVersion)),
      evaluatorVersions: uniqueSorted(scoped.map((trial) => trial.evaluatorVersion)),
      promptVersions: uniqueSorted(scoped.map((trial) => trial.promptVersion)),
      toolsetVersions: uniqueSorted(scoped.map((trial) => trial.toolsetVersion)),
      codeRevisions: uniqueSorted(scoped.map((trial) => trial.environment?.codeRevision)),
    },
    modalityMix: countBy(
      attempted.map((trial) => trial.modality ?? "text"),
      ["text", "image", "voice", "computer"] as const,
    ).map(({ key, count }) => ({ modality: key, count })),
  };
}

function usd(value: number | null): string {
  return value === null ? "n/a" : `$${value.toFixed(4)}`;
}

function ms(value: number | null): string {
  return value === null ? "n/a" : `${Math.round(value)} ms`;
}

function rate(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

function joined(values: string[]): string {
  return values.length ? values.join(", ") : "n/a";
}

function table(header: string[], rows: string[][]): string[] {
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
}

/** The dashboard as Markdown, so an operator can print it in a job summary or ship it as a file. */
export function renderDashboard(dashboard: Dashboard): string {
  const attempted = dashboard.suites.reduce((total, suite) => total + suite.attempted, 0);
  const lines = [
    "# Eval dashboard",
    "",
    `${dashboard.reports} report(s), ${dashboard.trials} trial(s), ${attempted} attempted, suites: ${joined(
      dashboard.suites.map((suite) => suite.suite),
    )}`,
    "",
    "## Quality",
    "",
    ...table(
      ["Suite", "Attempted", "Passed", "Failed", "Not run", "Pass rate"],
      dashboard.suites.map((suite) => [
        suite.suite,
        String(suite.attempted),
        String(suite.passed),
        String(suite.failed),
        String(suite.notRun),
        rate(suite.passRate),
      ]),
    ),
    "",
    "## Failure mix",
    "",
    ...table(
      ["Category", "Failed trials"],
      dashboard.failureMix.map((row) => [row.category, String(row.count)]),
    ),
    "",
    "## Cost and latency by suite",
    "",
    ...table(
      ["Suite", "Cost", "Model calls", "Latency p50", "Latency p95", "First response mean"],
      dashboard.suites.map((suite) => [
        suite.suite,
        usd(suite.costUsd),
        String(suite.modelCalls),
        ms(suite.latencyP50Ms),
        ms(suite.latencyP95Ms),
        ms(suite.meanFirstResponseMs),
      ]),
    ),
    "",
    "## Cost and latency by model",
    "",
    ...table(
      ["Model", "Attempted", "Cost", "Model calls", "Latency p50", "Latency p95"],
      dashboard.models.map((model) => [
        model.model,
        String(model.attempted),
        usd(model.costUsd),
        String(model.modelCalls),
        ms(model.latencyP50Ms),
        ms(model.latencyP95Ms),
      ]),
    ),
    "",
    "## Cache efficiency",
    "",
    ...table(
      ["Suite", "Mean hit rate", "Read tokens", "Write tokens"],
      dashboard.suites.map((suite) => [
        suite.suite,
        rate(suite.cacheHitRate),
        suite.cacheReadTokens === null ? "n/a" : String(suite.cacheReadTokens),
        suite.cacheWriteTokens === null ? "n/a" : String(suite.cacheWriteTokens),
      ]),
    ),
    "",
    "## Tool load",
    "",
    ...table(
      ["Suite", "Tool calls", "Offered tools (max)", "Model calls"],
      dashboard.suites.map((suite) => [
        suite.suite,
        String(suite.toolCalls),
        suite.offeredTools === null ? "n/a" : String(suite.offeredTools),
        String(suite.modelCalls),
      ]),
    ),
    "",
    "## Budget stops",
    "",
    ...table(
      ["Code", "Trials"],
      dashboard.budgetStops.map((row) => [row.code, String(row.count)]),
    ),
    "",
    "## Comparability",
    "",
    ...table(
      ["Field", "Values in this view"],
      [
        ["datasetVersion", joined(dashboard.comparability.datasetVersions)],
        ["evaluatorVersion", joined(dashboard.comparability.evaluatorVersions)],
        ["promptVersion", joined(dashboard.comparability.promptVersions)],
        ["toolsetVersion", joined(dashboard.comparability.toolsetVersions)],
        ["environment.codeRevision", joined(dashboard.comparability.codeRevisions)],
      ],
    ),
    "",
    "## Modality mix",
    "",
    ...table(
      ["Modality", "Attempted trials"],
      dashboard.modalityMix.map((row) => [row.modality, String(row.count)]),
    ),
    "",
    "## Human gates",
    "",
    ...table(
      ["Suite", "Approvals", "Confirmations", "Retried"],
      dashboard.suites.map((suite) => [
        suite.suite,
        String(suite.approvals),
        String(suite.confirmations),
        String(suite.retried),
      ]),
    ),
  ];
  return `${lines.join("\n")}\n`;
}

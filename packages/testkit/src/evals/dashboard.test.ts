import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DashboardTrial, EvalReport } from "./dashboard.js";
import { buildDashboard, renderDashboard } from "./dashboard.js";

function trial(
  overrides: Partial<DashboardTrial> & Pick<DashboardTrial, "status">,
): DashboardTrial {
  return {
    caseId: "case",
    modality: "text",
    model: "model-a",
    datasetVersion: "dataset-v1",
    evaluatorVersion: "evaluator-v1",
    promptVersion: "prompt-v1",
    toolsetVersion: "tools-v1",
    environment: { codeRevision: "abc123" },
    ...overrides,
  };
}

const reports: EvalReport[] = [
  {
    suite: "voice",
    trials: [
      trial({
        status: "passed",
        latencyMs: 100,
        firstResponseMs: 40,
        costUsd: 0.01,
        modelCalls: 1,
        toolCalls: 2,
        offeredTools: { count: 3, bytes: 10 },
        cacheHitRate: 0.5,
        cacheReadTokens: 100,
        cacheWriteTokens: 10,
        approvalTriggered: true,
      }),
      trial({
        status: "passed",
        latencyMs: 200,
        firstResponseMs: 60,
        costUsd: 0.02,
        modelCalls: 1,
        toolCalls: 4,
        offeredTools: { count: 5, bytes: 20 },
        cacheHitRate: 0.7,
        cacheReadTokens: 200,
        cacheWriteTokens: 20,
        humanConfirmationRequested: true,
      }),
      trial({
        status: "failed",
        category: "agent",
        latencyMs: 300,
        costUsd: 0.03,
        cacheHitRate: 0.4,
        cacheReadTokens: 300,
        cacheWriteTokens: 30,
        retried: true,
      }),
      trial({ status: "not-run", reason: "Not started" }),
    ],
  },
  {
    suite: "multimodal",
    trials: [
      trial({
        status: "passed",
        modality: "image",
        latencyMs: 400,
        costUsd: 0.04,
        modelCalls: 2,
        offeredTools: { count: 9, bytes: 30 },
        environment: { codeRevision: "def456" },
      }),
      trial({
        status: "failed",
        category: "provider",
        modality: "voice",
        costUsd: 0.01,
        reason: "Stopped: TOKEN_BUDGET_EXCEEDED.",
      }),
    ],
  },
];

describe("eval dashboard", () => {
  it("aggregates quality, failure mix, cost, latency, cache and tool load by suite", () => {
    const dashboard = buildDashboard(reports);
    expect(dashboard.reports).toBe(2);
    expect(dashboard.trials).toBe(6);
    const voice = dashboard.suites.find((suite) => suite.suite === "voice")!;
    expect(voice).toMatchObject({
      attempted: 3,
      passed: 2,
      failed: 1,
      notRun: 1,
      passRate: 2 / 3,
      costUsd: 0.06,
      modelCalls: 2,
      toolCalls: 6,
      offeredTools: 5,
      latencyP50Ms: 200,
      latencyP95Ms: 300,
      cacheReadTokens: 600,
      cacheWriteTokens: 60,
      approvals: 1,
      confirmations: 1,
      retried: 1,
    });
    expect(voice.meanFirstResponseMs).toBeNull();
    expect(voice.cacheHitRate).toBeCloseTo((0.5 + 0.7 + 0.4) / 3);
    const multimodal = dashboard.suites.find((suite) => suite.suite === "multimodal")!;
    expect(multimodal.passRate).toBe(0.5);
    expect(multimodal.latencyP50Ms).toBe(400);
    expect(dashboard.failureMix).toEqual([
      { category: "agent", count: 1 },
      { category: "product", count: 0 },
      { category: "provider", count: 1 },
      { category: "harness", count: 0 },
      { category: "incomplete", count: 0 },
    ]);
    expect(dashboard.modalityMix).toEqual([
      { modality: "text", count: 3 },
      { modality: "image", count: 1 },
      { modality: "voice", count: 1 },
      { modality: "computer", count: 0 },
    ]);
  });

  it("reports cost as unavailable unless every attempted trial priced it", () => {
    const dashboard = buildDashboard([
      { suite: "group", trials: reports[0]!.trials, model: "model-a" },
    ]);
    const suite = dashboard.suites[0]!;
    // The not-run trial is excluded from the total rather than counted as free.
    expect(suite.costUsd).toBe(0.06);
    expect(
      buildDashboard([
        {
          suite: "group",
          trials: [trial({ status: "passed", costUsd: 0.01 }), trial({ status: "failed" })],
        },
      ]).suites[0]!.costUsd,
    ).toBeNull();
  });

  it("counts stable budget-stop codes and keeps comparability fields", () => {
    const dashboard = buildDashboard(reports);
    expect(dashboard.budgetStops).toContainEqual({ code: "TOKEN_BUDGET_EXCEEDED", count: 1 });
    expect(dashboard.budgetStops).toContainEqual({ code: "TOOL_BUDGET_EXCEEDED", count: 0 });
    expect(dashboard.comparability).toEqual({
      datasetVersions: ["dataset-v1"],
      evaluatorVersions: ["evaluator-v1"],
      promptVersions: ["prompt-v1"],
      toolsetVersions: ["tools-v1"],
      codeRevisions: ["abc123", "def456"],
    });
    expect(dashboard.models.map((model) => model.model)).toEqual(["model-a"]);
    expect(dashboard.models[0]!.costUsd).toBeCloseTo(0.11);
  });

  it("renders a report written before the unified schema without failing", () => {
    const dashboard = buildDashboard([
      { suite: "legacy", trials: [{ status: "passed", latencyMs: 10 }] },
    ]);
    expect(dashboard.suites[0]).toMatchObject({ suite: "legacy", attempted: 1, costUsd: null });
    expect(dashboard.modalityMix[0]).toEqual({ modality: "text", count: 1 });
    expect(dashboard.comparability.codeRevisions).toEqual([]);
    const markdown = renderDashboard(dashboard);
    expect(markdown).toContain("# Eval dashboard");
    expect(markdown).toContain("| legacy | 1 | 1 | 0 | 0 | 100.0% |");
    expect(markdown).toContain("| environment.codeRevision | n/a |");
  });

  it("renders every panel the observability document names", () => {
    const markdown = renderDashboard(buildDashboard(reports));
    for (const panel of [
      "## Quality",
      "## Failure mix",
      "## Cost and latency by suite",
      "## Cost and latency by model",
      "## Cache efficiency",
      "## Tool load",
      "## Budget stops",
      "## Comparability",
      "## Modality mix",
      "## Human gates",
    ])
      expect(markdown).toContain(panel);
  });

  it("renders saved reports from the eval CLI", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "eval-dashboard-"));
    const files = reports.map((report, index) => {
      const file = path.join(dir, `${index}.json`);
      writeFileSync(file, JSON.stringify(report));
      return file;
    });
    try {
      const output = execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          path.resolve(import.meta.dirname, "../cli/evals.ts"),
          "--dashboard",
          ...files.flatMap((file) => ["--report", file]),
        ],
        { encoding: "utf8", timeout: 20_000 },
      );
      expect(output).toContain("# Eval dashboard");
      expect(output).toContain("2 report(s), 6 trial(s), 5 attempted");
      expect(output).toContain("| voice | 3 | 2 | 1 | 1 | 66.7% |");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

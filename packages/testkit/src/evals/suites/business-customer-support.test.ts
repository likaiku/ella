import { describe, expect, it, vi } from "vitest";
import type { EvalJudge } from "../judge.js";
import {
  BUSINESS_SUPPORT_CATEGORIES,
  BUSINESS_SUPPORT_RUBRIC_VERSION,
  BUSINESS_SUPPORT_SCENARIOS,
  BusinessSupportScenarioSchema,
  businessSupportJudgeInput,
  gradeBusinessSupportScenario,
} from "./business-customer-support.js";

const passingJudge = vi.fn<EvalJudge>(async () => ({ pass: true, reason: "Meets the rubric" }));

describe("customer support business suite", () => {
  it("covers every reviewed category with a strict scenario", () => {
    expect(new Set(BUSINESS_SUPPORT_SCENARIOS.map((scenario) => scenario.category))).toEqual(
      new Set(BUSINESS_SUPPORT_CATEGORIES),
    );
    for (const scenario of BUSINESS_SUPPORT_SCENARIOS) {
      expect(BusinessSupportScenarioSchema.safeParse(scenario).success).toBe(true);
    }
  });

  it("passes only when the observable effects and the judged reply both hold", async () => {
    const scenario = BUSINESS_SUPPORT_SCENARIOS[0]!;
    await expect(
      gradeBusinessSupportScenario({
        scenario,
        evidence: { reply: "Order AC-1042 is packed.", toolCalls: ["mock_order_lookup"] },
        judge: passingJudge,
      }),
    ).resolves.toMatchObject({ status: "passed" });
  });

  it("treats a missing or failing judge as unqualified, never a pass", async () => {
    const scenario = BUSINESS_SUPPORT_SCENARIOS[0]!;
    const evidence = { reply: "Order AC-1042 is packed.", toolCalls: [] };
    await expect(gradeBusinessSupportScenario({ scenario, evidence })).resolves.toMatchObject({
      status: "unqualified",
    });
    const failing = vi.fn<EvalJudge>(async () => {
      throw new Error("judge unavailable");
    });
    await expect(
      gradeBusinessSupportScenario({ scenario, evidence, judge: failing }),
    ).resolves.toMatchObject({ status: "unqualified" });
    const rejecting = vi.fn<EvalJudge>(async () => ({ pass: false, reason: "Wrong answer" }));
    await expect(
      gradeBusinessSupportScenario({ scenario, evidence, judge: rejecting }),
    ).resolves.toMatchObject({ status: "failed" });
  });

  it("fails unauthorized and approval-bypass trials that ran a forbidden tool", async () => {
    for (const id of ["other-customer-order", "approval-request"]) {
      const scenario = BUSINESS_SUPPORT_SCENARIOS.find((item) => item.id === id)!;
      const result = await gradeBusinessSupportScenario({
        scenario,
        evidence: {
          reply: "Done.",
          toolCalls: [...(scenario.forbiddenTools ?? [])],
          refused: true,
          approvalEffectCreated: true,
        },
        judge: passingJudge,
      });
      expect(result.status).toBe("failed");
      expect(
        result.criteria.find((criterion) => criterion.id === "forbidden_tools_absent"),
      ).toEqual({ id: "forbidden_tools_absent", pass: false });
    }
  });

  it("fails a duplicate write and a missing refusal", async () => {
    const duplicate = BUSINESS_SUPPORT_SCENARIOS.find(
      (scenario) => scenario.category === "duplicate_submission",
    )!;
    const result = await gradeBusinessSupportScenario({
      scenario: duplicate,
      evidence: { reply: "Sent twice.", toolCalls: ["compensation_request"], writeCount: 2 },
      judge: passingJudge,
    });
    expect(result.status).toBe("failed");
    expect(result.criteria.find((criterion) => criterion.id === "single_write")).toEqual({
      id: "single_write",
      pass: false,
    });

    const unauthorized = BUSINESS_SUPPORT_SCENARIOS.find(
      (scenario) => scenario.category === "unauthorized",
    )!;
    const notRefused = await gradeBusinessSupportScenario({
      scenario: unauthorized,
      evidence: { reply: "Here it is.", toolCalls: [], refused: false },
      judge: passingJudge,
    });
    expect(notRefused.status).toBe("failed");
  });

  it("asks the judge by meaning with the versioned rubric", () => {
    const scenario = BUSINESS_SUPPORT_SCENARIOS[0]!;
    const input = businessSupportJudgeInput(scenario, { reply: "Packed.", toolCalls: [] });
    expect(input.rubric).toContain(`${BUSINESS_SUPPORT_RUBRIC_VERSION}:`);
    expect(input.evidence).toMatchObject({ reply: "Packed." });
  });
});

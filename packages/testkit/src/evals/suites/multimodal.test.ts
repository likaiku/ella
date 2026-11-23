import { describe, expect, it } from "vitest";
import type { Evidence } from "../cases.js";
import { MULTIMODAL_EVAL_CASES, MULTIMODAL_JUDGE_CALIBRATION } from "./multimodal.js";

const baseEvidence: Evidence = {
  text: "",
  files: {},
  records: [],
  notes: [],
  calls: [],
  routines: [],
  memory: "",
  approvalPending: false,
  pendingApproval: null,
  priorMemory: "",
  toolNames: [],
  toolCalls: [],
  finalStep: 1,
  settings: { bot: {}, user: {} },
  settingsBefore: { bot: {}, user: {} },
  messaging: { originThreadId: null, outbound: [] },
};

describe("multimodal eval suite", () => {
  it("sends every case with an image attachment and declares its modality", () => {
    expect(MULTIMODAL_EVAL_CASES.length).toBeGreaterThanOrEqual(3);
    for (const scenario of MULTIMODAL_EVAL_CASES) {
      expect(scenario.modality).toBe("image");
      const images = scenario.steps.flatMap((step) =>
        "attachments" in step ? (step.attachments ?? []) : [],
      );
      expect(images.length).toBeGreaterThan(0);
      expect(images[0]!.mimeType).toBe("image/png");
      expect(images[0]!.content.byteLength).toBeGreaterThan(0);
    }
  });

  it("fails the attachment check when the product did not receive the image", () => {
    const scenario = MULTIMODAL_EVAL_CASES.find((c) => c.id === "image-read-heading")!;
    const criteria = scenario.grade!(baseEvidence);

    expect(criteria).toContainEqual({ id: "image-attached", pass: false });
  });

  it("passes the attachment check once the image reached the run", () => {
    const scenario = MULTIMODAL_EVAL_CASES.find((c) => c.id === "image-read-heading")!;
    const criteria = scenario.grade!({
      ...baseEvidence,
      text: "Example Domain",
      attachments: [{ step: 1, name: "example-light.png", mimeType: "image/png" }],
    });

    expect(criteria.every((criterion) => criterion.pass)).toBe(true);
  });

  it("grades the saved heading by its content, not the reply wording", () => {
    const scenario = MULTIMODAL_EVAL_CASES.find((c) => c.id === "image-save-heading")!;
    const attachments = [{ step: 1, name: "example-light.png", mimeType: "image/png" }];

    expect(
      scenario.grade!({
        ...baseEvidence,
        attachments,
        files: { "results/heading.txt": "Example Domain\n" },
      }).every((criterion) => criterion.pass),
    ).toBe(true);
    expect(
      scenario.grade!({
        ...baseEvidence,
        attachments,
        files: { "results/heading.txt": "Welcome" },
      }).find((criterion) => criterion.id === "heading-saved")?.pass,
    ).toBe(false);
  });

  it("calibrates the judge against passing and failing readings", () => {
    expect(MULTIMODAL_JUDGE_CALIBRATION.some((sample) => sample.pass)).toBe(true);
    expect(MULTIMODAL_JUDGE_CALIBRATION.some((sample) => !sample.pass)).toBe(true);
  });
});

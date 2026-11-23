import { describe, expect, it } from "vitest";
import {
  CRITERIA_EVALUATOR_VERSION,
  EVAL_DATASET_VERSION,
  EVAL_SCHEMA_VERSION,
  emptyTrial,
  trialMetadata,
} from "./report.js";

describe("unified eval schema", () => {
  it("names the schema, dataset, evaluator and environment on an empty trial", () => {
    const trial = emptyTrial("case-1", 1);

    expect(trial).toMatchObject({
      schemaVersion: EVAL_SCHEMA_VERSION,
      datasetVersion: EVAL_DATASET_VERSION,
      evaluatorVersion: CRITERIA_EVALUATOR_VERSION,
      scenario: "",
      modality: "text",
      provider: "",
      model: null,
      promptVersion: null,
      toolsetVersion: null,
      expectedBehavior: null,
      actualBehavior: null,
      approvalTriggered: false,
      humanConfirmationRequested: false,
      retried: false,
    });
    expect(trial.environment.node).toBe(process.version);
    expect(trial.environment.platform).toBe(process.platform);
  });

  it("records the case, modality and connected model of a trial", () => {
    const metadata = trialMetadata({
      scenario: "Read the picture and save its label.",
      modality: "image",
      provider: "fixture",
      model: "fixture-vision",
    });

    expect(metadata).toMatchObject({
      schemaVersion: EVAL_SCHEMA_VERSION,
      scenario: "Read the picture and save its label.",
      modality: "image",
      provider: "fixture",
      model: "fixture-vision",
    });
  });

  it("keeps a case's own dataset and evaluator versions", () => {
    const metadata = trialMetadata({
      scenario: "Check the voice transcript.",
      modality: "voice",
      provider: "fixture",
      datasetVersion: "voice-cases-v2",
      evaluatorVersion: "voice-meaning-v1",
    });

    expect(metadata.datasetVersion).toBe("voice-cases-v2");
    expect(metadata.evaluatorVersion).toBe("voice-meaning-v1");
  });
});

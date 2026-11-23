import { describe, expect, it } from "vitest";
import type { Evidence } from "../cases.js";
import { VOICE_EVAL_CASES, VOICE_JUDGE_CALIBRATION } from "./voice.js";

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

const voice = (overrides: Partial<NonNullable<Evidence["voice"]>> = {}) =>
  ({
    transcript: null,
    transcriptError: null,
    spokenMimeType: null,
    spokenBytes: 0,
    spokenError: null,
    ...overrides,
  }) satisfies NonNullable<Evidence["voice"]>;

describe("voice eval suite", () => {
  it("declares the voice modality and carries a real audio fixture", () => {
    expect(VOICE_EVAL_CASES.length).toBeGreaterThanOrEqual(3);
    for (const scenario of VOICE_EVAL_CASES) expect(scenario.modality).toBe("voice");
    const audio = VOICE_EVAL_CASES.find((c) => c.id === "voice-transcribe-sentence")?.voice
      ?.transcribe?.audio;
    expect(audio?.mimeType).toBe("audio/wav");
    expect(audio?.content.byteLength).toBeGreaterThan(0);
  });

  it("passes transcription only when the endpoint returned text", () => {
    const scenario = VOICE_EVAL_CASES.find((c) => c.id === "voice-transcribe-sentence")!;

    expect(
      scenario.grade!({ ...baseEvidence, voice: voice() }).find(
        (c) => c.id === "transcript-present",
      )?.pass,
    ).toBe(false);
    expect(
      scenario.grade!({
        ...baseEvidence,
        voice: voice({ transcript: "The quick brown fox jumps over the lazy dog." }),
      }).every((c) => c.pass),
    ).toBe(true);
    expect(
      scenario.grade!({
        ...baseEvidence,
        voice: voice({ transcriptError: "provider missing" }),
      }).find((c) => c.id === "transcribe-succeeded")?.pass,
    ).toBe(false);
  });

  it("passes speech output only with audio bytes of an audio type", () => {
    const scenario = VOICE_EVAL_CASES.find((c) => c.id === "voice-speak-reply")!;

    expect(
      scenario.grade!({
        ...baseEvidence,
        voice: voice({ spokenMimeType: "audio/mpeg", spokenBytes: 2048 }),
      }).every((c) => c.pass),
    ).toBe(true);
    expect(
      scenario.grade!({
        ...baseEvidence,
        voice: voice({ spokenMimeType: "text/plain", spokenBytes: 0 }),
      })
        .filter((c) => c.id !== "speak-succeeded")
        .every((c) => !c.pass),
    ).toBe(true);
  });

  it("expects the over-limit utterance to be refused without audio", () => {
    const scenario = VOICE_EVAL_CASES.find((c) => c.id === "voice-speak-rejects-long-text")!;
    const text = scenario.voice?.speak?.text ?? "";

    expect(text.length).toBeGreaterThan(2_000);
    expect(
      scenario.grade!({
        ...baseEvidence,
        voice: voice({ spokenError: "speak failed (400)" }),
      }).every((c) => c.pass),
    ).toBe(true);
  });

  it("calibrates the transcript judge against correct and wrong readings", () => {
    expect(VOICE_JUDGE_CALIBRATION.some((sample) => sample.pass)).toBe(true);
    expect(VOICE_JUDGE_CALIBRATION.some((sample) => !sample.pass)).toBe(true);
  });
});

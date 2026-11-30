export const BUILDER_STATUSES = [
  "loading",
  "read_only",
  "conflicted",
  "saving",
  "save_failed",
  "compiling",
  "compile_failed",
  "ready_to_publish",
  "dirty",
  "clean",
] as const;

export type BuilderStatus = (typeof BUILDER_STATUSES)[number];

export type BuilderStatusInput = {
  /** The draft has not been read the first time yet. */
  loading: boolean;
  readOnly: boolean;
  conflicted: boolean;
  saving: boolean;
  saveFailed: boolean;
  dirty: boolean;
  compiling: boolean;
  preflight: { status: "READY" | "WARNING" | "BLOCKED" } | null;
  /** The draft counter preflight checked, when it checked the saved draft. */
  checkedCounter: number | null;
  savedCounter: number;
};

/**
 * One status for the whole screen. Order matters: what the user must resolve comes before what
 * they can start, and readiness needs a check of the exact saved draft.
 */
export function deriveBuilderStatus(input: BuilderStatusInput): BuilderStatus {
  if (input.loading) return "loading";
  if (input.readOnly) return "read_only";
  if (input.conflicted) return "conflicted";
  if (input.saving) return "saving";
  if (input.saveFailed) return "save_failed";
  if (input.compiling) return "compiling";
  if (input.preflight?.status === "BLOCKED") return "compile_failed";
  if (
    input.preflight &&
    input.checkedCounter !== null &&
    input.checkedCounter === input.savedCounter &&
    !input.dirty
  ) {
    return "ready_to_publish";
  }
  if (input.dirty) return "dirty";
  return "clean";
}

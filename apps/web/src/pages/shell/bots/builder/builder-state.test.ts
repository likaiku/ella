import { describe, expect, it } from "vitest";
import type { BuilderStatusInput } from "./builder-state";
import { deriveBuilderStatus } from "./builder-state";

const quiet: BuilderStatusInput = {
  loading: false,
  readOnly: false,
  conflicted: false,
  saving: false,
  saveFailed: false,
  dirty: false,
  compiling: false,
  preflight: null,
  checkedCounter: null,
  savedCounter: 3,
};

describe("deriveBuilderStatus", () => {
  it("shows loading before anything else is known", () => {
    expect(deriveBuilderStatus({ ...quiet, loading: true })).toBe("loading");
    expect(deriveBuilderStatus({ ...quiet, loading: true, readOnly: true, conflicted: true })).toBe(
      "loading",
    );
  });

  it("stays read only even while a save is in flight", () => {
    expect(deriveBuilderStatus({ ...quiet, readOnly: true, saving: true })).toBe("read_only");
  });

  it("asks the user to resolve a conflict before showing save progress", () => {
    expect(deriveBuilderStatus({ ...quiet, conflicted: true, saving: true, dirty: true })).toBe(
      "conflicted",
    );
  });

  it("shows saving and then the failure", () => {
    expect(deriveBuilderStatus({ ...quiet, dirty: true, saving: true })).toBe("saving");
    expect(deriveBuilderStatus({ ...quiet, dirty: true, saveFailed: true })).toBe("save_failed");
  });

  it("shows compiling while a check runs", () => {
    expect(deriveBuilderStatus({ ...quiet, compiling: true })).toBe("compiling");
  });

  it("reports a blocked compile as failed", () => {
    expect(
      deriveBuilderStatus({
        ...quiet,
        preflight: { status: "BLOCKED" },
        checkedCounter: 3,
      }),
    ).toBe("compile_failed");
  });

  it("is ready only when the check covered the exact saved draft", () => {
    expect(
      deriveBuilderStatus({
        ...quiet,
        dirty: true,
        preflight: { status: "READY" },
        checkedCounter: 3,
      }),
    ).toBe("dirty");
    expect(
      deriveBuilderStatus({
        ...quiet,
        preflight: { status: "READY" },
        checkedCounter: 2,
      }),
    ).toBe("clean");
    expect(
      deriveBuilderStatus({
        ...quiet,
        preflight: { status: "WARNING" },
        checkedCounter: 3,
      }),
    ).toBe("ready_to_publish");
    expect(
      deriveBuilderStatus({
        ...quiet,
        preflight: { status: "READY" },
        checkedCounter: 3,
      }),
    ).toBe("ready_to_publish");
  });

  it("is dirty for edits that were never checked", () => {
    expect(deriveBuilderStatus({ ...quiet, dirty: true })).toBe("dirty");
    expect(deriveBuilderStatus(quiet)).toBe("clean");
  });
});

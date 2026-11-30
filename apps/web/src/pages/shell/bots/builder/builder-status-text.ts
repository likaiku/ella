import { t } from "@lingui/core/macro";
import type { BuilderStatus } from "./builder-state";

/** What the header says about the draft right now. */
export function builderStatusText(status: BuilderStatus): string {
  switch (status) {
    case "loading":
      return t`Loading…`;
    case "read_only":
      return t`Read-only`;
    case "conflicted":
      return t`Changed elsewhere`;
    case "saving":
      return t`Saving…`;
    case "save_failed":
      return t`Not saved`;
    case "compiling":
      return t`Checking…`;
    case "compile_failed":
      return t`Check failed`;
    case "ready_to_publish":
      return t`Ready to publish`;
    case "dirty":
      return t`Unsaved changes`;
    case "clean":
      return t`Saved`;
  }
}

/** Whether a status needs attention, reads as progress, or is simply fine. */
export function builderStatusTone(status: BuilderStatus): "danger" | "progress" | "ok" {
  if (status === "conflicted" || status === "save_failed" || status === "compile_failed")
    return "danger";
  if (status === "saving" || status === "compiling" || status === "loading") return "progress";
  return "ok";
}

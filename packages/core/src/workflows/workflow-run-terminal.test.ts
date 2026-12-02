import { describe, expect, it } from "vitest";
import {
  assertWorkflowAgentActor,
  planWorkflowRunSettlement,
  WorkflowAgentActorError,
  workflowRunCleanupStillPending,
  workflowRunTerminalScheduleKey,
} from "./workflow-run-terminal.js";

describe("workflowRunCleanupStillPending", () => {
  it("keeps cancelled runs in cleanup pending until the hook marks cleanup complete", () => {
    expect(workflowRunCleanupStillPending("cancelled", false)).toBe(true);
    expect(workflowRunCleanupStillPending("cancelled", true)).toBe(false);
  });
});

describe("planWorkflowRunSettlement", () => {
  it("ignores a payload run status that disagrees with the stored run", () => {
    const plan = planWorkflowRunSettlement({
      persistedRunStatus: "completed",
      payloadRunStatus: "failed",
      cleanupComplete: true,
      nodeStatus: "running",
    });
    expect(plan).toEqual({ action: "none", reason: "payload_mismatch" });
  });

  it("does not terminal-cancel a node before cleanup completes", () => {
    const plan = planWorkflowRunSettlement({
      persistedRunStatus: "cancelled",
      cleanupComplete: false,
      nodeStatus: "running",
    });
    expect(plan).toEqual({ action: "none", reason: "cleanup_pending" });
  });

  it("advances to succeeded when the run completed and cleanup is done", () => {
    const plan = planWorkflowRunSettlement({
      persistedRunStatus: "completed",
      cleanupComplete: true,
      nodeStatus: "running",
    });
    expect(plan).toEqual({ action: "advance_node", to: "succeeded", scheduleAfter: true });
  });

  it("keeps a deadline failure running until cleanup, then marks the node timed out", () => {
    expect(
      planWorkflowRunSettlement({
        persistedRunStatus: "failed",
        cleanupComplete: false,
        deadlineExceeded: true,
        nodeStatus: "running",
      }),
    ).toEqual({ action: "none", reason: "cleanup_pending" });
    expect(
      planWorkflowRunSettlement({
        persistedRunStatus: "failed",
        cleanupComplete: true,
        deadlineExceeded: true,
        nodeStatus: "running",
      }),
    ).toEqual({ action: "advance_node", to: "timed_out", scheduleAfter: true });
  });

  it("keeps an ordinary failure and a cancellation distinct from a deadline", () => {
    expect(
      planWorkflowRunSettlement({
        persistedRunStatus: "failed",
        cleanupComplete: true,
        nodeStatus: "running",
      }),
    ).toEqual({ action: "advance_node", to: "failed", scheduleAfter: true });
    expect(
      planWorkflowRunSettlement({
        persistedRunStatus: "cancelled",
        cleanupComplete: true,
        deadlineExceeded: true,
        nodeStatus: "running",
      }),
    ).toEqual({ action: "advance_node", to: "cancelled", scheduleAfter: true });
  });
});

describe("workflowRunTerminalScheduleKey", () => {
  it("uses distinct keys for pending and final terminal hooks", () => {
    expect(workflowRunTerminalScheduleKey("run-1", false)).toBe("run-terminal:run-1:pending");
    expect(workflowRunTerminalScheduleKey("run-1", true)).toBe("run-terminal:run-1:final");
  });
});

describe("assertWorkflowAgentActor", () => {
  it("fails closed when a service principal has no mapped user", () => {
    expect(() =>
      assertWorkflowAgentActor({ kind: "service", principalId: "svc-1", mappedUserId: null }),
    ).toThrow(WorkflowAgentActorError);
  });

  it("returns the mapped user for a service principal", () => {
    expect(
      assertWorkflowAgentActor({
        kind: "service",
        principalId: "svc-1",
        mappedUserId: "user-1",
      }),
    ).toBe("user-1");
  });
});

import { DEFAULT_WORKFLOW_QUOTA } from "@ella/core";
import { describe, expect, it, vi } from "vitest";
import { readWorkflowQuota } from "./workflow-quota.js";

function spaceRow(spaceQuota: unknown, organizationQuota: unknown) {
  const findUnique = vi.fn(async () => ({
    workflowQuota: spaceQuota,
    organization: { id: "org-1", workflowQuota: organizationQuota },
  }));
  return { findUnique };
}

describe("readWorkflowQuota", () => {
  it("prefers the Space override, then the organization, then the rollout defaults", async () => {
    const space = spaceRow({ maxNodes: 5 }, { maxNodes: 10, maxConcurrentRuns: 7 });

    const quota = await readWorkflowQuota({ space } as never, "space-1");

    expect(quota.maxNodes).toBe(5);
    expect(quota.maxConcurrentRuns).toBe(7);
    expect(quota.maxPayloadBytes).toBe(DEFAULT_WORKFLOW_QUOTA.maxPayloadBytes);
  });

  it("ignores an unreadable override instead of trusting its shape", async () => {
    const space = spaceRow({ maxNodes: "lots" }, { maxNodes: -1 });

    const quota = await readWorkflowQuota({ space } as never, "space-1");

    expect(quota).toEqual(DEFAULT_WORKFLOW_QUOTA);
  });

  it("rejects a Space that no longer exists", async () => {
    const space = { findUnique: vi.fn(async () => null) };

    await expect(readWorkflowQuota({ space } as never, "space-1")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

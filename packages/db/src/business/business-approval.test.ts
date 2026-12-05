import { describe, expect, it } from "vitest";
import {
  approvalCountsFor,
  recordEffectApproval,
  resolveApprovalOutcome,
} from "./business-approval.js";

const requester = "user-requester";
const other = "user-other";
const third = "user-third";

describe("resolveApprovalOutcome", () => {
  it("does not approve a DUAL effect on one answer", () => {
    expect(
      resolveApprovalOutcome({
        approvals: [{ approverUserId: other, decision: "APPROVE" }],
        requesterUserId: requester,
        requiredApprovals: 2,
      }),
    ).toEqual({ status: "pending", approvals: 1, requiredApprovals: 2 });
  });

  it("approves a DUAL effect when two different people approve", () => {
    expect(
      resolveApprovalOutcome({
        approvals: [
          { approverUserId: other, decision: "APPROVE" },
          { approverUserId: third, decision: "APPROVE" },
        ],
        requesterUserId: requester,
        requiredApprovals: 2,
      }),
    ).toEqual({ status: "approved", approvals: 2, requiredApprovals: 2 });
  });

  it("does not count the requester's own approval when two are needed", () => {
    expect(
      resolveApprovalOutcome({
        approvals: [
          { approverUserId: requester, decision: "APPROVE" },
          { approverUserId: other, decision: "APPROVE" },
        ],
        requesterUserId: requester,
        requiredApprovals: 2,
      }),
    ).toEqual({ status: "pending", approvals: 1, requiredApprovals: 2 });
  });

  it("counts a repeated approval once", () => {
    expect(
      resolveApprovalOutcome({
        approvals: [
          { approverUserId: other, decision: "APPROVE" },
          { approverUserId: other, decision: "APPROVE" },
        ],
        requesterUserId: requester,
        requiredApprovals: 2,
      }),
    ).toEqual({ status: "pending", approvals: 1, requiredApprovals: 2 });
  });

  it("denies as soon as anyone rejects", () => {
    expect(
      resolveApprovalOutcome({
        approvals: [
          { approverUserId: other, decision: "APPROVE" },
          { approverUserId: third, decision: "REJECT" },
        ],
        requesterUserId: requester,
        requiredApprovals: 2,
      }),
    ).toEqual({ status: "denied", approvals: 0, requiredApprovals: 2 });
  });

  it("keeps the single approver behavior for one required approval", () => {
    expect(
      resolveApprovalOutcome({
        approvals: [{ approverUserId: requester, decision: "APPROVE" }],
        requesterUserId: requester,
        requiredApprovals: 1,
      }),
    ).toEqual({ status: "approved", approvals: 1, requiredApprovals: 1 });
    expect(
      resolveApprovalOutcome({
        approvals: [],
        requesterUserId: requester,
        requiredApprovals: 1,
      }),
    ).toEqual({ status: "pending", approvals: 0, requiredApprovals: 1 });
  });
});

describe("approvalCountsFor", () => {
  it("lets a requester reject but not approve a two-person call", () => {
    expect(
      approvalCountsFor({
        approverUserId: requester,
        requesterUserId: requester,
        decision: "APPROVE",
        requiredApprovals: 2,
      }),
    ).toBe(false);
    expect(
      approvalCountsFor({
        approverUserId: requester,
        requesterUserId: requester,
        decision: "REJECT",
        requiredApprovals: 2,
      }),
    ).toBe(true);
  });

  it("lets the requester answer a single-approver call", () => {
    expect(
      approvalCountsFor({
        approverUserId: requester,
        requesterUserId: requester,
        decision: "APPROVE",
        requiredApprovals: 1,
      }),
    ).toBe(true);
  });
});

describe("recordEffectApproval", () => {
  it("refuses an effect in another space", async () => {
    const tx = {
      externalEffect: { findFirst: async () => null },
    } as never;
    await expect(
      recordEffectApproval(tx, {
        spaceId: "space-2",
        effectId: "effect-1",
        approverUserId: other,
        requesterUserId: requester,
        decision: "APPROVE",
        requiredApprovals: 2,
      }),
    ).resolves.toBeNull();
  });
});

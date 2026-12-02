import { readWorkflowToolPrompt, workflowToolActionPrompt } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { planWorkflowApprovalResume } from "./workflow-approval.js";
import { planWorkflowToolNode } from "./workflow-tool-node.js";

const ready = {
  toolName: "tickets.read",
  botId: "bot-1",
  actorIsMember: true,
  runtimeInput: { ticketId: "T-1" },
  mapping: { ticketId: "{{ ticketId }}" },
  executionId: "workflow-tool:node-1:1",
};

describe("planWorkflowToolNode", () => {
  it("denies a non-member and records no external effect", () => {
    expect(planWorkflowToolNode({ ...ready, actorIsMember: false })).toEqual({
      externalEffect: false,
      outcome: "denied",
      code: "workflow.tool.denied",
    });
  });

  it("rejects a secret-shaped tool name even for a member", () => {
    expect(planWorkflowToolNode({ ...ready, toolName: "api_key_dump" }).outcome).toBe("denied");
  });

  it("rejects a missing bot, a bad mapping, and a secret-shaped argument", () => {
    expect(planWorkflowToolNode({ ...ready, botId: "" })).toMatchObject({
      outcome: "invalid",
      code: "workflow.tool.invalid",
    });
    expect(planWorkflowToolNode({ ...ready, mapping: { ticketId: { nested: true } } }).outcome).toBe(
      "invalid",
    );
    expect(
      planWorkflowToolNode({ ...ready, mapping: { ticketId: "{{ missing }}" } }).outcome,
    ).toBe("invalid");
    expect(planWorkflowToolNode({ ...ready, mapping: { token: "stored" } }).outcome).toBe(
      "invalid",
    );
    expect(planWorkflowToolNode({ ...ready, runtimeInput: ["T-1"] }).outcome).toBe("invalid");
  });

  it("names one action and does not treat that plan as an effect", () => {
    const plan = planWorkflowToolNode(ready);
    expect(plan).toMatchObject({
      externalEffect: false,
      outcome: "ready",
      action: {
        kind: "workflow.tool",
        botId: "bot-1",
        toolName: "tickets.read",
        arguments: { ticketId: "T-1" },
        executionId: "workflow-tool:node-1:1",
      },
    });
    if (plan.outcome !== "ready") return;
    expect(readWorkflowToolPrompt(workflowToolActionPrompt(plan.action))).toEqual(plan.action);
  });

  it("uses a plain runtime input when the node has no mapping", () => {
    expect(
      planWorkflowToolNode({
        ...ready,
        mapping: undefined,
        runtimeInput: { ticketId: "T-1", count: 2 },
      }),
    ).toMatchObject({
      outcome: "ready",
      action: { arguments: { ticketId: "T-1", count: 2 } },
    });
  });
});

describe("planWorkflowApprovalResume", () => {
  const pending = {
    actorUserId: "user-1",
    actorIsMember: true,
    storedDigest: "sha256:req",
    presentedDigest: "sha256:req",
    approvalStatus: "pending",
    nodeStatus: "waiting_approval",
    decision: "approve" as const,
  };

  it("does not resume an approval after the execution is cancelled", () => {
    expect(planWorkflowApprovalResume({ ...pending, executionStatus: "cancelled" }).ok).toBe(false);
  });

  it("rejects the person who started the run", () => {
    expect(planWorkflowApprovalResume({ ...pending, startedByUserId: "user-1" }).ok).toBe(false);
  });

  it("rejects a body user id that is not the server actor", () => {
    expect(planWorkflowApprovalResume({ ...pending, claimedUserId: "user-2" }).ok).toBe(false);
  });

  it("rejects a non-member and a changed request digest", () => {
    expect(planWorkflowApprovalResume({ ...pending, actorIsMember: false }).ok).toBe(false);
    expect(planWorkflowApprovalResume({ ...pending, presentedDigest: "sha256:other" }).ok).toBe(
      false,
    );
  });

  it("approves only the pending node and asks for a schedule", () => {
    expect(planWorkflowApprovalResume(pending)).toMatchObject({
      ok: true,
      approvalStatus: "approved",
      nodeStatus: "running",
      schedule: true,
    });
  });

  it("keeps an approval with no approver group on the current member check", () => {
    expect(
      planWorkflowApprovalResume({ ...pending, approverGroupId: null, actorRoleIds: null }),
    ).toMatchObject({ ok: true, approvalStatus: "approved" });
  });

  it("approves when the actor's live roles include the approver group", () => {
    expect(
      planWorkflowApprovalResume({
        ...pending,
        approverGroupId: "role-finance",
        actorRoleIds: ["system:member", "role-finance"],
      }),
    ).toMatchObject({ ok: true, approvalStatus: "approved" });
  });

  it("refuses when the approver group was revoked from the actor's live roles", () => {
    expect(
      planWorkflowApprovalResume({
        ...pending,
        approverGroupId: "role-finance",
        actorRoleIds: ["system:member"],
      }).ok,
    ).toBe(false);
  });

  it("refuses an approver group from another organization or an unknown role id", () => {
    expect(
      planWorkflowApprovalResume({
        ...pending,
        approverGroupId: "role-other-org",
        actorRoleIds: ["system:member", "role-finance"],
      }).ok,
    ).toBe(false);
    expect(
      planWorkflowApprovalResume({
        ...pending,
        approverGroupId: "deleted-role",
        actorRoleIds: null,
      }).ok,
    ).toBe(false);
  });
});

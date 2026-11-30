import { describe, expect, it } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import { toolAuditEventInput } from "./run-tool-audit.js";

const ctx = {
  runId: "run-1",
  bot: { id: "bot-1", name: "Helper" },
  run: { spaceId: "space-1" },
  thread: { id: "thread-1" },
  sandboxPolicy: {
    policyVersion: 1,
    providerKind: "fixture-computer",
    providerCapabilityVersion: 3,
    credentials: { mode: "broker" },
  },
} as unknown as RunContext;

describe("toolAuditEventInput", () => {
  it("binds a stage to its actor, run, tool, policy, provider and approval", () => {
    const input = toolAuditEventInput(
      ctx,
      "tool.policy_decided",
      "browser_act",
      "success",
      {
        policyVersion: 4,
        authorizationPolicyVersion: 9,
        authorizationSnapshotVersion: 2,
        authorizationSnapshotPolicyVersion: 8,
        authorizationSnapshotRunId: "run-1",
        authorizationRoleIds: "system:org-1:member",
        authorizationDepartmentIds: "department-1",
        authorizationReasonCode: "allowed",
        authorizationSource: "live",
        delegatedFromRunId: "run-parent",
        parentBotId: "bot-parent",
        manifestVersion: 2,
        requestHash: "request-digest",
        destination: "none",
        decision: "allow",
        effectKey: "effect-key",
        effectId: "effect-1",
        environment: "dedicated",
        provider: "fixture-computer",
        approvalBotId: "bot-1",
        approvalToolName: "browser_act",
        approvalManifestVersion: 2,
        approvalRequestedToolName: "browser_act",
        approvalRequestedManifestVersion: 2,
        approvalRequestHash: "approval-digest",
        approvalDestination: "none",
        cleanupState: "none",
      },
      { durationMs: 17, inputTokens: 5, outputTokens: 2, costUsd: 0.01 },
    );

    expect(input).toMatchObject({
      action: "tool.policy_decided",
      actor: { type: "bot", id: "bot-1" },
      runId: "run-1",
      target: { type: "tool", id: "browser_act" },
      metadata: {
        contractVersion: 2,
        stage: "policy_decided",
        botId: "bot-1",
        policyVersion: 4,
        authorizationPolicyVersion: 9,
        authorizationSnapshotVersion: 2,
        authorizationSnapshotPolicyVersion: 8,
        authorizationSnapshotRunId: "run-1",
        authorizationRoleIds: "system:org-1:member",
        authorizationDepartmentIds: "department-1",
        authorizationReasonCode: "allowed",
        authorizationSource: "live",
        delegatedFromRunId: "run-parent",
        parentBotId: "bot-parent",
        manifestVersion: 2,
        requestHash: "request-digest",
        effectKey: "effect-key",
        effectId: "effect-1",
        environment: "dedicated",
        provider: "fixture-computer",
        providerCapabilityVersion: 3,
        cleanupState: "none",
        approvalBotId: "bot-1",
        approvalToolName: "browser_act",
        approvalManifestVersion: 2,
        approvalRequestedToolName: "browser_act",
        approvalRequestedManifestVersion: 2,
        approvalRequestHash: "approval-digest",
        approvalDestination: "none",
        durationMs: 17,
        inputTokens: 5,
        outputTokens: 2,
        costUsd: 0.01,
      },
    });
  });

  it("bounds audit identifiers and removes credentials and query data from destinations", () => {
    const input = toolAuditEventInput(ctx, "tool.started", "shell", "success", {
      effectKey: "k".repeat(2_000),
      destination:
        "external_service/records,browser-page/https://audit-user:audit-password@example.test/private?token=private-token#fragment",
      authorizationRoleIds: Array.from({ length: 100 }, (_, index) => `role-${index}`).join(","),
    });

    expect(String(input.metadata?.effectKey).length).toBeLessThanOrEqual(256);
    expect(String(input.metadata?.authorizationRoleIds).length).toBeLessThanOrEqual(512);
    expect(String(input.metadata?.destination)).toContain("https://example.test/private");
    expect(JSON.stringify(input)).not.toContain("audit-user");
    expect(JSON.stringify(input)).not.toContain("audit-password");
    expect(JSON.stringify(input)).not.toContain("private-token");
    expect(JSON.stringify(input)).not.toContain("fragment");
  });

  it("does not invent measurements or approval identifiers that were not observed", () => {
    const input = toolAuditEventInput(ctx, "tool.started", "shell", "success", {
      effectKey: "effect-key",
    });

    expect(input.metadata).toMatchObject({ contractVersion: 2, stage: "started" });
    expect(input.metadata).not.toHaveProperty("durationMs");
    expect(input.metadata).not.toHaveProperty("inputTokens");
    expect(input.metadata).not.toHaveProperty("outputTokens");
    expect(input.metadata).not.toHaveProperty("costUsd");
    expect(input.metadata).not.toHaveProperty("approvalRequestHash");
  });
});

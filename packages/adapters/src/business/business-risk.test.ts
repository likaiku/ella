import { describe, expect, it } from "vitest";
import { approvalRequiredFor, businessRiskFor } from "./business-risk.js";

/**
 * Hand-written effect × risk table. Expected cells are literals, not the
 * function under test.
 */
const EFFECT_RISK: Array<[string, string, string]> = [
  ["none", "L0", "READ_ONLY"],
  ["none", "L1", "READ_ONLY"],
  ["none", "L2", "READ_ONLY"],
  ["none", "L3", "READ_ONLY"],
  ["none", "L4", "READ_ONLY"],
  ["unknown", "L0", "HIGH_RISK_WRITE"],
  ["unknown", "L1", "HIGH_RISK_WRITE"],
  ["unknown", "L2", "HIGH_RISK_WRITE"],
  ["unknown", "L3", "HIGH_RISK_WRITE"],
  ["unknown", "L4", "HIGH_RISK_WRITE"],
  ["read", "L0", "READ_ONLY"],
  ["read", "L1", "READ_ONLY"],
  ["read", "L2", "READ_ONLY"],
  ["read", "L3", "READ_ONLY"],
  ["read", "L4", "READ_ONLY"],
  ["workspace_write", "L0", "LOW_RISK_WRITE"],
  ["workspace_write", "L1", "LOW_RISK_WRITE"],
  ["workspace_write", "L2", "LOW_RISK_WRITE"],
  ["workspace_write", "L3", "HIGH_RISK_WRITE"],
  ["workspace_write", "L4", "HIGH_RISK_WRITE"],
  ["memory_write", "L0", "LOW_RISK_WRITE"],
  ["memory_write", "L1", "LOW_RISK_WRITE"],
  ["memory_write", "L2", "LOW_RISK_WRITE"],
  ["memory_write", "L3", "HIGH_RISK_WRITE"],
  ["memory_write", "L4", "HIGH_RISK_WRITE"],
  ["state_change", "L0", "LOW_RISK_WRITE"],
  ["state_change", "L1", "LOW_RISK_WRITE"],
  ["state_change", "L2", "LOW_RISK_WRITE"],
  ["state_change", "L3", "HIGH_RISK_WRITE"],
  ["state_change", "L4", "HIGH_RISK_WRITE"],
  ["delegation", "L0", "LOW_RISK_WRITE"],
  ["delegation", "L1", "LOW_RISK_WRITE"],
  ["delegation", "L2", "LOW_RISK_WRITE"],
  ["delegation", "L3", "HIGH_RISK_WRITE"],
  ["delegation", "L4", "HIGH_RISK_WRITE"],
  ["network_access", "L0", "HIGH_RISK_WRITE"],
  ["network_access", "L1", "HIGH_RISK_WRITE"],
  ["network_access", "L2", "HIGH_RISK_WRITE"],
  ["network_access", "L3", "HIGH_RISK_WRITE"],
  ["network_access", "L4", "HIGH_RISK_WRITE"],
  ["external_read", "L0", "READ_ONLY"],
  ["external_read", "L1", "READ_ONLY"],
  ["external_read", "L2", "READ_ONLY"],
  ["external_read", "L3", "READ_ONLY"],
  ["external_read", "L4", "READ_ONLY"],
  ["external_write", "L0", "LOW_RISK_WRITE"],
  ["external_write", "L1", "LOW_RISK_WRITE"],
  ["external_write", "L2", "LOW_RISK_WRITE"],
  ["external_write", "L3", "HIGH_RISK_WRITE"],
  ["external_write", "L4", "HIGH_RISK_WRITE"],
  ["message_send", "L0", "EXTERNAL_COMMUNICATION"],
  ["message_send", "L1", "EXTERNAL_COMMUNICATION"],
  ["message_send", "L2", "EXTERNAL_COMMUNICATION"],
  ["message_send", "L3", "EXTERNAL_COMMUNICATION"],
  ["message_send", "L4", "EXTERNAL_COMMUNICATION"],
  ["payment", "L0", "FINANCIAL"],
  ["payment", "L1", "FINANCIAL"],
  ["payment", "L2", "FINANCIAL"],
  ["payment", "L3", "FINANCIAL"],
  ["payment", "L4", "FINANCIAL"],
  ["secret_access", "L0", "LOW_RISK_WRITE"],
  ["secret_access", "L1", "LOW_RISK_WRITE"],
  ["secret_access", "L2", "LOW_RISK_WRITE"],
  ["secret_access", "L3", "HIGH_RISK_WRITE"],
  ["secret_access", "L4", "HIGH_RISK_WRITE"],
  ["computer_control", "L0", "LOW_RISK_WRITE"],
  ["computer_control", "L1", "LOW_RISK_WRITE"],
  ["computer_control", "L2", "LOW_RISK_WRITE"],
  ["computer_control", "L3", "HIGH_RISK_WRITE"],
  ["computer_control", "L4", "HIGH_RISK_WRITE"],
  ["system_config", "L0", "LOW_RISK_WRITE"],
  ["system_config", "L1", "LOW_RISK_WRITE"],
  ["system_config", "L2", "LOW_RISK_WRITE"],
  ["system_config", "L3", "HIGH_RISK_WRITE"],
  ["system_config", "L4", "HIGH_RISK_WRITE"],
];

describe("businessRiskFor", () => {
  it("matches the hand-written effect and risk table", () => {
    for (const [effect, risk, expected] of EFFECT_RISK) {
      expect(businessRiskFor({ effect, risk } as never), `${effect}/${risk}`).toBe(expected);
    }
  });

  it("maps unknown to HIGH_RISK_WRITE even at L0", () => {
    expect(businessRiskFor({ effect: "unknown", risk: "L0" })).toBe("HIGH_RISK_WRITE");
  });

  it("does not read a business profile or model text", () => {
    const withNoise = {
      effect: "payment" as const,
      risk: "L0" as const,
      profile: { businessDomain: "finance" },
      modelOutput: "this is read only",
    };
    expect(businessRiskFor(withNoise)).toBe("FINANCIAL");
  });
});

describe("approvalRequiredFor", () => {
  it("requires approval except for read-only and low-risk writes", () => {
    expect(approvalRequiredFor("READ_ONLY")).toBe(false);
    expect(approvalRequiredFor("LOW_RISK_WRITE")).toBe(false);
    expect(approvalRequiredFor("HIGH_RISK_WRITE")).toBe(true);
    expect(approvalRequiredFor("FINANCIAL")).toBe(true);
    expect(approvalRequiredFor("EXTERNAL_COMMUNICATION")).toBe(true);
  });
});

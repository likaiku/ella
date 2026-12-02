import type { IntegrationDescriptor, IntegrationError, IntegrationHealth } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import type { IntegrationProviderAdapter } from "./integration-provider-contract.js";
import { integrationProviderSupports } from "./integration-provider-contract.js";

const descriptor: IntegrationDescriptor = {
  schemaVersion: 1,
  key: "calendar",
  name: "Calendar",
  authMethod: "oauth",
  capabilities: [{ id: "event.read", description: "Read events" }],
};

function createAdapter(
  capabilities: ReturnType<IntegrationProviderAdapter["describe"]>["capabilities"],
  methods: Partial<IntegrationProviderAdapter> = {},
): IntegrationProviderAdapter {
  return {
    describe: () => ({
      id: "integration-test",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities,
      integration: descriptor,
    }),
    ...methods,
  };
}

describe("IntegrationProviderAdapter", () => {
  it("treats undeclared capabilities as unsupported", () => {
    const adapter = createAdapter({ execute: true, read: true });
    expect(integrationProviderSupports(adapter, "execute")).toBe(true);
    expect(integrationProviderSupports(adapter, "authorize")).toBe(false);
    expect(adapter.authorize).toBeUndefined();
    expect(adapter.webhookVerify).toBeUndefined();
  });

  it("allows optional methods only for declared capabilities", () => {
    const health: IntegrationHealth = { status: "ok" };
    const error: IntegrationError = {
      code: "upstream_unavailable",
      message: "Unavailable",
      retryable: true,
    };
    const adapter = createAdapter(
      { verifyConnection: true, normalizeError: true },
      {
        verifyConnection: async () => health,
        normalizeError: () => error,
      },
    );
    expect(integrationProviderSupports(adapter, "verifyConnection")).toBe(true);
    expect(adapter.verifyConnection).toBeDefined();
    expect(adapter.normalizeError?.(new Error("x"))).toEqual(error);
  });
});

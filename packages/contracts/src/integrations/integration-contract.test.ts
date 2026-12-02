import { describe, expect, it } from "vitest";
import {
  connectionLifecycle,
  IntegrationDescriptorSchema,
  IntegrationErrorSchema,
  IntegrationSyncCursorSchema,
  IntegrationWebhookSubscriptionSchema,
  integrationAuthMethodFromCatalog,
  integrationErrorFromConnector,
  integrationHealthForLifecycle,
} from "./integration-contract.js";
import { OrganizationIntegrationGrantSchema } from "./organization-integration-grants.js";

const descriptor = {
  schemaVersion: 1 as const,
  key: "calendar",
  name: "Calendar",
  authMethod: "oauth" as const,
  capabilities: [{ id: "event.read", description: "Read events" }],
};

describe("integration contracts", () => {
  it("rejects an unknown field and a secret-shaped key", () => {
    expect(IntegrationDescriptorSchema.safeParse({ ...descriptor, vendor: "acme" }).success).toBe(
      false,
    );
    expect(IntegrationDescriptorSchema.safeParse({ ...descriptor, apiKey: "nope" }).success).toBe(
      false,
    );
    expect(IntegrationDescriptorSchema.safeParse({ ...descriptor, password: "nope" }).success).toBe(
      false,
    );
  });

  it("keeps capabilities as declarations", () => {
    const parsed = IntegrationDescriptorSchema.safeParse(descriptor);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.capabilities[0]?.id).toBe("event.read");
  });

  it("accepts a cursor, a webhook reference, and an error without a secret", () => {
    expect(IntegrationSyncCursorSchema.safeParse({ cursor: "page-2" }).success).toBe(true);
    expect(
      IntegrationWebhookSubscriptionSchema.safeParse({
        id: "sub-1",
        status: "active",
        endpointRef: "endpoint-1",
      }).success,
    ).toBe(true);
    expect(
      IntegrationWebhookSubscriptionSchema.safeParse({
        id: "sub-1",
        status: "active",
        endpointRef: "endpoint-1",
        secret: "nope",
      }).success,
    ).toBe(false);
    expect(
      IntegrationErrorSchema.safeParse({
        code: "upstream_unavailable",
        message: "The upstream did not answer.",
        retryable: true,
      }).success,
    ).toBe(true);
  });

  it("keeps personal revoked and organization disabled as different lifecycles", () => {
    expect(connectionLifecycle("connection", "revoked")).toBe("revoked");
    expect(connectionLifecycle("organization", "disabled")).toBe("disabled");
    expect(connectionLifecycle("connection", "disabled")).toBeNull();
    expect(connectionLifecycle("organization", "revoked")).toBeNull();
    expect(connectionLifecycle("connection", "connected")).toBe("connected");
    expect(connectionLifecycle("organization", "mystery")).toBeNull();
  });

  it("describes health from the stored lifecycle", () => {
    expect(integrationHealthForLifecycle("connected").status).toBe("ok");
    expect(integrationHealthForLifecycle("revoked")).toEqual({
      status: "unavailable",
      reason: "The connection was revoked.",
    });
    expect(integrationHealthForLifecycle("error").status).toBe("degraded");
  });

  it("reads only the catalog auth type", () => {
    expect(integrationAuthMethodFromCatalog("oauth")).toBe("oauth");
    expect(integrationAuthMethodFromCatalog(null)).toBe("none");
  });

  it("maps known connector failures without copying the upstream message", () => {
    expect(
      integrationErrorFromConnector({
        code: "CONNECTOR_AUTH_UNAVAILABLE",
        message: "apiKey=should-not-leak",
      }),
    ).toEqual({
      code: "CONNECTOR_AUTH_UNAVAILABLE",
      message: "This app needs its own sign-in setup to connect.",
      retryable: false,
    });
    expect(integrationErrorFromConnector(new Error("token=secret")).retryable).toBe(false);
    expect(integrationErrorFromConnector(new Error("token=secret")).message).toBe(
      "The integration request failed.",
    );
  });

  it("does not treat a capability declaration as an organization grant", () => {
    expect(
      OrganizationIntegrationGrantSchema.safeParse({
        id: "event.read",
        description: "Read events",
      }).success,
    ).toBe(false);
  });
});

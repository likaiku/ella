import type { OrganizationIntegrationCredentialStatus } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  canTransitionOrganizationIntegrationCredential,
  effectiveOrganizationIntegrationCredentialStatus,
} from "./organization-integration-credential-state.js";

const statuses: OrganizationIntegrationCredentialStatus[] = [
  "pending",
  "active",
  "expired",
  "revoked",
  "error",
];

const legal: Array<
  [OrganizationIntegrationCredentialStatus, OrganizationIntegrationCredentialStatus]
> = [
  ["pending", "active"],
  ["pending", "revoked"],
  ["pending", "error"],
  ["active", "expired"],
  ["active", "revoked"],
  ["active", "error"],
  ["expired", "active"],
  ["expired", "revoked"],
  ["error", "active"],
  ["error", "pending"],
  ["error", "revoked"],
  ["revoked", "pending"],
];

describe("organization integration credential state", () => {
  it("allows every documented move", () => {
    for (const [from, to] of legal)
      expect(canTransitionOrganizationIntegrationCredential(from, to)).toBe(true);
  });

  it("rejects unknown moves and self-transitions", () => {
    for (const from of statuses)
      for (const to of statuses) {
        const documented = legal.some(([a, b]) => a === from && b === to);
        expect(canTransitionOrganizationIntegrationCredential(from, to), `${from} -> ${to}`).toBe(
          documented,
        );
      }
  });

  it("reads an active credential past its expiry as expired", () => {
    const now = new Date("2026-01-02T00:00:00Z");
    expect(
      effectiveOrganizationIntegrationCredentialStatus(
        "active",
        new Date("2026-01-01T00:00:00Z"),
        now,
      ),
    ).toBe("expired");
    expect(
      effectiveOrganizationIntegrationCredentialStatus(
        "active",
        new Date("2026-01-03T00:00:00Z"),
        now,
      ),
    ).toBe("active");
    expect(effectiveOrganizationIntegrationCredentialStatus("active", null, now)).toBe("active");
    expect(
      effectiveOrganizationIntegrationCredentialStatus(
        "revoked",
        new Date("2026-01-01T00:00:00Z"),
        now,
      ),
    ).toBe("revoked");
  });
});

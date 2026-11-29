import { describe, expect, it } from "vitest";
import {
  ORGANIZATION_INTEGRATION_RELEASE_OFF,
  organizationIntegrationModeFor,
  organizationIntegrationReleaseFromSource,
} from "./organization-integration-release.js";

describe("organization integration release", () => {
  it("is off unless the deployment names a mode", () => {
    expect(organizationIntegrationReleaseFromSource({})).toEqual(
      ORGANIZATION_INTEGRATION_RELEASE_OFF,
    );
    expect(
      organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: "sometimes" }).mode,
    ).toBe("off");
    expect(organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: "" }).mode).toBe("off");
  });

  it("reads the named mode case-insensitively", () => {
    expect(
      organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: " Shadow " }).mode,
    ).toBe("shadow");
    expect(organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: "ENFORCE" }).mode).toBe(
      "enforce",
    );
  });

  it("enforces everywhere in enforce and nowhere in off", () => {
    const enforced = organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: "enforce" });
    expect(organizationIntegrationModeFor(enforced, "organization-1")).toBe("enforce");
    const off = organizationIntegrationReleaseFromSource({});
    expect(organizationIntegrationModeFor(off, "organization-1")).toBe("off");
  });

  it("enforces only for the organizations a gray release names", () => {
    const gray = organizationIntegrationReleaseFromSource({
      INTEGRATION_HUB_MODE: "gray",
      INTEGRATION_HUB_GRAY_ORGS: " organization-1, ,organization-2 ",
    });
    expect(organizationIntegrationModeFor(gray, "organization-1")).toBe("enforce");
    expect(organizationIntegrationModeFor(gray, "organization-2")).toBe("enforce");
    expect(organizationIntegrationModeFor(gray, "organization-3")).toBe("off");
    expect(organizationIntegrationModeFor(gray, "organization-10")).toBe("off");
  });

  it("keeps shadow as its own mode and treats a caller without a switch as enforced", () => {
    const shadow = organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: "shadow" });
    expect(organizationIntegrationModeFor(shadow, "organization-1")).toBe("shadow");
    expect(organizationIntegrationModeFor(undefined, "organization-1")).toBe("enforce");
  });
});

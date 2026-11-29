import { describe, expect, it } from "vitest";
import { organizationCredentialMaterial } from "./organization-credential.js";

describe("organizationCredentialMaterial", () => {
  it("sends a bare token as a bearer credential", () => {
    expect(organizationCredentialMaterial("  sk-live-token  ")).toEqual({
      secret: "sk-live-token",
    });
  });

  it("keeps a JSON material blob as the server's configuration", () => {
    const material = { headers: { "X-Api-Key": "abc" }, env: { REGION: "eu" } };
    expect(organizationCredentialMaterial(JSON.stringify(material))).toEqual(material);
  });

  it("treats a JSON string or array as an opaque token", () => {
    expect(organizationCredentialMaterial('"token"')).toEqual({ secret: '"token"' });
    expect(organizationCredentialMaterial("[1,2]")).toEqual({ secret: "[1,2]" });
  });

  it("adds nothing for an empty credential", () => {
    expect(organizationCredentialMaterial("   ")).toEqual({});
  });
});

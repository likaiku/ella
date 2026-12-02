import { describe, expect, it } from "vitest";
import { JsonColumnMismatchError } from "../database/json-column.js";
import { readStoredBusinessProfileVersionProfile } from "./business-profile-version.js";

const validProfile = {
  schemaVersion: 1,
  businessDomain: "customer_support",
  role: "Support agent",
  objectives: ["Answer questions"],
  responsibilities: ["Read policy"],
  constraints: [],
  escalationRules: [],
  responsePolicy: {},
};

describe("readStoredBusinessProfileVersionProfile", () => {
  it("rejects corrupt profile JSON", () => {
    expect(() =>
      readStoredBusinessProfileVersionProfile({ schemaVersion: 2 }, { id: "ver-1" }),
    ).toThrow(JsonColumnMismatchError);
  });

  it("parses a valid stored profile", () => {
    expect(readStoredBusinessProfileVersionProfile(validProfile, { id: "ver-2" })).toEqual(
      validProfile,
    );
  });
});

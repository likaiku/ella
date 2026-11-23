import { describe, expect, it } from "vitest";
import { sanitizeTelemetryPayload } from "./pi-telemetry-redaction.js";

const serialized = (value: unknown) => JSON.stringify(sanitizeTelemetryPayload(value).value);

describe("telemetry payload redaction", () => {
  it("redacts credential-shaped keys recursively, case and separator included", () => {
    const result = sanitizeTelemetryPayload({
      password: "hunter2",
      nested: {
        Authorization: "Bearer fixture-token",
        API_KEY: "sk-or-v1-fixture",
        headers: { Cookie: "session=fixture", "X-Trace": "keep-name" },
        access_token: "fixture-access",
        refreshToken: "fixture-refresh",
      },
      ClientSecret: "fixture-client",
    });
    const text = JSON.stringify(result.value);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("fixture-token");
    expect(text).not.toContain("sk-or-v1-fixture");
    expect(text).not.toContain("session=fixture");
    expect(text).not.toContain("fixture-access");
    expect(text).not.toContain("fixture-refresh");
    expect(text).not.toContain("fixture-client");
    expect(result.redacted).toBeGreaterThanOrEqual(7);
  });

  it("keeps harmless field names and numeric budgets", () => {
    const result = sanitizeTelemetryPayload({
      path: "notes/result.txt",
      max_tokens: 4096,
      tokenCount: 12,
    });
    expect(result.value).toEqual({ path: "notes/result.txt", max_tokens: 4096, tokenCount: 12 });
    expect(result.redacted).toBe(0);
  });

  it("redacts entries inside arrays", () => {
    const text = serialized({
      mcp: [
        { name: "search", arguments: { apiKey: "fixture-key", query: "public" } },
        { name: "fetch", arguments: { secret: "fixture-secret" } },
      ],
    });
    expect(text).not.toContain("fixture-key");
    expect(text).not.toContain("fixture-secret");
    expect(text).toContain("public");
  });

  it("sanitizes credential patterns in free-form strings and errors", () => {
    const text = serialized({
      message: "request failed with Bearer fixture-token and sk-fixture-key",
      error: { message: "api_key=fixture-key" },
    });
    expect(text).not.toContain("fixture-token");
    expect(text).not.toContain("sk-fixture-key");
    expect(text).not.toContain("fixture-key");
  });

  it("survives cycles and bounds metadata", () => {
    const value: { name: string; self?: unknown } = { name: "fixture" };
    value.self = value;
    const result = sanitizeTelemetryPayload(value);
    expect(result.value).toEqual({ name: "fixture", self: "[circular]" });
    expect(result.keys).toEqual(["name", "self"]);
    expect(result.bytes).toBeGreaterThan(0);
  });

  it("handles non-object payloads without inventing metadata", () => {
    const result = sanitizeTelemetryPayload("plain text");
    expect(result.value).toBe("plain text");
    expect(result.keys).toEqual([]);
    expect(result.bytes).toBeGreaterThan(0);
  });
});

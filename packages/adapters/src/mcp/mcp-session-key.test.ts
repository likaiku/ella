import { describe, expect, it } from "vitest";
import { mcpSessionKey } from "./mcp-connector.js";

describe("mcpSessionKey", () => {
  it("separates a personal session from an organization session with the same row id", () => {
    const context = { spaceId: "space-1", userId: "user-1" };
    expect(mcpSessionKey({ id: "server-1", integrationId: null }, context)).toBe(
      "server-1 personal space-1 user-1",
    );
    expect(mcpSessionKey({ id: "server-1", integrationId: "integration-1" }, context)).toBe(
      "server-1 integration-1 space-1 user-1",
    );
  });

  it("keeps spaces and identities apart", () => {
    const server = { id: "server-1", integrationId: "integration-1" };
    expect(mcpSessionKey(server, { spaceId: "space-1", userId: "user-1" })).not.toBe(
      mcpSessionKey(server, { spaceId: "space-2", userId: "user-1" }),
    );
    expect(mcpSessionKey(server, { spaceId: "space-1", userId: "user-1" })).not.toBe(
      mcpSessionKey(server, { spaceId: "space-1", userId: "user-2" }),
    );
  });
});

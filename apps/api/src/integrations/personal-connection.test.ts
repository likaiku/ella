import { IsolationError } from "@ella/db";
import { describe, expect, it } from "vitest";
import { personalConnectionList, personalConnectionRead } from "./personal-connection.js";

const createdAt = new Date("2026-01-02T03:04:05.000Z");

function row(status: string, id = "conn-1") {
  return {
    id,
    connectorId: "catalog",
    provider: "mail",
    displayName: "Mail",
    status,
    allowedTools: ["send"],
    createdAt,
  };
}

describe("personal connection console", () => {
  it("keeps a revoked account revoked and reads health from that stored lifecycle", () => {
    expect(personalConnectionRead(row("revoked"))).toEqual({
      id: "conn-1",
      connectorId: "catalog",
      provider: "mail",
      displayName: "Mail",
      status: "revoked",
      health: { status: "unavailable", reason: "The connection was revoked." },
      capabilities: [],
      allowedTools: ["send"],
      createdAt: "2026-01-02T03:04:05.000Z",
    });
  });

  it("reads health for the other stored personal statuses", () => {
    expect(personalConnectionRead(row("connected")).health).toEqual({ status: "ok" });
    expect(personalConnectionRead(row("pending")).health).toEqual({
      status: "unknown",
      reason: "The connection is not finished.",
    });
    expect(personalConnectionRead(row("error")).health).toEqual({
      status: "degraded",
      reason: "The connection is in an error state.",
    });
  });

  it("leaves an organization disabled status and an unknown status out of the list", () => {
    expect(
      personalConnectionList([
        row("connected", "live"),
        row("disabled", "org-status"),
        row("mystery", "unknown"),
        row("revoked", "ended"),
      ]).map((connection) => connection.id),
    ).toEqual(["live", "ended"]);
    expect(() => personalConnectionRead(row("disabled"))).toThrow(IsolationError);
  });
});

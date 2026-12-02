import { describe, expect, it, vi } from "vitest";
import { IsolationError } from "../database/scope.js";
import { OrganizationAdminRequiredError } from "./organization-members.js";
import { organizationOverview } from "./organization-overview.js";

const actor = { organizationId: "org", userId: "owner" };
const checked = { _all: 1, healthCheckedAt: 1 };

function fixture() {
  return {
    member: {
      findFirst: vi
        .fn<() => Promise<{ role: string } | null>>()
        .mockResolvedValue({ role: "admin" }),
      count: vi.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(2),
    },
    space: { findMany: vi.fn().mockResolvedValue([{ id: "active" }]) },
    bot: { count: vi.fn().mockResolvedValue(4) },
    run: {
      groupBy: vi.fn().mockResolvedValue([
        { status: "completed", _count: { _all: 2 } },
        { status: "failed", _count: { _all: 1 } },
        { status: "queued", _count: { _all: 2 } },
      ]),
    },
    usageRecord: {
      aggregate: vi
        .fn()
        .mockResolvedValue({
          _sum: { totalTokens: 1000, costUsd: 1.25 },
          _count: { _all: 2, totalTokens: 2, costUsd: 1 },
        }),
    },
    workflowExecution: { count: vi.fn().mockResolvedValue(12) },
    organizationKnowledgeDocument: { count: vi.fn().mockResolvedValue(2) },
    externalMessage: { count: vi.fn().mockResolvedValue(6) },
    messagingInstallation: {
      groupBy: vi.fn().mockResolvedValue([{ healthStatus: "healthy", _count: checked }]),
    },
    mcpServer: { groupBy: vi.fn().mockResolvedValue([{ healthStatus: "ok", _count: checked }]) },
  };
}

describe("organizationOverview", () => {
  it("aggregates source values, excludes pending runs from the failure rate and withholds incomplete cost", async () => {
    const db = fixture();
    expect(await organizationOverview(db as never, actor)).toMatchObject({
      members: { value: 3 },
      activeMembers: { value: 2 },
      agents: { value: 4 },
      agentRuns: { value: 5 },
      workflowRuns: { value: 12 },
      knowledgeDocuments: { value: 2 },
      channelMessages: { value: 6 },
      usageTokens: { value: 1000 },
      usageCostUsd: { availability: "unavailable" },
      runFailureRate: { value: 1 / 3 },
      health: { value: "healthy" },
    });
  });

  it("keeps a failed probe visible when another connection has never reported", async () => {
    const db = fixture();
    db.mcpServer.groupBy.mockResolvedValue([
      { healthStatus: "unknown", _count: { _all: 1, healthCheckedAt: 0 } },
    ]);
    expect((await organizationOverview(db as never, actor)).health.availability).toBe(
      "unavailable",
    );
    db.messagingInstallation.groupBy.mockResolvedValue([
      { healthStatus: "unhealthy", _count: checked },
    ]);
    expect((await organizationOverview(db as never, actor)).health.value).toBe("degraded");
  });

  it("propagates a database failure", async () => {
    const db = fixture();
    const error = new Error("database unavailable");
    db.workflowExecution.count.mockRejectedValue(error);
    await expect(organizationOverview(db as never, actor)).rejects.toBe(error);
  });

  it.each(["member", "guest", null])("rejects %s before aggregating", async (role) => {
    const db = fixture();
    db.member.findFirst.mockResolvedValue(role ? { role } : null);
    await expect(organizationOverview(db as never, actor)).rejects.toBeInstanceOf(
      role ? OrganizationAdminRequiredError : IsolationError,
    );
    expect(db.space.findMany).not.toHaveBeenCalled();
  });
});

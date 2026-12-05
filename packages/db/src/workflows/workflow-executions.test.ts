import { describe, expect, it, vi } from "vitest";
import { listWorkflowExecutions } from "./workflow-api.js";

const findMany = vi.fn();

describe("listWorkflowExecutions", () => {
  it("lists a Space's newest executions with their workflow name and ISO times", async () => {
    findMany.mockResolvedValue([
      {
        id: "exec-1",
        workflowDefinitionId: "def-1",
        status: "RUNNING",
        startedByUserId: "user-1",
        startedAt: new Date("2026-12-05T10:00:00.000Z"),
        finishedAt: null,
        workflowDefinition: { name: "Intake" },
      },
      {
        id: "exec-2",
        workflowDefinitionId: "def-2",
        status: "COMPLETED",
        startedByUserId: "user-2",
        startedAt: null,
        finishedAt: new Date("2026-12-05T11:00:00.000Z"),
        workflowDefinition: { name: "Weekly report" },
      },
    ]);

    const rows = await listWorkflowExecutions(
      { workflowExecution: { findMany } } as never,
      "space-1",
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId: "space-1" },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    );
    expect(rows).toEqual([
      {
        id: "exec-1",
        workflowDefinitionId: "def-1",
        workflowName: "Intake",
        status: "running",
        startedAt: "2026-12-05T10:00:00.000Z",
        finishedAt: null,
        startedByUserId: "user-1",
      },
      {
        id: "exec-2",
        workflowDefinitionId: "def-2",
        workflowName: "Weekly report",
        status: "succeeded",
        startedAt: null,
        finishedAt: "2026-12-05T11:00:00.000Z",
        startedByUserId: "user-2",
      },
    ]);
  });
});

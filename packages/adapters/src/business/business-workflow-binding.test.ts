import { readBusinessRunWorkflowExecution } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import {
  acceptBusinessWorkflowBinding,
  startBoundBusinessWorkflow,
} from "./business-workflow-binding.js";

const definition = {
  schemaVersion: 1,
  nodes: [
    { nodeKey: "read", type: "tool", config: { toolName: "read_file", botId: "bot-1" } },
    { nodeKey: "done", type: "end", config: {} },
  ],
  edges: [{ source: "read", target: "done" }],
};

type WorkflowVersion = {
  id: string;
  versionNumber: number;
  status: string;
  spaceId: string;
  workflowDefinitionId: string;
  definitionDigest: string;
  definition: unknown;
};

type WorkflowBinding = {
  spaceId: string;
  botId: string;
  enabled: boolean;
  workflowDefinitionId: string;
  workflowVersionId: string;
  workflowDefinition: { userId: string; spaceId: string; name: string };
  workflowVersion: WorkflowVersion;
};

function binding(
  overrides: Partial<Omit<WorkflowBinding, "workflowVersion">> & {
    workflowVersion?: Partial<WorkflowVersion>;
  } = {},
): WorkflowBinding {
  const workflowVersion = {
    id: "ver-9",
    versionNumber: 2,
    status: "published",
    spaceId: "space-1",
    workflowDefinitionId: "def-1",
    definitionDigest: "sha256:pinned",
    definition,
    ...overrides.workflowVersion,
  };
  return {
    spaceId: "space-1",
    botId: "bot-1",
    enabled: true,
    workflowDefinitionId: "def-1",
    workflowVersionId: "ver-9",
    workflowDefinition: { userId: "user-1", spaceId: "space-1", name: "Refund review" },
    ...overrides,
    workflowVersion,
  };
}

const expected = {
  spaceId: "space-1",
  botId: "bot-1",
  definitionId: "def-1",
  versionNumber: 2,
};

describe("approved business workflow bindings", () => {
  it("rejects an unpublished, disabled, cross-space, or unpinned version", () => {
    expect(acceptBusinessWorkflowBinding(binding(), expected)?.workflowVersionId).toBe("ver-9");
    expect(
      acceptBusinessWorkflowBinding(
        binding({
          workflowVersion: { ...binding().workflowVersion, status: "draft" },
        }),
        expected,
      ),
    ).toBeNull();
    expect(acceptBusinessWorkflowBinding(binding({ enabled: false }), expected)).toBeNull();
    expect(acceptBusinessWorkflowBinding(binding({ spaceId: "space-2" }), expected)).toBeNull();
    expect(
      acceptBusinessWorkflowBinding(
        binding({
          workflowDefinition: { userId: "user-1", spaceId: "space-2", name: "Refund review" },
        }),
        expected,
      ),
    ).toBeNull();
    expect(
      acceptBusinessWorkflowBinding(
        binding({
          workflowVersion: { ...binding().workflowVersion, spaceId: "space-2" },
        }),
        expected,
      ),
    ).toBeNull();
    expect(
      acceptBusinessWorkflowBinding(
        binding({
          workflowVersion: { ...binding().workflowVersion, versionNumber: 4, id: "ver-4" },
          workflowVersionId: "ver-4",
        }),
        expected,
      ),
    ).toBeNull();
  });

  it("starts only the pinned published version for this space and run user", async () => {
    const harness = createHarness([binding()]);
    const started = await startBoundBusinessWorkflow(harness.deps(), {
      spaceId: "space-1",
      botId: "bot-1",
      userId: "user-1",
      runId: "run-1",
      definitionId: "def-1",
      versionNumber: 2,
      input: { order: "1001" },
    });
    expect(started.workflowVersionId).toBe("ver-9");
    expect(started.status).toBe("queued");
    expect(harness.executions).toHaveLength(1);
    expect(harness.executions[0]).toMatchObject({
      spaceId: "space-1",
      workflowVersionId: "ver-9",
      startedByUserId: "user-1",
      idempotencyKey: "business-run:run-1:ver-9",
    });
    expect(harness.events[0]?.payload).toMatchObject({ sourceRunId: "run-1" });
    expect(harness.queries[0]).toMatchObject({
      spaceId: "space-1",
      botId: "bot-1",
      enabled: true,
      workflowDefinitionId: "def-1",
      workflowVersion: {
        versionNumber: 2,
        spaceId: "space-1",
        status: { in: ["published", "PUBLISHED"] },
      },
    });
  });

  it("does not start an unpublished or cross-space workflow", async () => {
    const unpublished = createHarness([
      binding({ workflowVersion: { ...binding().workflowVersion, status: "draft" } }),
    ]);
    await expect(start(unpublished)).rejects.toMatchObject({ code: "workflow.forbidden" });
    expect(unpublished.executions).toHaveLength(0);

    const otherSpace = createHarness([binding({ spaceId: "space-2" })]);
    await expect(start(otherSpace)).rejects.toMatchObject({ code: "workflow.forbidden" });
    expect(otherSpace.executions).toHaveLength(0);
  });

  it("keeps the business run on the same execution after the workflow resumes", async () => {
    const harness = createHarness([binding()]);
    const started = await start(harness);
    harness.executions[0]!.status = "WAITING_APPROVAL";
    harness.executions[0]!.status = "RUNNING";
    const linked = await readBusinessRunWorkflowExecution(harness.deps().prisma as never, {
      spaceId: "space-1",
      runId: "run-1",
      workflowVersionId: "ver-9",
    });
    expect(linked).toMatchObject({
      id: started.id,
      workflowVersionId: "ver-9",
      startedByUserId: "user-1",
      status: "RUNNING",
    });
    const again = await start(harness);
    expect(again.id).toBe(started.id);
    expect(harness.executions).toHaveLength(1);
    expect(harness.enqueued).toBe(1);
  });
});

function start(harness: ReturnType<typeof createHarness>) {
  return startBoundBusinessWorkflow(harness.deps(), {
    spaceId: "space-1",
    botId: "bot-1",
    userId: "user-1",
    runId: "run-1",
    definitionId: "def-1",
    versionNumber: 2,
  });
}

function createHarness(rows: WorkflowBinding[]) {
  const executions: Array<Record<string, unknown>> = [];
  const events: Array<{ payload: unknown }> = [];
  const queries: unknown[] = [];
  let enqueued = 0;
  const version = binding().workflowVersion;
  const matches = (row: object, where: object) =>
    Object.entries(where).every(([key, value]) => {
      const current = (row as Record<string, unknown>)[key];
      if (value && typeof value === "object" && "in" in value) {
        return (value.in as unknown[]).includes(current);
      }
      if (value && typeof value === "object") return true;
      return current === value;
    });
  const executionFind = async ({ where }: { where: Record<string, unknown> }) => {
    const found = executions.find((row) => matches(row, where));
    if (!found) return null;
    return { ...found, workflowVersion: { definitionDigest: version.definitionDigest } };
  };
  const tx = {
    $queryRaw: async () => [{ id: "space-1" }],
    workflowVersion: {
      findFirst: async ({ where }: { where: { id?: string; spaceId?: string } }) =>
        where.id === version.id && where.spaceId === version.spaceId ? version : null,
    },
    workflowExecution: {
      findFirst: executionFind,
      count: async () => 0,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        executions.push(data);
        return data;
      },
    },
    workflowNodeExecution: { createMany: async () => ({ count: 2 }) },
    workflowExecutionEvent: {
      create: async ({ data }: { data: { payload: unknown } }) => {
        events.push(data);
        return data;
      },
    },
  };
  const prisma = {
    space: {
      findUnique: async () => ({
        workflowQuota: {},
        organization: { id: "org-1", workflowQuota: {} },
      }),
    },
    businessAgentWorkflow: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        queries.push(where);
        const versionWhere = where.workflowVersion as Record<string, unknown> | undefined;
        return (
          rows.find((row) => {
            if (!matches(row, where)) return false;
            if (!versionWhere) return true;
            return matches(row.workflowVersion, versionWhere);
          }) ?? null
        );
      },
    },
    workflowVersion: tx.workflowVersion,
    workflowExecution: { findFirst: executionFind },
    $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  };
  return {
    executions,
    events,
    queries,
    get enqueued() {
      return enqueued;
    },
    deps: () => ({
      prisma: prisma as never,
      jobs: {
        enqueue: vi.fn(),
        enqueueIn: async () => {
          enqueued += 1;
        },
      },
    }),
  };
}

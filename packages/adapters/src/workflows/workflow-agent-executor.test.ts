import { WorkflowExecutionError } from "@ella/core";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowAgentExecutionStore } from "./workflow-agent-executor.js";
import { executeWorkflowAgentNode } from "./workflow-agent-executor.js";

const agentNode = {
  nodeKey: "agent",
  type: "agent" as const,
  config: { botId: "bot-1" },
};

const definition = {
  schemaVersion: 1 as const,
  nodes: [agentNode, { nodeKey: "done", type: "end" as const, config: {} }],
  edges: [{ source: "agent", target: "done" }],
};

function baseStore(
  overrides: Partial<WorkflowAgentExecutionStore> = {},
): WorkflowAgentExecutionStore {
  return {
    resolveActor: vi.fn(async () => ({ kind: "user" as const, userId: "user-1" })),
    loadBot: vi.fn(async () => ({ id: "bot-1", spaceId: "space-1" })),
    publishedConfigDigest: vi.fn(async () => `sha256:${"a".repeat(64)}`),
    authorizeAgentRun: vi.fn(async () => undefined),
    recordAgentStarted: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("executeWorkflowAgentNode", () => {
  it("fails closed for a service principal without a mapped user", async () => {
    const store = baseStore({
      resolveActor: vi.fn(async () => ({
        kind: "service" as const,
        principalId: "svc-1",
        mappedUserId: null,
      })),
    });
    await expect(
      executeWorkflowAgentNode(
        {
          prisma: { $transaction: vi.fn() } as never,
          jobs: { enqueue: vi.fn() },
          store,
        },
        {
          spaceId: "space-1",
          nodeExecutionId: "node-1",
          nodeKey: "agent",
          ordinal: 1,
          workflowExecutionId: "exec-1",
          workflowVersionId: "ver-1",
          definitionDigest: "sha256:abc",
          versionDefinitionDigest: "sha256:abc",
          startedByUserId: "svc-1",
          node: agentNode,
        },
        definition,
      ),
    ).rejects.toBeInstanceOf(WorkflowExecutionError);
  });

  it("passes the node timeout onto the run owned by that attempt", async () => {
    const created: Record<string, unknown>[] = [];
    const tx = {
      thread: { create: async () => ({ id: "thread-1" }) },
      task: { create: async () => ({ id: "task-1" }) },
      run: {
        findFirst: async () => null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          created.push(data);
          return { id: "run-1" };
        },
      },
    };
    await executeWorkflowAgentNode(
      {
        prisma: {
          $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
        } as never,
        jobs: { enqueue: vi.fn(async () => undefined) },
        store: baseStore(),
      },
      {
        spaceId: "space-1",
        nodeExecutionId: "node-1",
        nodeKey: "agent",
        ordinal: 1,
        workflowExecutionId: "exec-1",
        workflowVersionId: "ver-1",
        definitionDigest: "sha256:abc",
        versionDefinitionDigest: "sha256:abc",
        startedByUserId: "user-1",
        node: { ...agentNode, timeoutMs: 15_000 },
      },
      {
        ...definition,
        nodes: [{ ...agentNode, timeoutMs: 15_000 }, definition.nodes[1]!],
      },
    );
    const stamped = created[0] as { createdAt: Date; deadlineAt: Date; clientNonce: string };
    expect(stamped.clientNonce).toBe("workflow-node:node-1:1");
    expect(stamped.deadlineAt.getTime() - stamped.createdAt.getTime()).toBe(15_000);
  });
});

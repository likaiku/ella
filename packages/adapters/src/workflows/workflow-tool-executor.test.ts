import { readWorkflowToolPrompt } from "@ella/contracts";
import { WorkflowExecutionError } from "@ella/core";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowAgentExecutionStore } from "./workflow-agent-executor.js";
import { executeWorkflowToolNode } from "./workflow-tool-executor.js";

const toolNode = {
  nodeKey: "call",
  type: "tool" as const,
  config: { botId: "bot-1", toolName: "tickets.read" },
};

const definition = {
  schemaVersion: 1 as const,
  nodes: [toolNode, { nodeKey: "done", type: "end" as const, config: {} }],
  edges: [{ source: "call", target: "done" }],
};

const action = {
  kind: "workflow.tool" as const,
  botId: "bot-1",
  toolName: "tickets.read",
  arguments: { ticketId: "T-1" },
  executionId: "workflow-tool:node-1:1",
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

function input() {
  return {
    spaceId: "space-1",
    nodeExecutionId: "node-1",
    nodeKey: "call",
    ordinal: 1,
    workflowExecutionId: "exec-1",
    workflowVersionId: "ver-1",
    definitionDigest: "sha256:abc",
    versionDefinitionDigest: "sha256:abc",
    startedByUserId: "user-1",
    node: toolNode,
    action,
  };
}

describe("executeWorkflowToolNode", () => {
  it("fails closed for a service principal without a mapped user", async () => {
    const store = baseStore({
      resolveActor: vi.fn(async () => ({
        kind: "service" as const,
        principalId: "svc-1",
        mappedUserId: null,
      })),
    });
    await expect(
      executeWorkflowToolNode(
        { prisma: { $transaction: vi.fn() } as never, jobs: { enqueue: vi.fn() }, store },
        input(),
        definition,
      ),
    ).rejects.toBeInstanceOf(WorkflowExecutionError);
  });

  it("stores one action on the run and wakes that same run again", async () => {
    const prompts: string[] = [];
    const runs: { id: string }[] = [];
    const tx = {
      thread: {
        create: async () => ({ id: `thread-${prompts.length + 1}` }),
      },
      task: {
        create: async ({ data }: { data: { prompt: string } }) => {
          prompts.push(data.prompt);
          return { id: `task-${prompts.length}` };
        },
      },
      run: {
        findFirst: async () => runs[0] ?? null,
        create: async () => {
          const row = { id: "run-1" };
          runs.push(row);
          return row;
        },
      },
    };
    const enqueue = vi.fn(async () => undefined);
    const store = baseStore();
    const deps = {
      prisma: { $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) },
      jobs: { enqueue },
      store,
    };
    const first = await executeWorkflowToolNode(deps as never, input(), definition);
    const second = await executeWorkflowToolNode(deps as never, input(), definition);
    expect(first.runId).toBe("run-1");
    expect(second.runId).toBe(first.runId);
    expect(prompts).toHaveLength(1);
    expect(readWorkflowToolPrompt(prompts[0]!)).toEqual(action);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(runs).toHaveLength(1);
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
    await executeWorkflowToolNode(
      {
        prisma: {
          $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
        } as never,
        jobs: { enqueue: vi.fn(async () => undefined) },
        store: baseStore(),
      },
      { ...input(), node: { ...toolNode, timeoutMs: 15_000 } },
      {
        ...definition,
        nodes: [{ ...toolNode, timeoutMs: 15_000 }, definition.nodes[1]!],
      },
    );
    const stamped = created[0] as { deadlineAt: Date; createdAt: Date; trigger: string };
    expect(stamped.trigger).toBe("workflow_tool");
    expect(stamped.deadlineAt.getTime() - stamped.createdAt.getTime()).toBe(15_000);
  });
});

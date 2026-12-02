import { describe, expect, it, vi } from "vitest";
import { createWorkflowAgentRunInTransaction } from "./workflow-agent-run.js";

function client() {
  const runs: { id: string; threadId: string; clientNonce: string }[] = [];
  const created: Record<string, unknown>[] = [];
  const tx = {
    thread: { create: vi.fn(async () => ({ id: `thread-${runs.length + 1}` })) },
    task: { create: vi.fn(async () => ({ id: `task-${runs.length + 1}` })) },
    run: {
      findFirst: vi.fn(async ({ where }: { where: { clientNonce: string } }) => {
        return runs.find((run) => run.clientNonce === where.clientNonce) ?? null;
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        const row = {
          id: `run-${runs.length + 1}`,
          threadId: String(data.threadId),
          clientNonce: String(data.clientNonce),
        };
        runs.push(row);
        return { id: row.id };
      }),
    },
  };
  return { tx, created };
}

const input = {
  spaceId: "space-1",
  botId: "bot-1",
  userId: "user-1",
  nodeExecutionId: "node-1",
  ordinal: 2,
  prompt: "Workflow node agent",
};

describe("createWorkflowAgentRunInTransaction", () => {
  it("leaves the product lifetime in place when the node sets no timeout", async () => {
    const { tx, created } = client();
    const createdRun = await createWorkflowAgentRunInTransaction(tx as never, input);
    expect(createdRun.runId).toBe("run-1");
    expect(created[0]).not.toHaveProperty("deadlineAt");
    expect(created[0]).not.toHaveProperty("createdAt");
    expect(created[0]).toMatchObject({
      clientNonce: "workflow-node:node-1:2",
      trigger: "workflow",
      status: "queued",
    });
  });

  it("stores an explicit timeout as the owned run deadline, including zero", async () => {
    const { tx, created } = client();
    await createWorkflowAgentRunInTransaction(tx as never, { ...input, timeoutMs: 30_000 });
    const stamped = created[0] as { createdAt: Date; deadlineAt: Date };
    expect(stamped.deadlineAt.getTime() - stamped.createdAt.getTime()).toBe(30_000);

    const immediate = client();
    await createWorkflowAgentRunInTransaction(immediate.tx as never, {
      ...input,
      nodeExecutionId: "node-2",
      timeoutMs: 0,
    });
    const zero = immediate.created[0] as { createdAt: Date; deadlineAt: Date };
    expect(zero.deadlineAt.getTime()).toBe(zero.createdAt.getTime());
  });

  it("keeps the first deadline when the same attempt is delivered again", async () => {
    const { tx, created } = client();
    const first = await createWorkflowAgentRunInTransaction(tx as never, {
      ...input,
      timeoutMs: 30_000,
    });
    const second = await createWorkflowAgentRunInTransaction(tx as never, {
      ...input,
      timeoutMs: 1_000,
    });
    expect(second).toEqual(first);
    expect(created).toHaveLength(1);
    const stamped = created[0] as { createdAt: Date; deadlineAt: Date };
    expect(stamped.deadlineAt.getTime() - stamped.createdAt.getTime()).toBe(30_000);
  });
});

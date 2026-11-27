import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "../database/client.js";
import { appendEventInTransaction } from "./events.js";

function transaction() {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    ...data,
    id: "event-1",
    createdAt: new Date("2026-11-27T00:00:00.000Z"),
  }));
  const tx = {
    thread: { update: vi.fn(async () => ({ nextEventSeq: 4 })) },
    run: {
      findUnique: vi.fn(async () => ({
        status: "running",
        startedAt: new Date("2026-11-27T00:00:00.000Z"),
        firstResponseAt: null,
        userId: "user-1",
        leaseOwner: "worker-1",
        leaseFence: 1,
      })),
    },
    event: { create },
  } as unknown as Prisma.TransactionClient;
  return { tx, create };
}

const base = {
  spaceId: "space-1",
  threadId: "thread-1",
  botId: "bot-1",
  runId: "run-1",
  type: "run.phase.changed" as const,
  payload: { phase: "planning" },
};

describe("versioned run event metadata", () => {
  it("persists server-supplied version, actor and trace with the event", async () => {
    const { tx, create } = transaction();

    await appendEventInTransaction(tx, {
      ...base,
      payloadVersion: 1,
      actorType: "system",
      actorId: "run-1",
      traceId: "trace-1",
    });

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        payloadVersion: 1,
        actorType: "system",
        actorId: "run-1",
        traceId: "trace-1",
      }),
    });
  });

  it("rejects unsupported versions before allocating a thread sequence", async () => {
    const { tx, create } = transaction();

    await expect(appendEventInTransaction(tx, { ...base, payloadVersion: 2 })).rejects.toThrow(
      "Invalid versioned run event",
    );
    expect(tx.thread.update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    { type: "run.phase.changed", payload: { phase: "planning", raw: "private" } },
    { type: "run.phase.changed", payload: { phase: "invented" } },
    { type: "run.started", payload: {} },
    { type: "run.cancelled", payload: { reasonCode: "user_cancelled" } },
  ])("rejects invalid v1 type and payload $type", async ({ type, payload }) => {
    const { tx, create } = transaction();

    await expect(
      appendEventInTransaction(tx, {
        ...base,
        type: type as typeof base.type,
        payload,
        payloadVersion: 1,
      }),
    ).rejects.toThrow("Invalid versioned run event");
    expect(tx.thread.update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    { actorType: "admin", actorId: "person-1" },
    { actorType: "user" },
    { actorId: "user-1" },
  ])("rejects incomplete or unsafe actor metadata", async (actor) => {
    const { tx } = transaction();

    await expect(
      appendEventInTransaction(tx, { ...base, payloadVersion: 1, ...actor }),
    ).rejects.toThrow("Invalid versioned run event");
    expect(tx.thread.update).not.toHaveBeenCalled();
  });

  it("leaves metadata null for legacy writers", async () => {
    const { tx, create } = transaction();

    await appendEventInTransaction(tx, base);

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        payloadVersion: null,
        actorType: null,
        actorId: null,
        traceId: null,
      }),
    });
  });
});

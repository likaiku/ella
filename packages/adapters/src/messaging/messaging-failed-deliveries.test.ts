import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { createFailedDeliveries, FAILED_DELIVERY_LIMIT } from "./messaging-failed-deliveries.js";

type Row = {
  id: string;
  kind: string;
  identityId: string | null;
  threadId: string | null;
  sourceMessageId: string | null;
  status: string;
  deliveredAt: Date | null;
  failureCode: string | null;
  updatedAt: Date;
};

/**
 * Just what the service reads: outbound rows, the linked accounts and threads that say which
 * Space a conversation belongs to, and the update that puts a failed row back in line.
 */
function fakePrisma(input: {
  rows: Row[];
  identities?: Array<{ id: string; spaceId: string }>;
  sources?: Array<{ id: string; thread: { spaceId: string } }>;
  threads?: Array<{ id: string; spaceId: string }>;
}) {
  const updateMany = vi.fn(
    async ({
      where,
      data,
    }: {
      where: { id: string; status: string; deliveredAt: null; failureCode: string };
      data: object;
    }) => {
      const row = input.rows.find((candidate) => candidate.id === where.id);
      if (
        !row ||
        row.status !== where.status ||
        row.deliveredAt !== where.deliveredAt ||
        row.failureCode !== where.failureCode
      )
        return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  );
  const prisma = {
    $transaction: (operation: (tx: PrismaClient) => unknown) => operation(prisma),
    messagingOutbound: {
      findMany: vi.fn(async ({ take, where }: { take: number; where: { status: string } }) =>
        input.rows
          .filter((row) => row.status === where.status && row.deliveredAt === null)
          .slice(0, take),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          input.rows.find((row) => row.id === where.id) ?? null,
      ),
      updateMany,
    },
    messagingIdentity: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        (input.identities ?? []).filter((row) => where.id.in.includes(row.id)),
      ),
    },
    message: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        (input.sources ?? []).filter((row) => where.id.in.includes(row.id)),
      ),
    },
    thread: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        (input.threads ?? []).filter((row) => where.id.in.includes(row.id)),
      ),
    },
  } as unknown as PrismaClient;
  const jobs = { enqueueIn: vi.fn(async () => undefined) };
  return { prisma, jobs, updateMany };
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute));

function row(overrides: Partial<Row> & Pick<Row, "id">): Row {
  return {
    kind: "dm",
    identityId: null,
    threadId: null,
    sourceMessageId: null,
    status: "failed",
    deliveredAt: null,
    failureCode: "retry_exhausted",
    updatedAt: at(0),
    ...overrides,
  };
}

describe("failed chat deliveries", () => {
  it("lists unconfirmed group replies only in the source message's Space", async () => {
    const { prisma, jobs } = fakePrisma({
      rows: [
        row({
          id: "mine",
          kind: "group",
          threadId: "shared-room",
          sourceMessageId: "a",
          status: "unknown",
        }),
        row({
          id: "other",
          kind: "group",
          threadId: "shared-room",
          sourceMessageId: "b",
          status: "unknown",
        }),
        row({ id: "intro", kind: "intro", threadId: "shared-room", status: "unknown" }),
      ],
      sources: [
        { id: "a", thread: { spaceId: "space-1" } },
        { id: "b", thread: { spaceId: "space-2" } },
      ],
    });
    const deliveries = createFailedDeliveries({ prisma, jobs, send: vi.fn() });

    expect(await deliveries.listUnconfirmed({ spaceId: "space-1" })).toEqual([
      { id: "mine", kind: "group", updatedAt: at(0).toISOString() },
    ]);
    expect(await deliveries.list({ spaceId: "space-1" })).toEqual([]);
  });
  it("does not expose or resend a confirmed delivery with a legacy failure status", async () => {
    const { prisma, jobs } = fakePrisma({
      rows: [row({ id: "confirmed", identityId: "linked", deliveredAt: at(1) })],
      identities: [{ id: "linked", spaceId: "space-1" }],
    });
    const send = vi.fn();
    const deliveries = createFailedDeliveries({ prisma, jobs, send });

    expect(await deliveries.list({ spaceId: "space-1" })).toEqual([]);
    await deliveries.resend({ spaceId: "space-1", id: "confirmed" });
    expect(send).not.toHaveBeenCalled();
  });

  it("lists a Space's failed replies as kinds and times, never text or handles", async () => {
    const { prisma, jobs } = fakePrisma({
      rows: [
        row({ id: "a", identityId: "id-1", updatedAt: at(2) }),
        row({
          id: "b",
          threadId: "th-1",
          kind: "team",
          updatedAt: at(1),
          failureCode: "permanent_refusal",
        }),
      ],
      identities: [{ id: "id-1", spaceId: "space-1" }],
      threads: [{ id: "th-1", spaceId: "space-1" }],
    });
    const deliveries = createFailedDeliveries({ prisma, jobs, send: vi.fn() });

    const failed = await deliveries.list({ spaceId: "space-1" });

    expect(failed).toEqual([
      {
        id: "a",
        kind: "direct",
        failedAt: at(2).toISOString(),
        failureCode: "retry_exhausted",
        canRetry: true,
      },
      {
        id: "b",
        kind: "team",
        failedAt: at(1).toISOString(),
        failureCode: "permanent_refusal",
        canRetry: false,
      },
    ]);
  });

  it("leaves out another Space's failure and rows it does not know", async () => {
    const { prisma, jobs } = fakePrisma({
      rows: [
        row({ id: "elsewhere", identityId: "id-2" }),
        row({ id: "unknown-kind", identityId: "id-1", kind: "digest" }),
        row({ id: "mine", identityId: "id-1" }),
      ],
      identities: [
        { id: "id-1", spaceId: "space-1" },
        { id: "id-2", spaceId: "space-2" },
      ],
    });
    const deliveries = createFailedDeliveries({ prisma, jobs, send: vi.fn() });

    expect((await deliveries.list({ spaceId: "space-1" })).map(({ id }) => id)).toEqual(["mine"]);
  });

  it("sends a failed reply again by putting the same row back in line", async () => {
    const { prisma, jobs, updateMany } = fakePrisma({
      rows: [row({ id: "a", identityId: "id-1" })],
      identities: [{ id: "id-1", spaceId: "space-1" }],
    });
    const send = vi.fn(async () => undefined);
    const deliveries = createFailedDeliveries({ prisma, jobs, send });

    await deliveries.resend({ spaceId: "space-1", id: "a" });

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "a", status: "failed", deliveredAt: null, failureCode: "retry_exhausted" },
      data: { status: "pending", claimedAt: null, providerHandle: null, failureCode: null },
    });
    expect(send).toHaveBeenCalledWith([{ identityId: "id-1" }]);
  });

  it("lists an older failure without offering a retry when its cause is unknown", async () => {
    const { prisma, jobs } = fakePrisma({
      rows: [row({ id: "legacy", identityId: "id-1", failureCode: null })],
      identities: [{ id: "id-1", spaceId: "space-1" }],
    });
    const send = vi.fn(async () => undefined);
    const deliveries = createFailedDeliveries({ prisma, jobs, send });

    expect(await deliveries.list({ spaceId: "space-1" })).toMatchObject([
      { id: "legacy", canRetry: false },
    ]);
    await expect(deliveries.resend({ spaceId: "space-1", id: "legacy" })).rejects.toMatchObject({
      code: "messaging_delivery_not_retryable",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["retry", "unknown"])("does not reopen a delivery in %s", async (status) => {
    const { prisma, jobs } = fakePrisma({
      rows: [row({ id: "a", threadId: "th-1", status })],
      threads: [{ id: "th-1", spaceId: "space-1" }],
    });
    const send = vi.fn(async () => undefined);
    const deliveries = createFailedDeliveries({ prisma, jobs, send });

    await deliveries.resend({ spaceId: "space-1", id: "a" });

    expect(send).not.toHaveBeenCalled();
    expect(jobs.enqueueIn).not.toHaveBeenCalled();
  });

  it("answers another Space's failure as not found, and sends nothing", async () => {
    const { prisma, jobs } = fakePrisma({
      rows: [row({ id: "a", identityId: "id-2" })],
      identities: [{ id: "id-2", spaceId: "space-2" }],
    });
    const send = vi.fn(async () => undefined);
    const deliveries = createFailedDeliveries({ prisma, jobs, send });

    await expect(deliveries.resend({ spaceId: "space-1", id: "a" })).rejects.toMatchObject({
      kind: "NOT_FOUND",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("answers a row with no conversation as not found", async () => {
    const { prisma, jobs } = fakePrisma({ rows: [row({ id: "a" })] });
    const deliveries = createFailedDeliveries({ prisma, jobs, send: vi.fn() });

    await expect(deliveries.resend({ spaceId: "space-1", id: "a" })).rejects.toMatchObject({
      kind: "NOT_FOUND",
    });
  });

  it("returns at most one page of failures", async () => {
    const rows = Array.from({ length: FAILED_DELIVERY_LIMIT + 5 }, (_, index) =>
      row({ id: `row-${index}`, identityId: "id-1" }),
    );
    const { prisma, jobs } = fakePrisma({ rows, identities: [{ id: "id-1", spaceId: "space-1" }] });
    const deliveries = createFailedDeliveries({ prisma, jobs, send: vi.fn() });

    expect(await deliveries.list({ spaceId: "space-1" })).toHaveLength(FAILED_DELIVERY_LIMIT);
  });
});

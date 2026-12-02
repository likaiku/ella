import type { JobPublisher, SandboxProvider } from "@ella/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import { expireRunDeadline, withTransactionRetry } from "@ella/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { finishRunCancellation } from "./run-cancellation-cleanup.js";
import { reconcileRunDeadlines } from "./run-deadlines.js";

vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ella/db")>()),
  expireRunDeadline: vi.fn(),
  withTransactionRetry: vi.fn(async (work: () => Promise<unknown>) => work()),
}));
vi.mock("./run-cancellation-cleanup.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-cancellation-cleanup.js")>()),
  finishRunCancellation: vi.fn(async () => null as string | null),
}));

const cleanup = {
  spaceId: "space-1",
  userId: "user-1",
  runIds: ["run-1"],
  computers: [
    { id: "computer-1", homeKey: "home-1", kind: "fixture", providerRef: "provider-ref" },
  ],
  leases: [{ computerId: "computer-1", botId: "bot-1", runId: "run-1", fence: 2 }],
  eventSeqByThread: [{ threadId: "thread-1", eventSeq: 7 }],
  stoppedHelpers: [],
};

function fixture() {
  const enqueue = vi.fn(async () => undefined);
  const jobs = { enqueue } as unknown as JobPublisher;
  const sandbox = {} as SandboxProvider;
  const events = {
    notify: vi.fn(async () => undefined),
    publishSpaceChange: vi.fn(async () => undefined),
  } as unknown as ThreadEvents;
  const tx = {};
  const prisma = {
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    run: {
      findMany: vi.fn(async () => [
        {
          id: "run-1",
          status: "running",
          createdAt: new Date("2026-11-01T00:00:00.000Z"),
          leaseExpiresAt: new Date("2026-11-01T00:00:01.000Z"),
          spaceId: "space-1",
          threadId: "thread-1",
        },
      ]),
    },
  } as unknown as PrismaClient;
  return {
    enqueue,
    deps: {
      prisma,
      jobs,
      sandbox,
      events,
      now: new Date("2026-11-01T00:01:00.000Z"),
      lifetimeMs: 60_000,
      batchSize: 100,
      maxPagesPerPass: 1,
    },
  };
}

describe("run deadline cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(withTransactionRetry).mockImplementation(async (work) => work());
  });

  it("tears down provider work before waking a steering continuation", async () => {
    const f = fixture();
    vi.mocked(expireRunDeadline).mockResolvedValue({
      seq: 7,
      cleanup,
      controlRequestId: "request-1",
    });
    vi.mocked(finishRunCancellation).mockResolvedValueOnce("continuation-1");

    await reconcileRunDeadlines(f.deps);

    expect(finishRunCancellation).toHaveBeenCalledWith(
      { prisma: f.deps.prisma, jobs: f.deps.jobs, sandbox: f.deps.sandbox, events: f.deps.events },
      { spaceId: "space-1", userId: "user-1" },
      { ...cleanup, eventSeqByThread: new Map([["thread-1", 7]]) },
      "request-1",
    );
    expect(vi.mocked(finishRunCancellation).mock.invocationCallOrder[0]).toBeLessThan(
      f.enqueue.mock.invocationCallOrder[0]!,
    );
    expect(f.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { runId: "continuation-1" } }),
    );
  });

  it("selects an explicit deadline without dropping the product lifetime or a live lease", async () => {
    const f = fixture();
    vi.mocked(expireRunDeadline).mockResolvedValue(null);

    await reconcileRunDeadlines(f.deps);

    expect(f.deps.prisma.run.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              OR: [
                {
                  status: { in: ["queued", "waiting_input", "waiting_takeover"] },
                  leaseOwner: null,
                },
                {
                  status: { in: ["leased", "running"] },
                  leaseExpiresAt: { lte: f.deps.now },
                },
              ],
            },
            {
              OR: [
                { createdAt: { lte: new Date(f.deps.now.getTime() - f.deps.lifetimeMs) } },
                { deadlineAt: { lte: f.deps.now } },
              ],
            },
          ],
        },
      }),
    );
  });

  it("leaves durable cleanup pending and does not wake a continuation after teardown failure", async () => {
    const f = fixture();
    vi.mocked(expireRunDeadline).mockResolvedValue({
      seq: 7,
      cleanup,
      controlRequestId: "request-1",
    });
    vi.mocked(finishRunCancellation).mockRejectedValueOnce(new Error("provider unavailable"));

    await expect(reconcileRunDeadlines(f.deps)).resolves.toBeUndefined();

    expect(finishRunCancellation).toHaveBeenCalledOnce();
    expect(f.enqueue).not.toHaveBeenCalled();
  });
});

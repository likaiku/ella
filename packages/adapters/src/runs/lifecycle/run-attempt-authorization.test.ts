import type * as Db from "@ella/db";
import { readRunToolPolicy, resolveRunAuthorizationForAttempt } from "@ella/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { claimRunAttempt } from "./run-attempt.js";
import { claimRun } from "./run-lifecycle.js";

vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  readRunToolPolicy: vi.fn(),
  resolveRunAuthorizationForAttempt: vi.fn(),
}));
vi.mock("./run-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claimRun: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(claimRun)
    .mockReset()
    .mockResolvedValue({
      current: { startedAt: new Date("2026-01-01T00:00:00.000Z") },
      fence: 1,
    } as never);
  vi.mocked(readRunToolPolicy)
    .mockReset()
    .mockReturnValue({ policyVersion: 1 } as never);
  vi.mocked(resolveRunAuthorizationForAttempt)
    .mockReset()
    .mockResolvedValue({ version: 2 } as never);
});

describe("run attempt authorization", () => {
  it("freezes authorization before attempt setup can touch the computer", async () => {
    const order: string[] = [];
    vi.mocked(resolveRunAuthorizationForAttempt).mockImplementationOnce(async () => {
      order.push("authorization");
      return { version: 2 } as never;
    });
    const deps = {
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      events: {
        publishSpaceChange: vi.fn(async () => {
          order.push("setup");
        }),
      },
      prisma: {
        bot: { findUniqueOrThrow: vi.fn(async () => ({ computerId: null })) },
        attempt: { findFirst: vi.fn(async () => ({ id: "attempt-1" })) },
      },
    } as unknown as ExecutorDeps;
    const run = {
      id: "run-1",
      userId: "user-1",
      spaceId: "space-1",
      botId: "bot-1",
      threadId: "thread-1",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      trigger: "user",
      policySnapshot: {},
      authorizationSnapshot: null,
    };

    await claimRunAttempt(deps, run as never, "worker-1");

    expect(order).toEqual(["authorization", "setup"]);
  });
});

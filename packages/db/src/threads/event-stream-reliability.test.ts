import type { RealtimeFanout } from "@ella/adapter-kit";
import { getLogger } from "@ella/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { followThreadEvents, notifyRealtime } from "./event-stream.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("thread event realtime reliability", () => {
  it("retries a transient publish failure before giving up", async () => {
    const publish = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporarily unavailable"))
      .mockResolvedValue(undefined);
    const realtime = { publish } as unknown as RealtimeFanout;

    await notifyRealtime(realtime, "thread-1", 4);

    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith("thread:thread-1", JSON.stringify({ cursor: 4 }));
  });

  it("logs a final publish failure once without rejecting committed work", async () => {
    const error = new Error("fanout unavailable");
    const publish = vi.fn().mockRejectedValue(error);
    const logged = vi.spyOn(getLogger(), "warn").mockImplementation(() => undefined);

    await expect(
      notifyRealtime({ publish } as unknown as RealtimeFanout, "thread-1", 5),
    ).resolves.toBeUndefined();

    expect(publish.mock.calls.length).toBeGreaterThan(1);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]?.[1]).toEqual({ error });
  });

  it("ends the stream when subscribing fails so the client reconnects", async () => {
    const error = new Error("subscription unavailable");
    const findMany = vi.fn();
    const prisma = { event: { findMany } } as unknown as PrismaClient;
    const realtime = {
      subscribe: vi.fn().mockRejectedValue(error),
    } as unknown as RealtimeFanout;
    const stream = followThreadEvents(prisma, "thread-1", -1, realtime);

    await expect(stream.next()).rejects.toBe(error);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("does not schedule timed data rereads while waiting for a realtime signal", async () => {
    vi.useFakeTimers();
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = { event: { findMany } } as unknown as PrismaClient;
    const unsubscribe = vi.fn(async () => undefined);
    const realtime = {
      subscribe: vi.fn(async () => unsubscribe),
    } as unknown as RealtimeFanout;
    const abort = new AbortController();
    const stream = followThreadEvents(prisma, "thread-1", -1, realtime, abort.signal);
    const next = stream.next();

    await vi.advanceTimersByTimeAsync(0);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    abort.abort();
    await expect(next).resolves.toEqual({ value: undefined, done: true });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

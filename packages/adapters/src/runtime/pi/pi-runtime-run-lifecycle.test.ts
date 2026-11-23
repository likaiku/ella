import type { AgentRuntimeEvent } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import {
  abortableRunEvents,
  activeRun,
  registerActiveRun,
  unregisterActiveRun,
} from "./pi-runtime-run-lifecycle.js";

async function* events(...values: AgentRuntimeEvent[]): AsyncGenerator<AgentRuntimeEvent, void> {
  for (const value of values) yield value;
}

describe("abortableRunEvents", () => {
  it("aborts the run when the consumer stops reading", async () => {
    const controller = new AbortController();
    const iterator = abortableRunEvents(controller, events({ type: "done" }));
    expect(controller.signal.aborted).toBe(false);
    await iterator.return?.();
    expect(controller.signal.aborted).toBe(true);
  });

  it("aborts the run when the consumer throws into it", async () => {
    const controller = new AbortController();
    const iterator = abortableRunEvents(controller, events({ type: "done" }));
    await expect(iterator.throw?.(new Error("stop"))).rejects.toThrow("stop");
    expect(controller.signal.aborted).toBe(true);
  });

  it("passes events through", async () => {
    const iterator = abortableRunEvents(new AbortController(), events({ type: "done" }));
    expect(await iterator.next()).toEqual({ value: { type: "done" }, done: false });
    expect((await iterator.next()).done).toBe(true);
  });
});

describe("run registry", () => {
  it("finds the run by id until it is unregistered", () => {
    const active = { controller: new AbortController(), work: Promise.resolve() };
    registerActiveRun("run-1", active);
    expect(activeRun("run-1")).toBe(active);
    unregisterActiveRun("run-1", active);
    expect(activeRun("run-1")).toBeUndefined();
  });

  it("keeps a newer run that reuses the id", () => {
    const first = { controller: new AbortController(), work: Promise.resolve() };
    const second = { controller: new AbortController(), work: Promise.resolve() };
    registerActiveRun("run-2", first);
    registerActiveRun("run-2", second);
    unregisterActiveRun("run-2", first);
    expect(activeRun("run-2")).toBe(second);
  });
});

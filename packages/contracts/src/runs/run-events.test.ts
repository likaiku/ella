import { describe, expect, it } from "vitest";
import { appContract } from "../rpc/app-contract.js";
import { ProductEventSchema, ProductEventType } from "../threads/events.js";
import {
  mapRunEvent,
  RunChildrenPageSchema,
  RunEventsPageSchema,
  RunEventV1Schema,
  RunFailurePayloadSchema,
  RunViewSchema,
} from "./run-events.js";

const timestamp = "2026-11-01T10:00:00.000Z";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "event-1",
    runId: "run-1",
    seq: 7,
    type: "run.phase.changed",
    payload: { phase: "planning" },
    createdAt: new Date(timestamp),
    payloadVersion: 1,
    actorType: null,
    actorId: null,
    traceId: null,
    ...overrides,
  };
}

describe("RunEvent v1", () => {
  it("projects metadata and a parent supplied by the persisted run", () => {
    expect(
      mapRunEvent(
        row({
          actorType: "system",
          actorId: "scheduler-1",
          traceId: "trace-1",
          payload: { phase: "model", previousPhase: "planning" },
        }),
        "run-parent",
      ),
    ).toEqual({
      id: "event-1",
      runId: "run-1",
      parentRunId: "run-parent",
      sequence: 7,
      type: "run.phase.changed",
      version: 1,
      timestamp,
      actor: { type: "system", id: "scheduler-1" },
      payload: { phase: "model", previousPhase: "planning" },
      traceId: "trace-1",
    });
  });

  it.each([
    ["run.phase.changed", { phase: "waiting_children" }],
    [
      "run.retry.scheduled",
      { attempt: 2, retryAt: timestamp, reasonCode: "provider_busy", retryOfRunId: "run-0" },
    ],
    [
      "run.failed",
      { code: "deadline_exceeded", kind: "timeout", retryable: true, userSummary: "Timed out." },
    ],
    ["run.cancelled", { reasonCode: "user_cancelled", requestedBy: "user" }],
    ["run.paused", { generation: 3, reasonCode: "user_paused" }],
    ["run.resumed", { generation: 4, reasonCode: "user_resumed" }],
  ])("accepts the strict v1 allowlist for %s", (type, payload) => {
    expect(
      RunEventV1Schema.safeParse({
        id: "event-1",
        runId: "run-1",
        sequence: 7,
        type,
        version: 1,
        timestamp,
        payload,
      }).success,
    ).toBe(true);
    expect(mapRunEvent(row({ type, payload }))?.payload).toEqual(payload);
  });

  it.each([
    ["run.phase.changed", { phase: "planning", secret: "do not return" }],
    ["run.phase.changed", { phase: "invented" }],
    [
      "run.retry.scheduled",
      { attempt: 2, retryAt: timestamp, reasonCode: "provider_busy", debug: { message: "raw" } },
    ],
    [
      "run.failed",
      {
        code: "deadline_exceeded",
        kind: "timeout",
        retryable: true,
        userSummary: "Timed out.",
        error: "raw",
      },
    ],
    ["run.cancelled", { reasonCode: "user_cancelled", requestedBy: "user", parentRunId: "forged" }],
    ["run.paused", { generation: -1, reasonCode: "user_paused" }],
    ["run.resumed", { generation: 1 }],
  ])("rejects corrupt or unknown v1 fields for %s", (type, payload) => {
    expect(mapRunEvent(row({ type, payload }))).toBeNull();
  });

  it("rejects unknown event types and unsupported versions", () => {
    expect(mapRunEvent(row({ type: "run.invented", payload: {} }))).toBeNull();
    for (const type of ["toString", "constructor", "__proto__"]) {
      expect(mapRunEvent(row({ type, payload: {} }))).toBeNull();
      expect(
        RunEventV1Schema.safeParse({
          id: "event-1",
          runId: "run-1",
          sequence: 7,
          type,
          version: 1,
          timestamp,
          payload: {},
        }).success,
      ).toBe(false);
    }
    expect(mapRunEvent(row({ payloadVersion: 2 }))).toBeNull();
  });

  it("requires a complete safe actor when actor metadata is present", () => {
    expect(mapRunEvent(row({ actorType: "user" }))).toBeNull();
    expect(mapRunEvent(row({ actorType: "admin", actorId: "person-1" }))).toBeNull();
  });
});

describe("RunEvent v0 compatibility", () => {
  it("maps only known phase and retry fields and labels the event as legacy", () => {
    expect(
      mapRunEvent(
        row({
          payloadVersion: null,
          payload: { phase: "tool", previousPhase: "model", text: "private tool input" },
        }),
      ),
    ).toMatchObject({ version: 0, payload: { phase: "tool", previousPhase: "model" } });
    expect(
      mapRunEvent(
        row({
          payloadVersion: 0,
          type: "run.retry.scheduled",
          payload: { attempt: 2, retryAt: timestamp, reasonCode: "provider_busy", raw: "private" },
        }),
      ),
    ).toMatchObject({
      version: 0,
      payload: { attempt: 2, retryAt: timestamp, reasonCode: "provider_busy" },
    });
  });

  it("maps legacy error text to userSummary and retains only safe failure metadata", () => {
    expect(
      mapRunEvent(
        row({
          payloadVersion: null,
          type: "run.failed",
          payload: {
            error: "The run timed out.",
            code: "deadline_exceeded",
            kind: "timeout",
            retryable: true,
            providerMessage: "private diagnostic",
          },
        }),
      )?.payload,
    ).toEqual({
      userSummary: "The run timed out.",
      code: "deadline_exceeded",
      kind: "timeout",
      retryable: true,
    });
  });

  it("maps legacy cancellation and pause/resume fields without reviving prose", () => {
    expect(
      mapRunEvent(
        row({
          payloadVersion: null,
          type: "run.cancelled",
          payload: { reason: "user_stopped", raw: 1 },
        }),
      ),
    ).toMatchObject({ version: 0, payload: { reasonCode: "user_stopped" } });
    expect(
      mapRunEvent(row({ payloadVersion: null, type: "run.cancelled", payload: {} })),
    ).toMatchObject({ version: 0, payload: {} });
    expect(
      mapRunEvent(
        row({
          payloadVersion: null,
          type: "run.paused",
          payload: { generation: 2, reasonCode: "user_paused", extra: true },
        }),
      ),
    ).toMatchObject({ payload: { generation: 2, reasonCode: "user_paused" } });
    expect(
      mapRunEvent(
        row({
          payloadVersion: null,
          type: "run.resumed",
          payload: { generation: 3, reasonCode: "user_resumed" },
        }),
      ),
    ).toMatchObject({ payload: { generation: 3, reasonCode: "user_resumed" } });
  });

  it("drops corrupt legacy payloads instead of passing stored values through", () => {
    expect(
      mapRunEvent(row({ payloadVersion: null, payload: { phase: "planning", secret: "x" } })),
    ).not.toBeNull();
    expect(mapRunEvent(row({ payloadVersion: null, payload: null }))).toBeNull();
    expect(mapRunEvent(row({ payloadVersion: null, payload: { phase: "unknown" } }))).toBeNull();
    expect(
      mapRunEvent(row({ payloadVersion: null, type: "run.failed", payload: { error: 42 } })),
    ).toBeNull();
    expect(
      mapRunEvent(
        row({ payloadVersion: null, type: "run.cancelled", payload: { reasonCode: 42 } }),
      ),
    ).toBeNull();
    expect(
      mapRunEvent(row({ payloadVersion: null, type: "run.paused", payload: { generation: -1 } })),
    ).toBeNull();
    expect(mapRunEvent(row({ payloadVersion: null, type: "run.paused", payload: {} }))).toBeNull();
    expect(mapRunEvent(row({ payloadVersion: null, type: "run.resumed", payload: {} }))).toBeNull();
    expect(
      mapRunEvent(
        row({ payloadVersion: null, type: "run.resumed", payload: { reasonCode: "INVALID" } }),
      ),
    ).toBeNull();
  });
});

describe("Run detail RPC", () => {
  it("exposes a validated view and bounded event and child pages", () => {
    const get = appContract.runs.get;
    const events = appContract.runs.events;
    const children = appContract.runs.children;
    expect(get["~orpc"].outputSchema).toBe(RunViewSchema);
    expect(events["~orpc"].outputSchema).toBe(RunEventsPageSchema);
    expect(children["~orpc"].outputSchema).toBe(RunChildrenPageSchema);
    expect(get["~orpc"].inputSchema!.safeParse({ runId: "run-1" }).success).toBe(true);
    expect(
      events["~orpc"].inputSchema!.safeParse({ runId: "run-1", cursor: 0, limit: 100 }).success,
    ).toBe(true);
    expect(events["~orpc"].inputSchema!.safeParse({ runId: "run-1", cursor: -1 }).success).toBe(
      false,
    );
    expect(events["~orpc"].inputSchema!.safeParse({ runId: "run-1", limit: 101 }).success).toBe(
      false,
    );
    expect(
      children["~orpc"].inputSchema!.safeParse({
        runId: "run-1",
        cursor: { id: "child-1", createdAt: timestamp },
        limit: 50,
      }).success,
    ).toBe(true);
    expect(
      children["~orpc"].inputSchema!.safeParse({
        runId: "run-1",
        cursor: { id: "child-1", createdAt: "not-a-date" },
      }).success,
    ).toBe(false);
  });
});

describe("Run detail schemas", () => {
  it("keeps versioned lifecycle types and metadata on the shared thread event contract", () => {
    for (const type of [
      "run.phase.changed",
      "run.retry.scheduled",
      "run.paused",
      "run.resumed",
    ] as const) {
      expect(ProductEventType.safeParse(type).success).toBe(true);
    }
    expect(
      ProductEventSchema.parse({
        id: "event-1",
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        seq: 1,
        type: "run.phase.changed",
        runId: "run-1",
        createdAt: timestamp,
        payload: { phase: "planning" },
        payloadVersion: 1,
        actorType: "system",
        actorId: "run-1",
        traceId: "trace-1",
      }),
    ).toMatchObject({ payloadVersion: 1, actorType: "system", traceId: "trace-1" });
  });

  it("accepts all projected states, including takeover and structured timeout failure", () => {
    const view = {
      runId: "run-1",
      persistedStatus: "failed",
      state: "timed_out",
      phase: null,
      retryAt: null,
      failure: {
        code: "deadline_exceeded",
        kind: "timeout",
        retryable: true,
        userSummary: "Timed out.",
      },
      children: [],
    };
    expect(RunViewSchema.parse(view)).toEqual(view);
    expect(RunFailurePayloadSchema.safeParse(view.failure).success).toBe(true);
    expect(RunViewSchema.safeParse({ ...view, state: "invented" }).success).toBe(false);
  });

  it("uses the stored thread sequence as the event cursor", () => {
    const page = { events: [], nextCursor: 19, hasMore: true };
    expect(RunEventsPageSchema.parse(page)).toEqual(page);
    expect(RunEventsPageSchema.safeParse({ ...page, nextCursor: -1 }).success).toBe(false);
  });

  it("validates child summaries and their stable pagination cursor", () => {
    const child = {
      id: "child-1",
      threadId: "thread-child",
      status: "running",
      createdAt: timestamp,
      completedAt: null,
    };
    const page = {
      children: [child],
      nextCursor: { id: child.id, createdAt: child.createdAt },
      hasMore: true,
    };
    expect(RunChildrenPageSchema.parse(page)).toEqual(page);
    expect(
      RunChildrenPageSchema.safeParse({ ...page, children: [{ ...child, status: "invented" }] })
        .success,
    ).toBe(false);
    expect(RunChildrenPageSchema.safeParse({ ...page, nextCursor: { id: child.id } }).success).toBe(
      false,
    );
  });
});

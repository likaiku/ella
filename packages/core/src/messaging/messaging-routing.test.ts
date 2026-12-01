import type { ChannelRoutingRule } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import type { ChannelRoutingPolicyRecord } from "./messaging-routing.js";
import { matchChannelRoutingPolicy } from "./messaging-routing.js";

type Input = {
  id: string;
  priority: number;
  rules: ChannelRoutingRule[];
  enabled?: boolean;
  connectionId?: string | null;
  version?: number;
};

function policy(input: Input): ChannelRoutingPolicyRecord {
  return {
    id: input.id,
    priority: input.priority,
    rules: input.rules,
    enabled: input.enabled ?? true,
    connectionId: input.connectionId ?? null,
    version: input.version ?? 1,
  };
}

const at = new Date("2026-12-02T10:00:00.000Z"); // Wednesday
const context = { connectionId: "conn-1", text: "Hello there", at, takeoverStatus: "bot_active" };

describe("matchChannelRoutingPolicy", () => {
  it("consults policies in priority then id order, independent of array order", () => {
    const verified = [
      policy({
        id: "policy-b",
        priority: 5,
        rules: [{ kind: "fixed_agent", botId: "bot-b", enabled: true }],
      }),
      policy({
        id: "policy-a",
        priority: 5,
        rules: [{ kind: "fixed_agent", botId: "bot-a", enabled: true }],
      }),
      policy({
        id: "policy-first",
        priority: 1,
        rules: [{ kind: "fixed_agent", botId: "bot-first", enabled: true }],
      }),
    ].reverse();

    expect(matchChannelRoutingPolicy(verified, context)).toEqual({
      kind: "agent",
      policyId: "policy-first",
      version: 1,
      ruleIndex: 0,
      botId: "bot-first",
    });
    // The same input in any order yields the same decision.
    expect(matchChannelRoutingPolicy([...verified].reverse(), context)).toEqual(
      matchChannelRoutingPolicy(verified, context),
    );
    // Equal priorities break the tie by id, not by input order.
    expect(
      matchChannelRoutingPolicy(
        [
          policy({
            id: "policy-b",
            priority: 5,
            rules: [{ kind: "fixed_agent", botId: "bot-b", enabled: true }],
          }),
          policy({
            id: "policy-a",
            priority: 5,
            rules: [{ kind: "fixed_agent", botId: "bot-a", enabled: true }],
          }),
        ],
        context,
      ),
    ).toMatchObject({ policyId: "policy-a", botId: "bot-a" });
  });

  it("takes the first enabled matching rule inside a policy", () => {
    const decision = matchChannelRoutingPolicy(
      [
        policy({
          id: "p",
          priority: 1,
          rules: [
            { kind: "keyword", keywords: ["billing"], botId: "bot-billing", enabled: true },
            { kind: "keyword", keywords: ["hello"], botId: "bot-hello", enabled: true },
            { kind: "default_agent", botId: "bot-default", enabled: true },
          ],
        }),
      ],
      context,
    );
    expect(decision).toMatchObject({ kind: "agent", botId: "bot-hello", ruleIndex: 1 });
  });

  it("skips disabled policies and disabled rules", () => {
    const decision = matchChannelRoutingPolicy(
      [
        policy({
          id: "off",
          priority: 1,
          enabled: false,
          rules: [{ kind: "fixed_agent", botId: "bot-off", enabled: true }],
        }),
        policy({
          id: "p",
          priority: 2,
          rules: [
            { kind: "fixed_agent", botId: "bot-disabled", enabled: false },
            { kind: "keyword", keywords: ["hello"], botId: "bot-on", enabled: true },
          ],
        }),
      ],
      context,
    );
    expect(decision).toMatchObject({ policyId: "p", botId: "bot-on", ruleIndex: 1 });
  });

  it("returns null when nothing matches, leaving the default to the caller", () => {
    const decision = matchChannelRoutingPolicy(
      [
        policy({
          id: "p",
          priority: 1,
          rules: [
            { kind: "keyword", keywords: ["refund"], botId: "bot-refund", enabled: true },
            { kind: "connection", connectionId: "conn-2", botId: "bot-other", enabled: true },
          ],
        }),
      ],
      context,
    );
    expect(decision).toBeNull();
  });

  it("reports a fallback rule as a handoff or a fixed message", () => {
    const handoff = matchChannelRoutingPolicy(
      [
        policy({
          id: "p",
          priority: 1,
          rules: [{ kind: "fallback", action: "handoff", enabled: true }],
        }),
      ],
      context,
    );
    expect(handoff).toEqual({ kind: "handoff", policyId: "p", version: 1, ruleIndex: 0 });

    const message = matchChannelRoutingPolicy(
      [
        policy({
          id: "p",
          priority: 1,
          rules: [
            { kind: "fallback", action: "message", message: "We are closed.", enabled: true },
          ],
        }),
      ],
      context,
    );
    expect(message).toEqual({
      kind: "message",
      policyId: "p",
      version: 1,
      ruleIndex: 0,
      message: "We are closed.",
    });
  });

  it("matches a connection rule only on that connection", () => {
    const rules: ChannelRoutingRule[] = [
      { kind: "connection", connectionId: "conn-1", botId: "bot-conn", enabled: true },
    ];
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules })], context),
    ).toMatchObject({
      botId: "bot-conn",
    });
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules })], {
        ...context,
        connectionId: "conn-2",
      }),
    ).toBeNull();
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules })], {
        ...context,
        connectionId: null,
      }),
    ).toBeNull();
  });

  it("matches keywords case-insensitively and trims the configured words", () => {
    const rules: ChannelRoutingRule[] = [
      { kind: "keyword", keywords: ["REFUND"], botId: "bot-refund", enabled: true },
    ];
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules })], {
        ...context,
        text: "I need a refund please",
      }),
    ).toMatchObject({ botId: "bot-refund" });
  });

  it("matches business hours in the configured time zone, including windows past midnight", () => {
    const weekday: ChannelRoutingRule[] = [
      {
        kind: "business_hours",
        timezone: "UTC",
        days: [3],
        start: "09:00",
        end: "17:00",
        botId: "bot-hours",
        enabled: true,
      },
    ];
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules: weekday })], context),
    ).toMatchObject({ botId: "bot-hours" });
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules: weekday })], {
        ...context,
        at: new Date("2026-12-02T03:30:00.000Z"),
      }),
    ).toBeNull();
    // Wednesday 10:00 in Shanghai is Tuesday 02:00 UTC.
    const shanghai: ChannelRoutingRule[] = [
      {
        kind: "business_hours",
        timezone: "Asia/Shanghai",
        days: [3],
        start: "09:00",
        end: "17:00",
        botId: "bot-shanghai",
        enabled: true,
      },
    ];
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules: shanghai })], {
        ...context,
        at: new Date("2026-12-02T02:00:00.000Z"),
      }),
    ).toMatchObject({ botId: "bot-shanghai" });

    const overnight: ChannelRoutingRule[] = [
      {
        kind: "business_hours",
        timezone: "UTC",
        days: [3],
        start: "22:00",
        end: "06:00",
        botId: "bot-night",
        enabled: true,
      },
    ];
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules: overnight })], {
        ...context,
        at: new Date("2026-12-02T23:00:00.000Z"),
      }),
    ).toMatchObject({ botId: "bot-night" });
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules: overnight })], {
        ...context,
        at: new Date("2026-12-02T12:00:00.000Z"),
      }),
    ).toBeNull();
    // The after-midnight part of a wrapping window belongs to the named day's night.
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules: overnight })], {
        ...context,
        at: new Date("2026-12-03T02:00:00.000Z"),
      }),
    ).toMatchObject({ botId: "bot-night" });
    // Wednesday 02:00 would belong to Tuesday night, which the rule does not name.
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules: overnight })], {
        ...context,
        at: new Date("2026-12-02T02:00:00.000Z"),
      }),
    ).toBeNull();
  });

  it("matches a takeover state rule against the conversation state", () => {
    const rules: ChannelRoutingRule[] = [
      { kind: "takeover_state", statuses: ["human_active"], botId: "bot-human", enabled: true },
    ];
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules })], {
        ...context,
        takeoverStatus: "human_active",
      }),
    ).toMatchObject({ botId: "bot-human" });
    expect(
      matchChannelRoutingPolicy([policy({ id: "p", priority: 1, rules })], {
        ...context,
        takeoverStatus: "waiting_human",
      }),
    ).toBeNull();
  });

  it("ignores a policy whose stored rules no longer parse", () => {
    const broken = {
      id: "broken",
      priority: 0,
      enabled: true,
      connectionId: null,
      version: 1,
      rules: [{ kind: "keyword" }],
    } satisfies ChannelRoutingPolicyRecord;
    const valid = policy({
      id: "valid",
      priority: 1,
      rules: [{ kind: "default_agent", botId: "bot-valid", enabled: true }],
    });
    expect(matchChannelRoutingPolicy([broken, valid], context)).toMatchObject({
      policyId: "valid",
      botId: "bot-valid",
    });
  });
});

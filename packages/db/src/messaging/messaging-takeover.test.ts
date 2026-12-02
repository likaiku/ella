import type { Actor } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import type {
  ConversationPermission,
  ConversationTakeoverError,
  TakeoverConversation,
} from "./messaging-takeover.js";
import {
  CONVERSATION_TAKEOVER_TTL_MS,
  createConversationTakeover,
  expireConversationTakeover,
} from "./messaging-takeover.js";

const NOW = new Date("2026-12-02T10:00:00.000Z");
const later = new Date(NOW.getTime() + 60_000);
const earlier = new Date(NOW.getTime() - 60_000);

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "user@ella.test",
  isDeploymentOwner: false,
};

function conversation(overrides: Partial<TakeoverConversation> = {}): TakeoverConversation {
  return {
    id: "conversation-1",
    spaceId: "space-1",
    botId: "bot-1",
    userId: "user-1",
    provider: "team_chat",
    workspaceId: "site-1",
    externalKey: "widget-visitor:handle",
    directIdentityId: null,
    groupMembershipId: null,
    conversationId: "channel-conversation-1",
    takeoverStatus: "bot_active",
    takeoverUserId: null,
    takeoverStartedAt: null,
    takeoverExpiresAt: null,
    ...overrides,
  };
}

function matches(row: TakeoverConversation, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    const value = row[key as keyof TakeoverConversation];
    if (condition === null || typeof condition !== "object" || condition instanceof Date) {
      return value === condition;
    }
    const operator = condition as {
      in?: unknown[];
      lte?: Date;
      not?: unknown;
    };
    if (operator.in) return operator.in.includes(value);
    if (operator.lte instanceof Date) {
      return value instanceof Date && value.getTime() <= operator.lte.getTime();
    }
    return false;
  });
}

function fakeDb(initial: TakeoverConversation) {
  const state = { row: { ...initial } };
  const audit = vi.fn(async () => undefined);
  const updateMany = async ({
    where,
    data,
  }: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }) => {
    if (!matches(state.row, where)) return { count: 0 };
    Object.assign(state.row, data);
    return { count: 1 };
  };
  const tx = {
    $queryRawUnsafe: async (_sql: string, id: string, spaceId: string) =>
      state.row.id === id && state.row.spaceId === spaceId ? [{ ...state.row }] : [],
    externalConversation: { updateMany },
  };
  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
  } as unknown as PrismaClient;
  return { prisma, state, audit };
}

function service(
  db: ReturnType<typeof fakeDb>,
  allowed: ConversationPermission[] = [
    "conversation:read",
    "conversation:takeover",
    "conversation:release",
  ],
) {
  return createConversationTakeover(db.prisma, {
    permits: async (_actor, _conversation, permission) => allowed.includes(permission),
    audit: db.audit,
    now: () => NOW,
  });
}

describe("createConversationTakeover", () => {
  it("takes a bot-active conversation, sets the deadline and audits the move", async () => {
    const db = fakeDb(conversation());
    const result = await service(db).takeover(actor, "conversation-1");

    expect(result).toMatchObject({
      conversationId: "conversation-1",
      status: "human_active",
      takeoverUserId: "user-1",
      takeoverStartedAt: NOW.toISOString(),
      takeoverExpiresAt: new Date(NOW.getTime() + CONVERSATION_TAKEOVER_TTL_MS).toISOString(),
    });
    expect(db.state.row).toMatchObject({
      takeoverStatus: "human_active",
      takeoverUserId: "user-1",
    });
    expect(db.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "messaging.conversation.takeover",
        target: { type: "external_conversation", id: "conversation-1" },
        metadata: {
          fromStatus: "bot_active",
          toStatus: "human_active",
          toUserId: "user-1",
          takeoverReason: "operator_decision",
        },
      }),
    );
  });

  it("refuses a closed conversation and refuses a conversation someone else holds", async () => {
    const closed = fakeDb(conversation({ takeoverStatus: "closed" }));
    await expect(service(closed).takeover(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_CLOSED",
    } satisfies Partial<ConversationTakeoverError>);

    const held = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-2",
        takeoverExpiresAt: later,
      }),
    );
    await expect(service(held).takeover(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_TAKEN",
    });
    expect(held.state.row.takeoverUserId).toBe("user-2");
  });

  it("refreshes the deadline when the holder takes the conversation again", async () => {
    const db = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-1",
        takeoverStartedAt: earlier,
        takeoverExpiresAt: later,
      }),
    );
    const result = await service(db).takeover(actor, "conversation-1");
    expect(result.takeoverExpiresAt).toBe(
      new Date(NOW.getTime() + CONVERSATION_TAKEOVER_TTL_MS).toISOString(),
    );
    expect(db.audit).not.toHaveBeenCalled();
  });

  it("refuses a takeover without the conversation permission", async () => {
    const db = fakeDb(conversation());
    await expect(service(db, []).takeover(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_FORBIDDEN",
    });
    expect(db.state.row.takeoverStatus).toBe("bot_active");
  });

  it("moves a lapsed takeover to waiting for a person before taking it over", async () => {
    const db = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-2",
        takeoverStartedAt: earlier,
        takeoverExpiresAt: earlier,
      }),
    );
    const result = await service(db).takeover(actor, "conversation-1");
    expect(result.status).toBe("human_active");
    expect(db.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "messaging.conversation.expire",
        metadata: { fromStatus: "human_active", toStatus: "waiting_human" },
      }),
    );
    expect(db.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "messaging.conversation.takeover",
        metadata: {
          fromStatus: "waiting_human",
          toStatus: "human_active",
          toUserId: "user-1",
          takeoverReason: "operator_decision",
        },
      }),
    );
  });
});

describe("release", () => {
  it("hands the conversation back to the bot, with the summary only in the audit metadata", async () => {
    const db = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-1",
        takeoverStartedAt: earlier,
        takeoverExpiresAt: later,
      }),
    );
    const result = await service(db).release(actor, "conversation-1", "Refund issued.");
    expect(result).toMatchObject({
      status: "bot_active",
      takeoverUserId: null,
      takeoverStartedAt: null,
      takeoverExpiresAt: null,
    });
    expect(db.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "messaging.conversation.release",
        metadata: {
          fromStatus: "human_active",
          toStatus: "bot_active",
          summaryProvided: true,
        },
      }),
    );
    // The summary text never lands in the audit row.
    expect(JSON.stringify(db.audit.mock.calls)).not.toContain("Refund issued.");
  });

  it("refuses to release a conversation no person is answering", async () => {
    const db = fakeDb(conversation());
    await expect(service(db).release(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_NOT_TAKEN",
    });
    const closed = fakeDb(conversation({ takeoverStatus: "closed" }));
    await expect(service(closed).release(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_NOT_TAKEN",
    });
  });

  it("lets another person release only with conversation:manage", async () => {
    const db = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-2",
        takeoverStartedAt: earlier,
        takeoverExpiresAt: later,
      }),
    );
    await expect(
      service(db, ["conversation:release"]).release(actor, "conversation-1"),
    ).rejects.toMatchObject({ code: "CONVERSATION_FORBIDDEN" });

    const result = await service(db, ["conversation:release", "conversation:manage"]).release(
      actor,
      "conversation-1",
    );
    expect(result.status).toBe("bot_active");
  });
});

describe("permission revocation and Space isolation", () => {
  it("refuses both takeover and release once the actor loses permission", async () => {
    const db = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-1",
        takeoverStartedAt: earlier,
        takeoverExpiresAt: later,
      }),
    );
    let permitted = true;
    const takeover = createConversationTakeover(db.prisma, {
      permits: async () => permitted,
      audit: db.audit,
      now: () => NOW,
    });
    permitted = false;

    await expect(takeover.release(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_FORBIDDEN",
    });
    await expect(takeover.takeover(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_FORBIDDEN",
    });
    expect(db.state.row.takeoverStatus).toBe("human_active");
  });

  it("treats a conversation in another Space as absent", async () => {
    const db = fakeDb(conversation({ spaceId: "space-2" }));
    await expect(service(db).takeover(actor, "conversation-1")).rejects.toMatchObject({
      code: "CONVERSATION_NOT_FOUND",
    });
  });
});

describe("expireConversationTakeover", () => {
  it("moves a lapsed takeover to waiting_human so the bot can answer again", async () => {
    const db = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-1",
        takeoverStartedAt: earlier,
        takeoverExpiresAt: earlier,
      }),
    );
    const result = await expireConversationTakeover(db.prisma, db.state.row, {
      now: NOW,
      audit: db.audit,
    });
    expect(result.takeoverStatus).toBe("waiting_human");
    expect(db.state.row).toMatchObject({
      takeoverStatus: "waiting_human",
      takeoverUserId: null,
      takeoverExpiresAt: null,
    });
    expect(db.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "messaging.conversation.expire" }),
    );
  });

  it("leaves a live takeover and a bot-active conversation untouched", async () => {
    const live = fakeDb(
      conversation({
        takeoverStatus: "human_active",
        takeoverUserId: "user-1",
        takeoverExpiresAt: later,
      }),
    );
    await expireConversationTakeover(live.prisma, live.state.row, { now: NOW, audit: live.audit });
    expect(live.state.row.takeoverStatus).toBe("human_active");
    expect(live.audit).not.toHaveBeenCalled();

    const idle = fakeDb(conversation());
    await expireConversationTakeover(idle.prisma, idle.state.row, { now: NOW, audit: idle.audit });
    expect(idle.audit).not.toHaveBeenCalled();
  });
});

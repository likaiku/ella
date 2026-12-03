import type { RealtimeFanout } from "@ella/adapter-kit";
import type { Prisma, PrismaClient, SendUserMessageInput } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { hashVisitorSecret } from "./visitor-session.js";
import type { WidgetIntakeDeps } from "./widget-intake.js";
import {
  assertVisitorOwnership,
  createWidgetIntake,
  WIDGET_SESSION_TTL_MS,
  widgetVisitorKey,
} from "./widget-intake.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const ORIGIN = "https://example.test";
const TOKEN = "wv_live-token";

type Row = Record<string, unknown>;

const installation = {
  id: "connection-1",
  provider: "web_widget",
  workspaceId: "site-1",
  spaceId: "space-1",
  userId: "owner-1",
  botId: "bot-1",
  status: "active",
  widgetOrigins: [ORIGIN],
  bot: { name: "Support", archivedAt: null, userId: "owner-1" },
  space: { organizationId: "org-1" },
};

function sessionRow(overrides: Row = {}): Row {
  return {
    id: "session-1",
    spaceId: "space-1",
    connectionId: "connection-1",
    tokenHash: hashVisitorSecret(TOKEN),
    visitorHandleHash: hashVisitorSecret("handle"),
    externalConversationId: "conversation-1",
    origin: ORIGIN,
    expiresAt: new Date(NOW.getTime() + WIDGET_SESSION_TTL_MS),
    ...overrides,
  };
}

/** Only the calls the intake makes, so a test states exactly what the database answered. */
function fakePrisma(input: {
  installation?: Row | null;
  member?: boolean;
  sessions?: Row[];
  conversation?: Row | null;
  messages?: Row[];
}) {
  const state = {
    sessions: [...(input.sessions ?? [])],
    conversation: input.conversation ?? null,
    messages: input.messages ?? [],
    created: [] as Row[],
    external: [] as Row[],
  };
  const keyOf = (where: Row) =>
    (where as { provider_workspaceId_externalKey: { externalKey: string } })
      .provider_workspaceId_externalKey.externalKey;
  const currentInstallation = () =>
    input.installation === undefined ? installation : input.installation;
  const prisma = {
    $queryRawUnsafe: async (_query: string, id: string, spaceId: string) =>
      state.conversation?.id === id && state.conversation.spaceId === spaceId
        ? [state.conversation]
        : [],
    messagingInstallation: {
      findUnique: async () => currentInstallation(),
      findFirst: async () => currentInstallation(),
    },
    spaceMember: {
      findFirst: async () => (input.member === false ? null : { id: "member" }),
      findUnique: async () => ({ id: "space-member", organizationId: "org-1", role: "owner" }),
    },
    member: { findUnique: async () => ({ id: "member", role: "owner" }) },
    authorizationRole: { findUnique: async () => null, findMany: async () => [] },
    authorizationMemberDepartment: { findMany: async () => [] },
    authorizationPolicyState: { findUnique: async () => null },
    channelVisitorSession: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        state.sessions.find((row) => row.tokenHash === where.tokenHash) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row: Row = { id: `session-${state.sessions.length + 1}`, ...data };
        state.sessions.push(row);
        state.created.push(row);
        return { expiresAt: row.expiresAt };
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = state.sessions.find((entry) => entry.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      },
    },
    externalConversation: {
      findUnique: async ({ where }: { where: Row }) =>
        state.conversation && state.conversation.externalKey === keyOf(where)
          ? state.conversation
          : null,
      upsert: async ({ where, create }: { where: Row; create: Row }) => {
        if (state.conversation && state.conversation.externalKey === keyOf(where))
          return state.conversation;
        state.conversation = { ...create, thread: null };
        return state.conversation;
      },
    },
    thread: {
      upsert: async () => {
        state.conversation = { ...state.conversation, thread: { id: "thread-1" } };
        return { id: "thread-1" };
      },
    },
    channelRoutingPolicy: { findMany: async () => [] },
    externalMessage: {
      upsert: async ({
        where,
        create,
      }: {
        where: { externalConversationId_providerEventId: { providerEventId: string } };
        create: Row;
      }) => {
        const eventId = where.externalConversationId_providerEventId.providerEventId;
        const existing = state.external.find((entry) => entry.providerEventId === eventId);
        if (existing) return existing;
        const row: Row = { id: `external-${state.external.length + 1}`, createdAt: NOW, ...create };
        state.external.push(row);
        return { id: row.id, status: row.status };
      },
      updateMany: async ({ where, data }: { where: { id: string; status: string }; data: Row }) => {
        const row = state.external.find(
          (entry) => entry.id === where.id && entry.status === where.status,
        );
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    message: {
      findMany: async ({ where, take }: { where: { seq: { gt: number } }; take: number }) =>
        state.messages.filter((row) => Number(row.seq) > where.seq.gt).slice(0, take),
    },
  };
  return { prisma: prisma as unknown as PrismaClient, state };
}

function intake(
  prisma: PrismaClient,
  options: { sendUserMessage?: ReturnType<typeof vi.fn>; realtime?: RealtimeFanout } = {},
) {
  const sendUserMessage =
    options.sendUserMessage ??
    vi.fn(async (input: SendUserMessageInput) => {
      const tx = prisma as unknown as Prisma.TransactionClient;
      const createRun =
        typeof input.createRun === "function"
          ? await input.createRun(tx)
          : input.createRun !== false;
      const result = {
        messageId: "message-1",
        seq: 1,
        taskId: createRun ? "task-1" : null,
        runId: createRun ? "run-1" : null,
      };
      await input.claim?.(tx, result);
      return result;
    });
  const enqueue = vi.fn(async () => undefined);
  const deps = {
    prisma,
    events: { sendUserMessage },
    jobs: { enqueue },
    ...(options.realtime ? { realtime: options.realtime } : {}),
    now: () => NOW,
  } as unknown as WidgetIntakeDeps;
  return { widget: createWidgetIntake(deps), sendUserMessage, enqueue };
}

/** A fanout that only reaches this process, which is all one held stream needs to be woken. */
function fakeRealtime() {
  const listeners = new Map<string, Set<(payload: string) => void>>();
  const fanout: RealtimeFanout = {
    describe: () => ({
      id: "test",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { distributed: false, push: true },
    }),
    publish: async (topic) => {
      for (const notify of listeners.get(topic) ?? []) notify("{}");
    },
    subscribe: async (topic, onMessage) => {
      const set = listeners.get(topic) ?? new Set();
      set.add(onMessage);
      listeners.set(topic, set);
      return async () => {
        set.delete(onMessage);
      };
    },
    close: async () => {},
  };
  return { fanout, listening: (topic: string) => (listeners.get(topic)?.size ?? 0) > 0 };
}

describe("widget intake", () => {
  it("refuses an origin the connection does not allow", async () => {
    const { prisma } = fakePrisma({});
    const { widget } = intake(prisma);
    await expect(
      widget.issueSession({ connectionId: "connection-1", origin: "https://evil.test" }),
    ).rejects.toMatchObject({ reason: "origin_not_allowed" });
  });

  it("refuses a connection that is not a widget connection", async () => {
    const { prisma } = fakePrisma({ installation: { ...installation, provider: "slack" } });
    const { widget } = intake(prisma);
    await expect(
      widget.issueSession({ connectionId: "connection-1", origin: ORIGIN }),
    ).rejects.toMatchObject({ reason: "not_found" });
  });

  it("refuses a connection whose owner left the Space", async () => {
    const { prisma } = fakePrisma({ member: false });
    const { widget } = intake(prisma);
    await expect(
      widget.issueSession({ connectionId: "connection-1", origin: ORIGIN }),
    ).rejects.toMatchObject({ reason: "not_found" });
  });

  it("refuses visitor sessions for a disabled connection", async () => {
    const { prisma, state } = fakePrisma({
      installation: { ...installation, status: "disabled" },
    });
    const { widget } = intake(prisma);
    await expect(
      widget.issueSession({ connectionId: "connection-1", origin: ORIGIN }),
    ).rejects.toMatchObject({ reason: "not_found" });
    expect(state.created).toEqual([]);
  });

  it("does not advertise a disabled connection to embed or cross-origin callers", async () => {
    const { prisma } = fakePrisma({
      installation: { ...installation, status: "disabled" },
    });
    const { widget } = intake(prisma);
    await expect(
      widget.allowsOrigin({ connectionId: "connection-1", origin: ORIGIN }),
    ).resolves.toBe(false);
    await expect(widget.frameAncestors("connection-1")).resolves.toBeNull();
  });

  it("stores only digests of the token and the visitor handle", async () => {
    const { prisma, state } = fakePrisma({});
    const { widget } = intake(prisma);
    const grant = await widget.issueSession({ connectionId: "connection-1", origin: ORIGIN });
    expect(grant.token.startsWith("wv_")).toBe(true);
    expect(grant.resumed).toBe(false);
    expect(grant.botName).toBe("Support");
    const [created] = state.created;
    expect(created?.tokenHash).toBe(hashVisitorSecret(grant.token));
    expect(created?.tokenHash).not.toBe(grant.token);
    expect(String(created?.visitorHandleHash).startsWith("sha256:")).toBe(true);
    expect(created?.origin).toBe(ORIGIN);
  });

  it("keeps the session a live token names instead of opening another", async () => {
    const { prisma, state } = fakePrisma({ sessions: [sessionRow()] });
    const { widget } = intake(prisma);
    const grant = await widget.issueSession({
      connectionId: "connection-1",
      origin: ORIGIN,
      token: TOKEN,
    });
    expect(grant).toMatchObject({ token: TOKEN, resumed: true });
    expect(state.created).toHaveLength(0);
  });

  it("starts a new session when the presented token has expired", async () => {
    const { prisma, state } = fakePrisma({
      sessions: [sessionRow({ expiresAt: new Date(NOW.getTime() - 1) })],
    });
    const { widget } = intake(prisma);
    const grant = await widget.issueSession({
      connectionId: "connection-1",
      origin: ORIGIN,
      token: TOKEN,
    });
    expect(grant.resumed).toBe(false);
    expect(grant.token).not.toBe(TOKEN);
    expect(state.created).toHaveLength(1);
  });

  it("refuses a token issued for another connection", async () => {
    const { prisma } = fakePrisma({ sessions: [sessionRow()] });
    const { widget } = intake(prisma);
    await expect(
      widget.postMessage({
        connectionId: "connection-2",
        origin: ORIGIN,
        token: TOKEN,
        clientNonce: "nonce-12345678",
        content: "Hi",
      }),
    ).rejects.toMatchObject({ reason: "unknown_session" });
  });

  it("refuses an unknown token", async () => {
    const { prisma } = fakePrisma({ sessions: [] });
    const { widget } = intake(prisma);
    await expect(
      widget.postMessage({
        connectionId: "connection-1",
        origin: ORIGIN,
        token: "wv_unknown",
        clientNonce: "nonce-12345678",
        content: "Hi",
      }),
    ).rejects.toMatchObject({ reason: "unknown_session" });
  });

  it("refuses an expired session", async () => {
    const { prisma } = fakePrisma({
      sessions: [sessionRow({ expiresAt: new Date(NOW.getTime() - 1) })],
    });
    const { widget } = intake(prisma);
    await expect(
      widget.postMessage({
        connectionId: "connection-1",
        origin: ORIGIN,
        token: TOKEN,
        clientNonce: "nonce-12345678",
        content: "Hi",
      }),
    ).rejects.toMatchObject({ reason: "expired" });
  });

  it("refuses a request from an origin other than the one the token was issued to", async () => {
    const { prisma } = fakePrisma({ sessions: [sessionRow()] });
    const { widget } = intake(prisma);
    await expect(
      widget.postMessage({
        connectionId: "connection-1",
        origin: "https://evil.test",
        token: TOKEN,
        clientNonce: "nonce-12345678",
        content: "Hi",
      }),
    ).rejects.toMatchObject({ reason: "origin_not_allowed" });
  });

  it("stores the visitor's message without waking the agent while a person is answering", async () => {
    const { prisma, state } = fakePrisma({
      sessions: [sessionRow()],
      conversation: {
        id: "conversation-1",
        spaceId: "space-1",
        botId: "bot-1",
        provider: "web_widget",
        workspaceId: "site-1",
        externalKey: widgetVisitorKey(hashVisitorSecret("handle")),
        takeoverStatus: "human_active",
        takeoverExpiresAt: new Date(NOW.getTime() + 60_000),
        thread: { id: "thread-1" },
      },
    });
    const { widget, sendUserMessage, enqueue } = intake(prisma);

    expect(
      await widget.postMessage({
        connectionId: "connection-1",
        origin: ORIGIN,
        token: TOKEN,
        clientNonce: "nonce-12345678",
        content: "When do you open?",
      }),
    ).toEqual({ duplicate: false });

    expect(sendUserMessage).toHaveBeenCalledOnce();
    expect(enqueue).not.toHaveBeenCalled();
    expect(state.external).toEqual([
      expect.objectContaining({
        status: "ignored",
        engagementReason: "human_takeover",
        threadMessageId: "message-1",
      }),
    ]);
  });

  it("sends the visitor's message as the connection's owner and wakes the run", async () => {
    const { prisma, state } = fakePrisma({ sessions: [sessionRow()] });
    const { widget, sendUserMessage, enqueue } = intake(prisma);
    const result = await widget.postMessage({
      connectionId: "connection-1",
      origin: ORIGIN,
      token: TOKEN,
      clientNonce: "nonce-12345678",
      content: "  When do you open?  ",
    });
    expect(result).toEqual({ duplicate: false });
    const sent = sendUserMessage.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      userId: "owner-1",
      blocks: [{ kind: "text", text: "When do you open?" }],
      prompt: "When do you open?",
      trigger: "messaging",
      clientNonce: "widget:session-1:nonce-12345678",
    });
    // The visitor is not a member of the Space, so nothing claims them as the author.
    expect(sent).not.toHaveProperty("authorUserId");
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(state.external.map((row) => row.status)).toEqual(["running"]);
    expect(state.conversation?.externalKey).toBe(widgetVisitorKey(hashVisitorSecret("handle")));
  });

  it("does not send a message twice for one client nonce", async () => {
    const { prisma } = fakePrisma({ sessions: [sessionRow()] });
    const { widget, sendUserMessage } = intake(prisma);
    const input = {
      connectionId: "connection-1",
      origin: ORIGIN,
      token: TOKEN,
      clientNonce: "nonce-12345678",
      content: "Hi",
    };
    expect(await widget.postMessage(input)).toEqual({ duplicate: false });
    expect(await widget.postMessage(input)).toEqual({ duplicate: true });
    expect(sendUserMessage).toHaveBeenCalledTimes(1);
  });

  it("refuses a message whose length or nonce is out of range", async () => {
    const { prisma } = fakePrisma({ sessions: [sessionRow()] });
    const { widget } = intake(prisma);
    const base = { connectionId: "connection-1", origin: ORIGIN, token: TOKEN };
    await expect(
      widget.postMessage({ ...base, clientNonce: "short", content: "Hi" }),
    ).rejects.toMatchObject({ reason: "invalid_request" });
    await expect(
      widget.postMessage({ ...base, clientNonce: "nonce-12345678", content: " " }),
    ).rejects.toMatchObject({ reason: "invalid_request" });
    await expect(
      widget.postMessage({ ...base, clientNonce: "nonce-12345678", content: "x".repeat(4_001) }),
    ).rejects.toMatchObject({ reason: "invalid_request" });
  });

  it("refuses a conversation whose binding names another Space", async () => {
    const { prisma } = fakePrisma({
      sessions: [sessionRow()],
      conversation: {
        id: "conversation-1",
        spaceId: "space-2",
        botId: "bot-1",
        provider: "web_widget",
        workspaceId: "site-1",
        externalKey: widgetVisitorKey(hashVisitorSecret("handle")),
        thread: { id: "thread-9" },
      },
    });
    const { widget } = intake(prisma);
    await expect(
      widget.postMessage({
        connectionId: "connection-1",
        origin: ORIGIN,
        token: TOKEN,
        clientNonce: "nonce-12345678",
        content: "Hi",
      }),
    ).rejects.toMatchObject({ reason: "unknown_session" });
  });

  it("returns the conversation's messages after the cursor", async () => {
    const createdAt = new Date(NOW.getTime() - 60_000);
    const { prisma } = fakePrisma({
      sessions: [sessionRow()],
      conversation: {
        id: "conversation-1",
        spaceId: "space-1",
        botId: "bot-1",
        provider: "web_widget",
        workspaceId: "site-1",
        externalKey: widgetVisitorKey(hashVisitorSecret("handle")),
        thread: { id: "thread-1" },
      },
      messages: [
        { id: "m1", seq: 1, role: "user", blocks: [{ kind: "text", text: "Hi" }], createdAt },
        { id: "m2", seq: 2, role: "bot", blocks: [{ kind: "text", text: "Hello" }], createdAt },
      ],
    });
    const { widget } = intake(prisma);
    expect(
      await widget.readReplies({
        connectionId: "connection-1",
        origin: ORIGIN,
        token: TOKEN,
        after: 1,
      }),
    ).toEqual({
      cursor: 2,
      replies: [{ seq: 2, role: "bot", text: "Hello", at: createdAt.toISOString() }],
    });
  });

  it("answers an unread conversation with its own cursor and nothing else", async () => {
    const { prisma } = fakePrisma({ sessions: [sessionRow()] });
    const { widget } = intake(prisma);
    expect(
      await widget.readReplies({
        connectionId: "connection-1",
        origin: ORIGIN,
        token: TOKEN,
        after: 4,
      }),
    ).toEqual({ cursor: 4, replies: [] });
  });

  it("tells CORS which pages may call the connection, without asking for a session", async () => {
    const { widget } = intake(fakePrisma({}).prisma);
    await expect(
      widget.allowsOrigin({ connectionId: "connection-1", origin: ORIGIN }),
    ).resolves.toBe(true);
    await expect(
      widget.allowsOrigin({
        connectionId: "connection-1",
        origin: "https://example.test.evil.test",
      }),
    ).resolves.toBe(false);
  });

  it("answers no page and no frame when the connection is not a widget", async () => {
    const { widget } = intake(
      fakePrisma({ installation: { ...installation, provider: "slack" } }).prisma,
    );
    await expect(
      widget.allowsOrigin({ connectionId: "connection-1", origin: ORIGIN }),
    ).resolves.toBe(false);
    await expect(widget.frameAncestors("connection-1")).resolves.toBeNull();
  });

  it("names the pages that may frame the widget", async () => {
    const { widget } = intake(fakePrisma({}).prisma);
    await expect(widget.frameAncestors("connection-1")).resolves.toEqual([ORIGIN]);
  });

  it("holds a reply stream for the visitor and ends it with the page", async () => {
    const createdAt = new Date(NOW.getTime() - 60_000);
    const { prisma } = fakePrisma({
      sessions: [sessionRow()],
      conversation: {
        id: "conversation-1",
        spaceId: "space-1",
        botId: "bot-1",
        provider: "web_widget",
        workspaceId: "site-1",
        externalKey: widgetVisitorKey(hashVisitorSecret("handle")),
        thread: { id: "thread-1" },
      },
      messages: [
        { id: "m1", seq: 1, role: "bot", blocks: [{ kind: "text", text: "Hello" }], createdAt },
      ],
    });
    const { widget } = intake(prisma);
    const page = new AbortController();
    const stream = await widget.watchReplies({
      connectionId: "connection-1",
      origin: ORIGIN,
      token: TOKEN,
      after: 0,
      signal: page.signal,
    });
    expect((await stream.next()).value).toEqual({
      cursor: 1,
      replies: [{ seq: 1, role: "bot", text: "Hello", at: createdAt.toISOString() }],
    });
    page.abort();
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
  });

  it("answers a held stream as soon as the visitor's thread moves", async () => {
    const createdAt = new Date(NOW.getTime() - 60_000);
    const { prisma, state } = fakePrisma({
      sessions: [sessionRow()],
      conversation: {
        id: "conversation-1",
        spaceId: "space-1",
        botId: "bot-1",
        provider: "web_widget",
        workspaceId: "site-1",
        externalKey: widgetVisitorKey(hashVisitorSecret("handle")),
        thread: { id: "thread-1" },
      },
      messages: [],
    });
    const realtime = fakeRealtime();
    const { widget } = intake(prisma, { realtime: realtime.fanout });
    const page = new AbortController();
    const stream = await widget.watchReplies({
      connectionId: "connection-1",
      origin: ORIGIN,
      token: TOKEN,
      after: 0,
      signal: page.signal,
    });
    const waiting = stream.next();
    await vi.waitFor(() => expect(realtime.listening("thread:thread-1")).toBe(true));
    state.messages.push({
      id: "m2",
      seq: 4,
      role: "bot",
      blocks: [{ kind: "text", text: "Wednesday works" }],
      createdAt,
    });
    await realtime.fanout.publish("thread:thread-1", "{}");
    expect((await waiting).value).toEqual({
      cursor: 4,
      replies: [{ seq: 4, role: "bot", text: "Wednesday works", at: createdAt.toISOString() }],
    });
    page.abort();
  });
});

describe("visitor conversation ownership", () => {
  const session = { spaceId: "space-1", visitorHandleHash: hashVisitorSecret("handle") };
  const owner = { spaceId: "space-1", botId: "bot-1", workspaceId: "site-1" };
  const conversation = {
    id: "conversation-1",
    spaceId: "space-1",
    botId: "bot-1",
    provider: "web_widget",
    workspaceId: "site-1",
    externalKey: widgetVisitorKey(hashVisitorSecret("handle")),
  };

  it("accepts the conversation its own visitor opened", () => {
    expect(() =>
      assertVisitorOwnership({ session, installation: owner, conversation }),
    ).not.toThrow();
  });

  it("refuses a conversation of another Space", () => {
    expect(() =>
      assertVisitorOwnership({
        session,
        installation: owner,
        conversation: { ...conversation, spaceId: "space-2" },
      }),
    ).toThrowError(expect.objectContaining({ reason: "unknown_session" }));
  });

  it("refuses a conversation of another bot, site or visitor", () => {
    for (const mismatched of [
      { ...conversation, botId: "bot-2" },
      { ...conversation, workspaceId: "site-2" },
      { ...conversation, externalKey: widgetVisitorKey(hashVisitorSecret("other")) },
    ]) {
      expect(() =>
        assertVisitorOwnership({ session, installation: owner, conversation: mismatched }),
      ).toThrowError(expect.objectContaining({ reason: "unknown_session" }));
    }
  });
});

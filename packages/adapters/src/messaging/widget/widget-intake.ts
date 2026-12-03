import { randomBytes, randomUUID } from "node:crypto";
import type { JobPublisher, RealtimeFanout } from "@ella/adapter-kit";
import type { SatisfactionAnswers } from "@ella/contracts";
import {
  WIDGET_CONNECTION_PROVIDER,
  WIDGET_MESSAGE_MAX_CHARS,
  WIDGET_OPERATOR_NONCE_PREFIX,
  WIDGET_VISITOR_NONCE_PREFIX,
} from "@ella/contracts";
import type { ClientErrorKind } from "@ella/core";
import { ClientError } from "@ella/core";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import {
  ChangeLatch,
  lockConversation,
  publishSpaceChange,
  runAsSystem,
  SendClaimLostError,
  SpaceDeletionInProgressError,
  storedMessageBlocks,
  storeVisitorSatisfaction,
  threadTopic,
} from "@ella/db";
import { bestEffort, getLogger } from "@ella/logging";
import { wakeRun } from "../../runs/wakeups/wake-run.js";
import {
  hashVisitorSecret,
  normalizeOrigin,
  originAllowed,
  VISITOR_TOKEN_PREFIX,
  verifyVisitorToken,
  visitorSessionExpiresAt,
} from "./visitor-session.js";
import type { WidgetMessageRoute } from "./widget-routing.js";
import { recordWidgetRouting, routeWidgetMessage } from "./widget-routing.js";

export { WIDGET_CONNECTION_PROVIDER, WIDGET_MESSAGE_MAX_CHARS };

/** How long an issued visitor session lasts. Its deadline never moves; only `lastSeenAt` does. */
export const WIDGET_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Replies one read returns, and the largest cursor step it makes. */
export const WIDGET_REPLY_PAGE_SIZE = 50;

/** How long one held reply stream waits before it wakes to re-read and send a heartbeat. */
export const WIDGET_WATCH_HOLD_MS = 25_000;

export type WidgetRefusalReason =
  | "not_found"
  | "origin_not_allowed"
  | "unknown_session"
  | "expired"
  | "invalid_request";

const REFUSAL: Record<WidgetRefusalReason, { kind: ClientErrorKind; message: string }> = {
  not_found: { kind: "NOT_FOUND", message: "This chat is unavailable." },
  origin_not_allowed: { kind: "FORBIDDEN", message: "This site may not use this chat." },
  unknown_session: { kind: "UNAUTHORIZED", message: "Unknown chat session." },
  expired: { kind: "UNAUTHORIZED", message: "This chat session has expired." },
  invalid_request: { kind: "BAD_REQUEST", message: "That message can't be sent." },
};

/**
 * A refusal the visitor caused: an unknown connection, a page outside the allowlist, or a token
 * that is unknown, expired or issued for another connection. It never carries a token or content.
 */
export class WidgetRefusedError extends ClientError {
  constructor(readonly reason: WidgetRefusalReason) {
    super(REFUSAL[reason].kind, REFUSAL[reason].message, `widget_${reason}`);
    this.name = "WidgetRefusedError";
  }
}

/** What a visitor sees: their own conversation only, as replies with plain text. */
export type WidgetReply = {
  seq: number;
  role: "user" | "bot";
  sender?: "operator";
  text: string;
  at: string;
};

/** One read of a visitor's conversation: replies from `after` on, and the cursor that follows them. */
export type WidgetReplyPage = { cursor: number; replies: WidgetReply[] };

export type WidgetSessionGrant = {
  token: string;
  expiresAt: Date;
  botName: string;
  /** True when the presented token was still valid, so the same conversation continues. */
  resumed: boolean;
};

export type WidgetIntakeDeps = {
  prisma: PrismaClient;
  events: Pick<ThreadEvents, "sendUserMessage">;
  jobs: Pick<JobPublisher, "enqueue">;
  /** Wakes a held reply stream when the visitor's thread moves; without it the stream re-reads. */
  realtime?: RealtimeFanout;
  now?: () => Date;
};

/**
 * The widget's server side: anonymous visitor sessions and the messages they carry. It is a
 * channel of its own, not a platform adapter: the browser holds a bearer token, and every call
 * re-reads the connection and re-checks that the token, the origin and the conversation all
 * belong to the same Space and connection. No path here maps a visitor to a User, a Member or
 * any organization permission.
 */
export function createWidgetIntake(deps: WidgetIntakeDeps) {
  const now = () => deps.now?.() ?? new Date();
  return {
    issueSession: (input: { connectionId: string; origin: string; token?: string }) =>
      runAsSystem("issue a widget visitor session", () => issueSession(deps, now, input)),
    postMessage: (input: {
      connectionId: string;
      origin: string;
      token: string;
      clientNonce: string;
      content: string;
    }) => runAsSystem("accept a widget visitor message", () => postMessage(deps, input)),
    submitSatisfaction: (input: {
      connectionId: string;
      origin: string;
      token: string;
      answers: SatisfactionAnswers;
    }) =>
      runAsSystem("record a widget visitor rating", async () => {
        const { session, installation } = await authenticate(deps.prisma, now, input);
        const conversation = await conversationOf(deps.prisma, session, installation);
        if (!conversation) throw new WidgetRefusedError("not_found");
        await storeVisitorSatisfaction(deps.prisma, {
          spaceId: session.spaceId,
          conversationId: conversation.id,
          ...input.answers,
        });
      }),
    readReplies: (input: { connectionId: string; origin: string; token: string; after: number }) =>
      runAsSystem("read widget visitor replies", () => readReplies(deps, input)),
    /** Whether a page may call this connection at all; answered for CORS, without a session. */
    allowsOrigin: (input: { connectionId: string; origin: string }) =>
      runAsSystem("check a widget page origin", () => allowsOrigin(deps.prisma, input)),
    /** The pages a widget frame may be embedded on, or null when the connection is not one. */
    frameAncestors: (connectionId: string) =>
      runAsSystem("read a widget's allowed pages", () => frameAncestors(deps.prisma, connectionId)),
    watchReplies: (input: {
      connectionId: string;
      origin: string;
      token: string;
      after: number;
      signal: AbortSignal;
    }): Promise<AsyncGenerator<WidgetReplyPage>> => beginReplyStream(deps, input),
  };
}

export type WidgetIntake = ReturnType<typeof createWidgetIntake>;

/** The per-connection key of one visitor's conversation; a hash, never the stored secret itself. */
export function widgetVisitorKey(visitorHandleHash: string): string {
  return `widget-visitor:${visitorHandleHash}`;
}

type WidgetInstallation = {
  id: string;
  provider: string;
  workspaceId: string;
  spaceId: string;
  userId: string;
  botId: string;
  status: string;
  widgetOrigins: string[];
  bot: { name: string; archivedAt: Date | null };
};

const INSTALLATION_SELECT = {
  id: true,
  provider: true,
  workspaceId: true,
  spaceId: true,
  userId: true,
  botId: true,
  status: true,
  widgetOrigins: true,
  bot: { select: { name: true, archivedAt: true } },
} as const;

type VisitorSession = {
  id: string;
  spaceId: string;
  connectionId: string;
  tokenHash: string;
  visitorHandleHash: string;
  externalConversationId: string;
  origin: string;
  expiresAt: Date;
};

const SESSION_SELECT = {
  id: true,
  spaceId: true,
  connectionId: true,
  tokenHash: true,
  visitorHandleHash: true,
  externalConversationId: true,
  origin: true,
  expiresAt: true,
} as const;

/** One visitor's conversation as stored, with the thread its messages live in. */
type VisitorConversation = {
  id: string;
  spaceId: string;
  botId: string;
  provider: string;
  workspaceId: string;
  externalKey: string;
  takeoverStatus: string;
  takeoverExpiresAt: Date | null;
  thread: { id: string } | null;
};

const CONVERSATION_SELECT = {
  id: true,
  spaceId: true,
  botId: true,
  provider: true,
  workspaceId: true,
  externalKey: true,
  takeoverStatus: true,
  takeoverExpiresAt: true,
  thread: { select: { id: true } },
} as const;

/**
 * The connection a visitor presents must be a live widget connection of the Space it claims: its
 * bot is not archived and its owner still belongs to the Space. A connection that moved on takes
 * no visitors, and says so as if it never existed.
 */
async function loadInstallation(
  prisma: PrismaClient,
  connectionId: string,
): Promise<WidgetInstallation> {
  const row = await prisma.messagingInstallation.findUnique({
    where: { id: connectionId },
    select: INSTALLATION_SELECT,
  });
  if (
    !row ||
    row.provider !== WIDGET_CONNECTION_PROVIDER ||
    row.status !== "active" ||
    row.bot.archivedAt
  )
    throw new WidgetRefusedError("not_found");
  const member = await prisma.spaceMember.findFirst({
    where: { spaceId: row.spaceId, userId: row.userId },
    select: { id: true },
  });
  if (!member) throw new WidgetRefusedError("not_found");
  return row;
}

/**
 * Who is calling: a live token for this very connection, presented from the origin it was issued
 * to, on a connection still allowed to embed on that origin. Every later step re-checks the
 * conversation against the same Space, bot and visitor key.
 */
async function authenticate(
  prisma: PrismaClient,
  now: () => Date,
  input: { connectionId: string; origin: string; token: string },
): Promise<{ session: VisitorSession; installation: WidgetInstallation }> {
  const session = await prisma.channelVisitorSession.findUnique({
    where: { tokenHash: hashVisitorSecret(input.token) },
    select: SESSION_SELECT,
  });
  // A token issued for another connection is no more than one nobody ever had.
  if (!session || session.connectionId !== input.connectionId)
    throw new WidgetRefusedError("unknown_session");
  const verdict = verifyVisitorToken({
    token: input.token,
    storedHash: session.tokenHash,
    expiresAt: session.expiresAt,
    sessionOrigin: session.origin,
    requestOrigin: input.origin,
    now: now(),
  });
  if (!verdict.ok)
    throw new WidgetRefusedError(verdict.reason === "expired" ? "expired" : "origin_not_allowed");
  const installation = await loadInstallation(prisma, input.connectionId);
  if (installation.spaceId !== session.spaceId) throw new WidgetRefusedError("unknown_session");
  // The allowlist may have shrunk since the session was issued.
  if (!originAllowed(input.origin, installation.widgetOrigins))
    throw new WidgetRefusedError("origin_not_allowed");
  return { session, installation };
}

/**
 * A session's conversation belongs to the same Space and connection, and to the same visitor key.
 * A row that fails any of these is refused rather than read: it is not this visitor's.
 */
export function assertVisitorOwnership(input: {
  session: Pick<VisitorSession, "spaceId" | "visitorHandleHash">;
  installation: Pick<WidgetInstallation, "spaceId" | "botId" | "workspaceId">;
  conversation: Pick<
    VisitorConversation,
    "spaceId" | "botId" | "provider" | "workspaceId" | "externalKey"
  >;
}): void {
  const { session, installation, conversation } = input;
  if (
    conversation.spaceId !== session.spaceId ||
    conversation.spaceId !== installation.spaceId ||
    conversation.botId !== installation.botId ||
    conversation.provider !== WIDGET_CONNECTION_PROVIDER ||
    conversation.workspaceId !== installation.workspaceId ||
    conversation.externalKey !== widgetVisitorKey(session.visitorHandleHash)
  ) {
    throw new WidgetRefusedError("unknown_session");
  }
}

/** The visitor's conversation, if a message has already opened one. */
async function conversationOf(
  prisma: PrismaClient,
  session: VisitorSession,
  installation: WidgetInstallation,
): Promise<VisitorConversation | null> {
  const conversation = await prisma.externalConversation.findUnique({
    where: {
      provider_workspaceId_externalKey: {
        provider: WIDGET_CONNECTION_PROVIDER,
        workspaceId: installation.workspaceId,
        externalKey: widgetVisitorKey(session.visitorHandleHash),
      },
    },
    select: CONVERSATION_SELECT,
  });
  if (!conversation) return null;
  assertVisitorOwnership({ session, installation, conversation });
  return conversation;
}

/**
 * The visitor's conversation and thread, created on first use. Both upserts are keyed by the
 * connection and visitor, so two first messages arriving together open one conversation, and a
 * retried first message reuses the one already there.
 */
async function openConversation(
  prisma: PrismaClient,
  session: VisitorSession,
  installation: WidgetInstallation,
): Promise<VisitorConversation & { thread: { id: string } }> {
  const conversation = await prisma.externalConversation.upsert({
    where: {
      provider_workspaceId_externalKey: {
        provider: WIDGET_CONNECTION_PROVIDER,
        workspaceId: installation.workspaceId,
        externalKey: widgetVisitorKey(session.visitorHandleHash),
      },
    },
    create: {
      id: session.externalConversationId,
      provider: WIDGET_CONNECTION_PROVIDER,
      workspaceId: installation.workspaceId,
      externalKey: widgetVisitorKey(session.visitorHandleHash),
      conversationId: session.id,
      spaceId: session.spaceId,
      botId: installation.botId,
      userId: installation.userId,
    },
    update: {},
    select: CONVERSATION_SELECT,
  });
  assertVisitorOwnership({ session, installation, conversation });
  const thread =
    conversation.thread ??
    (await prisma.thread.upsert({
      where: { externalConversationId: conversation.id },
      create: {
        spaceId: session.spaceId,
        userId: installation.userId,
        externalConversationId: conversation.id,
      },
      update: {},
      select: { id: true },
    }));
  return { ...conversation, thread };
}

async function touch(prisma: PrismaClient, now: () => Date, sessionId: string): Promise<void> {
  await prisma.channelVisitorSession.update({
    where: { id: sessionId },
    data: { lastSeenAt: now() },
  });
}

/**
 * Issues a visitor session for an allowlisted origin, or hands back the session a live token
 * already names. An expired or foreign token starts a new conversation instead of failing the
 * page: the visitor never sees a stale session as an error.
 */
async function issueSession(
  deps: WidgetIntakeDeps,
  now: () => Date,
  input: { connectionId: string; origin: string; token?: string },
): Promise<WidgetSessionGrant> {
  const installation = await loadInstallation(deps.prisma, input.connectionId);
  if (!originAllowed(input.origin, installation.widgetOrigins))
    throw new WidgetRefusedError("origin_not_allowed");
  const origin = normalizeOrigin(input.origin);
  if (!origin) throw new WidgetRefusedError("origin_not_allowed");

  const presented = input.token;
  if (presented) {
    let resumed: VisitorSession | null = null;
    try {
      resumed = await resumableSession(deps, now, { ...input, token: presented });
    } catch (error) {
      // Only this visitor's own refusal falls back to a new session; anything else is a failure.
      if (!(error instanceof WidgetRefusedError)) throw error;
    }
    if (resumed) {
      return {
        token: presented,
        expiresAt: resumed.expiresAt,
        botName: installation.bot.name,
        resumed: true,
      };
    }
  }

  const token = `${VISITOR_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const session = await deps.prisma.channelVisitorSession.create({
    data: {
      spaceId: installation.spaceId,
      connectionId: installation.id,
      tokenHash: hashVisitorSecret(token),
      // The handle names the conversation and never reaches the browser, so it cannot be replayed.
      visitorHandleHash: hashVisitorSecret(randomBytes(32).toString("base64url")),
      externalConversationId: randomUUID(),
      origin,
      expiresAt: visitorSessionExpiresAt(now(), WIDGET_SESSION_TTL_MS),
    },
    select: { expiresAt: true },
  });
  return { token, expiresAt: session.expiresAt, botName: installation.bot.name, resumed: false };
}

async function resumableSession(
  deps: WidgetIntakeDeps,
  now: () => Date,
  input: { connectionId: string; origin: string; token: string },
): Promise<VisitorSession> {
  const { session } = await authenticate(deps.prisma, now, input);
  await touch(deps.prisma, now, session.id);
  return session;
}

/**
 * One visitor message, recorded once however often it is delivered, then handed to the agent
 * through the same send-and-wake path every other channel uses. The visitor is not the author of
 * the record: `authorUserId` stays unset and the conversation belongs to the connection's owner,
 * so nothing here reads as a member speaking.
 */
async function postMessage(
  deps: WidgetIntakeDeps,
  input: {
    connectionId: string;
    origin: string;
    token: string;
    clientNonce: string;
    content: string;
  },
): Promise<{ duplicate: boolean }> {
  const content = input.content.trim();
  if (!content || content.length > WIDGET_MESSAGE_MAX_CHARS)
    throw new WidgetRefusedError("invalid_request");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(input.clientNonce))
    throw new WidgetRefusedError("invalid_request");
  const now = () => deps.now?.() ?? new Date();
  const { session, installation } = await authenticate(deps.prisma, now, input);
  await touch(deps.prisma, now, session.id);

  const opened = await openConversation(deps.prisma, session, installation);
  // A redelivery of a message already started changes nothing.
  const recorded = await deps.prisma.externalMessage.upsert({
    where: {
      externalConversationId_providerEventId: {
        externalConversationId: opened.id,
        providerEventId: input.clientNonce,
      },
    },
    create: {
      externalConversationId: opened.id,
      providerEventId: input.clientNonce,
      kind: "direct",
      senderId: session.id,
      senderName: "Website visitor",
      content,
      status: "received",
    },
    update: {},
    select: { id: true, status: true, createdAt: true },
  });
  if (recorded.status !== "received") return { duplicate: true };

  let sent: Awaited<ReturnType<WidgetIntakeDeps["events"]["sendUserMessage"]>>;
  let route: WidgetMessageRoute;
  let routingChanged = false;
  try {
    sent = await deps.events.sendUserMessage({
      spaceId: session.spaceId,
      threadId: opened.thread.id,
      botId: installation.botId,
      // The conversation belongs to the connection's owner; the visitor authorizes nothing.
      userId: installation.userId,
      blocks: [{ kind: "text", text: content }],
      prompt: content,
      trigger: "messaging",
      clientNonce: `${WIDGET_VISITOR_NONCE_PREFIX}${session.id}:${input.clientNonce}`,
      // The same lock orders takeover with deciding whether this message may start a run.
      createRun: async (tx) => {
        const conversation = await lockConversation(tx, opened.id, session.spaceId);
        route = await routeWidgetMessage(tx, {
          conversation,
          connection: installation,
          origin: session.origin,
          content,
          receivedAt: recorded.createdAt,
          now: now(),
        });
        return route.kind === "agent" ? { botId: route.botId } : false;
      },
      claim: async (tx, sent) => {
        const saved = await recordWidgetRouting(tx, {
          ...sent,
          route,
          inboundId: recorded.id,
          conversationId: opened.id,
          threadId: opened.thread.id,
          defaultBotId: installation.botId,
          spaceId: session.spaceId,
        });
        routingChanged = saved && (route.kind === "failed" || route.kind === "handoff");
        return saved;
      },
    });
  } catch (error) {
    // A concurrent delivery of the same message already started its run.
    if (error instanceof SendClaimLostError) return { duplicate: true };
    // A Space being deleted takes no turns; the visitor's page is going away with it.
    if (error instanceof SpaceDeletionInProgressError) {
      getLogger().info("widget message dropped", { reason: "space being deleted" });
      return { duplicate: false };
    }
    throw error;
  }
  if (routingChanged)
    await publishSpaceChange(deps.realtime, session.spaceId, "messagingConversations");
  if (sent.runId) await wakeRun(deps.jobs, sent.runId);
  return { duplicate: false };
}

/**
 * The visitor's own conversation, from `after` on: their messages and the agent's replies. Other
 * conversations of the same bot never appear, because each visitor has a thread of their own.
 */
async function readReplies(
  deps: WidgetIntakeDeps,
  input: { connectionId: string; origin: string; token: string; after: number },
): Promise<WidgetReplyPage> {
  const now = () => deps.now?.() ?? new Date();
  const { session, installation } = await authenticate(deps.prisma, now, input);
  await touch(deps.prisma, now, session.id);
  const { page } = await readReplyPage(
    deps.prisma,
    session,
    installation,
    Math.max(0, input.after),
  );
  return page;
}

/** One page of the conversation, with the thread it lives in so a watcher can listen to it. */
async function readReplyPage(
  prisma: PrismaClient,
  session: VisitorSession,
  installation: WidgetInstallation,
  after: number,
): Promise<{ page: WidgetReplyPage; threadId: string | null }> {
  const conversation = await conversationOf(prisma, session, installation);
  const threadId = conversation?.thread?.id ?? null;
  if (!threadId) return { page: { cursor: after, replies: [] }, threadId };

  const rows = await prisma.message.findMany({
    where: {
      threadId,
      seq: { gt: after },
      OR: [
        { role: "bot" },
        { role: "user", clientNonce: { startsWith: WIDGET_VISITOR_NONCE_PREFIX } },
        { role: "user", clientNonce: { startsWith: WIDGET_OPERATOR_NONCE_PREFIX } },
      ],
    },
    orderBy: { seq: "asc" },
    take: WIDGET_REPLY_PAGE_SIZE,
    select: { id: true, seq: true, role: true, blocks: true, createdAt: true, clientNonce: true },
  });
  const cursor = rows.at(-1)?.seq ?? after;
  const replies = rows.flatMap((row) => {
    const text = widgetReplyText(row);
    if (!text) return [];
    const operator = row.clientNonce?.startsWith(WIDGET_OPERATOR_NONCE_PREFIX);
    return [
      {
        seq: row.seq,
        role: row.role === "bot" || operator ? ("bot" as const) : ("user" as const),
        ...(operator ? { sender: "operator" as const } : {}),
        text,
        at: row.createdAt.toISOString(),
      },
    ];
  });
  return { page: { cursor, replies }, threadId };
}

/**
 * Whether a page may call this connection at all. CORS asks this before a browser may read an
 * answer, so it reads the allowlist alone: every call behind it re-checks the whole session.
 */
async function allowsOrigin(
  prisma: PrismaClient,
  input: { connectionId: string; origin: string },
): Promise<boolean> {
  const row = await prisma.messagingInstallation.findUnique({
    where: { id: input.connectionId },
    select: { provider: true, status: true, widgetOrigins: true },
  });
  if (!row || row.provider !== WIDGET_CONNECTION_PROVIDER || row.status !== "active") return false;
  return originAllowed(input.origin, row.widgetOrigins);
}

/** The pages a widget frame may be embedded on; a connection that is not a widget has none. */
async function frameAncestors(
  prisma: PrismaClient,
  connectionId: string,
): Promise<string[] | null> {
  const row = await prisma.messagingInstallation.findUnique({
    where: { id: connectionId },
    select: { provider: true, status: true, widgetOrigins: true },
  });
  if (!row || row.provider !== WIDGET_CONNECTION_PROVIDER || row.status !== "active") return null;
  return row.widgetOrigins;
}

/**
 * Answers, then holds: the page reads once and keeps the answer open, and every committed message in
 * the visitor's thread wakes it to read what is new. A wake with nothing to send is a heartbeat, so
 * a dead connection is noticed by the page rather than by a timer.
 */
async function beginReplyStream(
  deps: WidgetIntakeDeps,
  input: {
    connectionId: string;
    origin: string;
    token: string;
    after: number;
    signal: AbortSignal;
  },
): Promise<AsyncGenerator<WidgetReplyPage>> {
  const now = () => deps.now?.() ?? new Date();
  const { session, installation } = await authenticate(deps.prisma, now, input);
  await touch(deps.prisma, now, session.id);
  return watchReplyPages(deps, session, installation, Math.max(0, input.after), input.signal);
}

async function* watchReplyPages(
  deps: WidgetIntakeDeps,
  session: VisitorSession,
  installation: WidgetInstallation,
  after: number,
  signal: AbortSignal,
): AsyncGenerator<WidgetReplyPage> {
  const latch = new ChangeLatch();
  let unsubscribe: (() => Promise<void>) | undefined;
  let listening = false;
  let cursor = after;
  try {
    for (;;) {
      if (signal.aborted) return;
      const { page, threadId } = await runAsSystem("read widget visitor replies", () =>
        readReplyPage(deps.prisma, session, installation, cursor),
      );
      if (page.replies.length) {
        cursor = page.cursor;
        yield page;
        continue;
      }
      // Nothing switches on the first message but a write, so the thread appears within a wake.
      if (!listening && threadId) {
        listening = true;
        unsubscribe = await subscribeThread(deps.realtime, threadId, latch);
      }
      const generation = latch.generation;
      await latch.waitForChange(generation, WIDGET_WATCH_HOLD_MS, signal);
      if (signal.aborted) return;
      // A wake means the thread may have moved, so the next read answers it; a hold that ran out
      // with nothing to say is a heartbeat, which is how the page learns the connection is alive.
      if (latch.generation === generation) yield { cursor, replies: [] };
    }
  } finally {
    await unsubscribe?.();
  }
}

async function subscribeThread(
  realtime: RealtimeFanout | undefined,
  threadId: string,
  latch: ChangeLatch,
): Promise<(() => Promise<void>) | undefined> {
  if (!realtime) return undefined;
  // A fanout that is down costs wakeups, not replies: the hold wakes the stream and it re-reads.
  return bestEffort(
    "subscribe a widget reply stream",
    realtime.subscribe(threadTopic(threadId), () => latch.notify()),
  );
}

/** The plain text of a stored message; a block that lost its text is skipped, not guessed. */
export function widgetReplyText(message: { id: string; blocks: unknown }): string {
  return storedMessageBlocks(message)
    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
    .join("\n")
    .trim();
}

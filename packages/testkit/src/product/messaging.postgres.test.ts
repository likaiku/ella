import { randomInt, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ChatSdkMessagingSurface,
  createEmulatedSendbluePlatform,
  MessagingDelivery,
  ScriptedAgentRuntime,
  SendBlueEmulator,
} from "@ella/adapters";
import type { ChannelRoutingPolicy, ChannelRoutingRule } from "@ella/contracts";
import { QUEUE_HOLDING_RUN_STATUSES, STEERING_CONTINUATION_PROMPT } from "@ella/core";
import { deferred } from "@ella/core/test-async";
import type { PrismaClient } from "@ella/db";
import {
  createChannelRoutingPolicies,
  createRepos,
  createThreadEvents,
  createThreadMessage,
  externalMessagingRunFromOwner,
  formatMessagingLinkCode,
  issueMessagingLinkCode,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

process.env.WAKEUP_DRIVER = "memory";
process.env.SANDBOX_PROVIDER = "fake";
process.env.AGENT_RUNTIME = "scripted";

const hasDb = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const describeMessaging = hasDb ? describe : describe.skip;

type App = {
  request: (input: string | Request, init?: RequestInit) => Response | Promise<Response>;
};

// Offline journeys: injected SendBlueEmulator fetch, no live vendor or paid line.
describeMessaging("messaging surface journeys", () => {
  let app: App;
  let stop: () => Promise<void>;
  let stopReplica: (() => Promise<void>) | undefined;
  let prisma: PrismaClient;
  const emulator = new SendBlueEmulator();
  const platform = createEmulatedSendbluePlatform(emulator);
  const messaging = new ChatSdkMessagingSurface([platform]);
  let delivery: MessagingDelivery;
  const dataDir = mkdtempSync(path.join(tmpdir(), "ella-messaging-"));
  // Unique per run: identities, threads, and outbox rows persist in the dev
  // database. Random E.164 fixtures — a timestamp suffix repeats within
  // hours and collides with earlier runs.
  const stamp = Date.now();
  const uniqueNumber = () => `+1555${String(randomInt(10_000_000)).padStart(7, "0")}`;
  const sender = uniqueNumber();
  const dmHandle = `journey-dm-${stamp}`;
  // Channels key on the opaque Chat SDK thread id, not the raw vendor group
  // id; derive expectations exactly as the production adapter encodes them.
  const groupThreadId = (groupId: string) =>
    platform.adapter.encodeThreadId({ fromNumber: emulator.phoneNumber, groupId });
  const dmThreadId = (address: string) => platform.directThreadId!(address);
  const findIdentity = (address: string) =>
    prisma.messagingIdentity.findUnique({
      where: { provider_address: { provider: "sendblue", address } },
    });
  const requireIdentity = (address: string) =>
    prisma.messagingIdentity.findUniqueOrThrow({
      where: { provider_address: { provider: "sendblue", address } },
    });

  /** Text answers apply only to a request the person has received. */
  const waitForInviteSent = async (address: string) => {
    const identity = await waitForDatabase(async () => findIdentity(address));
    await waitForDatabase(async () =>
      prisma.messagingOutbound.findFirst({
        where: {
          identityId: identity.id,
          idempotencyKey: { startsWith: "invite:" },
          status: "sent",
        },
      }),
    );
  };

  /** A DM to the bot, returned once its reply has gone out, as a person would see it. */
  const dmAndWaitForReply = async (address: string, content: string, handle: string) => {
    const res = await app.request(
      emulator.buildInboundRequest({ fromNumber: address, content, handle }),
    );
    expect(res.status).toBe(200);
    const identity = await waitForDatabase(async () => findIdentity(address));
    const thread = await waitForDatabase(async () =>
      prisma.thread.findFirst({ where: { botId: identity.botId } }),
    );
    const message = await waitForDatabase(async () =>
      prisma.message.findUnique({
        where: {
          threadId_clientNonce: {
            threadId: thread.id,
            clientNonce: `messaging:sendblue:${handle}`,
          },
        },
      }),
    );
    await waitForDatabase(async () => {
      const run = await prisma.run.findFirst({ where: { sourceMessageId: message.id } });
      return run?.messagingMirroredAt ? run : null;
    });
    return identity;
  };

  beforeAll(async () => {
    const { createApp } = await import("@ella/api/app");
    const scanner = `export default { async scan({ bytes }) {
      return { clean: new TextDecoder().decode(bytes) !== "Rejected test file" };
    } }`;
    vi.stubEnv("ELLA_ATTACHMENT_SCANNER", `data:text/javascript,${encodeURIComponent(scanner)}`);
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      // These journeys exercise the Poke-style open line; the linking journey
      // below covers the default (linking-only) posture explicitly.
      messagingOpenSignup: true,
      messaging,
    }).finally(() => vi.unstubAllEnvs());
    app = handles.app;
    stop = handles.stop;
    prisma = asSystem(handles.prisma);
    delivery = new MessagingDelivery({
      prisma,
      messaging,
      events: createThreadEvents(prisma),
      jobs: handles.jobs,
      artifacts: { get: vi.fn(async () => new Uint8Array()) },
    });
  });

  afterAll(async () => {
    await stopReplica?.();
    await stop?.();
  });

  it("provisions on first text, runs the bot, and mirrors the reply back out", async () => {
    const res = await app.request(
      emulator.buildInboundRequest({
        fromNumber: sender,
        content: "hello there",
        handle: dmHandle,
      }),
    );
    expect(res.status).toBe(200);

    // The Chat SDK adapter dispatches inbound processing without awaiting it,
    // so all effects behind the 200 are eventually consistent.
    const identity = await waitForDatabase(async () => findIdentity(sender));
    // A non-null provider handle is the last durable signal of the whole
    // mirror loop (the claim flips status before the provider call lands).
    await waitForDatabase(async () =>
      Boolean(
        await prisma.messagingOutbound.findFirst({
          where: {
            identityId: identity.id,
            kind: "dm",
            status: "sent",
            providerHandle: { not: null },
          },
        }),
      ),
    );
    expect(emulator.sent.some((send) => send.kind === "dm" && send.to === sender)).toBe(true);

    // The counter increments one statement after providerHandle lands, so
    // poll rather than racing the drain's last write.
    const refreshed = await waitForDatabase(async () => {
      const row = await findIdentity(sender);
      return row?.outboundSinceInbound === 1 ? row : null;
    });
    // The 1:1 conversation id is learned from the inbound webhook; outbound
    // DMs resolve through it instead of a provider lookup.
    expect(refreshed.dmThreadId).toBe(dmThreadId(sender));
    const outbound = await prisma.messagingOutbound.findMany({
      where: { identityId: identity.id, kind: "dm" },
    });
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.providerHandle).toBeTruthy();

    const userMessage = await prisma.message.findFirst({
      where: {
        threadId: (await prisma.thread.findFirstOrThrow({ where: { botId: identity.botId } })).id,
        role: "user",
      },
    });
    expect(userMessage?.clientNonce).toBe(`messaging:sendblue:${dmHandle}`);
  });

  it("returns an independent subagent's result to the DM that requested it", async () => {
    const address = uniqueNumber();
    const handle = `helper-dm-${stamp}`;
    await dmAndWaitForReply(address, "summarize the venue notes in the background", handle);
    const identity = await requireIdentity(address);
    const result = await waitForDatabase(async () =>
      prisma.run.findFirst({
        where: {
          botId: identity.botId,
          trigger: "helper_result",
          status: "completed",
          messagingMirroredAt: { not: null },
        },
      }),
    );
    const reply = await prisma.message.findFirstOrThrow({
      where: { runId: result.id, role: "bot" },
    });
    await waitForDatabase(async () =>
      prisma.messagingOutbound.findFirst({
        where: { sourceMessageId: reply.id, identityId: identity.id, kind: "dm", status: "sent" },
      }),
    );
    expect(emulator.sent.some((send) => send.kind === "dm" && send.to === address)).toBe(true);
  });

  it("routes a verified DM to a specialist and lets an operator answer on the original line", async () => {
    const address = uniqueNumber();
    const specialistAddress = uniqueNumber();
    const origin = process.env.WEB_ORIGIN!;
    const email = `routing-caller-${stamp}@example.test`;
    const signedUp = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "dm-routing-test-password",
        name: "Support operator",
      }),
    });
    expect(signedUp.status).toBe(200);
    const cookie = sessionCookieHeader(signedUp);
    async function rpc<T = unknown>(procedure: string, input = {}): Promise<T> {
      const response = await app.request(`/rpc/${procedure}`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      });
      expect(response.status, procedure).toBe(200);
      return ((await response.json()) as { json: T }).json;
    }
    const { userId, spaceId } = await rpc<{ userId: string; spaceId: string }>("me");
    const actor = { userId, spaceId, email, isDeploymentOwner: false };
    const bot = (name: string) =>
      createRepos(prisma).createBot(actor, {
        name,
        description: "",
        instructions: "",
        notifyOnFinish: false,
      });
    const [generalist, specialist, replacement] = await Promise.all([
      bot("Support"),
      bot("Billing specialist"),
      bot("New support agent"),
    ]);
    const bind = (address: string, botId: string) =>
      prisma.messagingIdentity.create({
        data: {
          provider: "sendblue",
          address,
          dmThreadId: dmThreadId(address),
          userId,
          spaceId,
          botId,
        },
      });
    const [original] = await Promise.all([
      bind(address, generalist.id),
      bind(specialistAddress, specialist.id),
    ]);
    const save = (rules: ChannelRoutingRule[], policyId?: string) =>
      rpc<ChannelRoutingPolicy>("messaging/routing/save", {
        policyId,
        rules,
        priority: 0,
        enabled: true,
      });
    const policy = await save([
      { kind: "keyword", keywords: ["invoice"], botId: specialist.id, enabled: true },
    ]);
    const handle = `route-dm-invoice-${stamp}`;
    const text = "Can you help me with this invoice?";
    async function inbound(content: string, handle: string) {
      const received = await app.request(
        emulator.buildInboundRequest({ fromNumber: address, content, handle }),
      );
      expect(received.status).toBe(200);
    }
    await inbound(text, handle);
    const run = await waitForDatabase(() =>
      prisma.run.findFirst({
        where: { spaceId, sourceMessage: { clientNonce: `messaging:sendblue:${handle}` } },
        include: { externalMessage: { include: { externalConversation: true } } },
      }),
    );
    expect(run).toMatchObject({ botId: specialist.id, spaceId, userId });
    expect(run.externalMessage).toMatchObject({
      routingPolicyId: policy.id,
      routingPolicyVersion: 1,
      externalConversation: { botId: original.botId, directIdentityId: original.id },
    });
    const conversationId = run.externalMessage!.externalConversationId;
    expect(
      await externalMessagingRunFromOwner(prisma, {
        externalConversationId: conversationId,
        sourceMessageId: run.sourceMessageId,
        sourceClientNonce: `messaging:sendblue:${handle}`,
        userId,
      }),
    ).toBe(true);
    const outbound = await waitForDatabase(async () => {
      const replies = await prisma.message.findMany({
        where: { runId: run.id, role: "bot" },
        select: { id: true },
      });
      return prisma.messagingOutbound.findFirst({
        where: {
          sourceMessageId: { in: replies.map(({ id }) => id) },
          status: "sent",
          providerHandle: { not: null },
        },
      });
    });
    expect(outbound).toMatchObject({ kind: "dm", identityId: original.id });
    const tracked = (providerEventId: string) =>
      waitForDatabase(() =>
        prisma.externalMessage.findUnique({
          where: {
            externalConversationId_providerEventId: {
              externalConversationId: conversationId,
              providerEventId,
            },
          },
        }),
      );
    const unmatched = `route-dm-missing-${stamp}`;
    await inbound("Where should I go for help?", unmatched);
    const failure = await tracked(unmatched);
    expect(failure).toMatchObject({
      status: "routing_failed",
      runId: null,
      engagementReason: "routing_unmatched",
    });
    expect(await rpc("messaging/routing/failures")).toMatchObject({
      items: [
        expect.objectContaining({ id: failure.id, conversationId, reason: "routing_unmatched" }),
      ],
    });

    const queuedText = "An automatic answer that has not been sent.";
    const queued = async (body: string) => {
      const key = { idempotencyKey: `dm-route-pending:${randomUUID()}` };
      const lane = { identityId: original.id };
      await prisma.$transaction((tx) =>
        delivery.recordIn(tx, lane, [
          {
            ...key,
            ...lane,
            kind: "dm",
            directConversationId: conversationId,
            body,
          },
        ]),
      );
      return () => prisma.messagingOutbound.findUniqueOrThrow({ where: key });
    };
    const waiting = await queued(queuedText);
    expect(await rpc("messaging/conversations/takeover", { conversationId })).toMatchObject({
      status: "human_active",
    });
    expect(await waiting()).toMatchObject({ status: "cancelled", body: "" });
    expect(await rpc("messaging/conversations/list", { conversationId })).toMatchObject({
      conversations: [
        expect.objectContaining({
          canReply: true,
          replyToMessageId: failure.id,
          lastMessagePreview: "Where should I go for help?",
        }),
      ],
    });
    const held = `route-dm-held-${stamp}`;
    await inbound(text, held);
    expect(await tracked(held)).toMatchObject({
      status: "ignored",
      runId: null,
      engagementReason: "human_takeover",
    });
    const reply = "I can review the invoice with you.";
    await rpc("messaging/conversations/reply", {
      conversationId,
      replyToMessageId: failure.id,
      content: reply,
      clientNonce: randomUUID(),
    });
    expect(emulator.sent).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "dm", to: address, body: reply })]),
    );
    expect(
      await rpc("messaging/conversations/release", {
        conversationId,
        summary: "Continue the invoice review.",
      }),
    ).toMatchObject({ status: "bot_active" });
    const releaseRun = await waitForDatabase(() =>
      prisma.run.findFirst({
        where: {
          threadId: run.threadId,
          sourceMessage: { clientNonce: { startsWith: `takeover-release:${conversationId}:` } },
          status: "completed",
        },
      }),
    );
    await vi.waitFor(
      async () => {
        const replies = await prisma.message.findMany({
          where: { runId: releaseRun.id, role: "bot" },
          select: { id: true },
        });
        expect(
          await prisma.messagingOutbound.findFirst({
            where: {
              identityId: original.id,
              sourceMessageId: { in: replies.map(({ id }) => id) },
              providerHandle: { not: null },
            },
          }),
        ).not.toBeNull();
      },
      { timeout: 5_000 },
    );

    const fixed = "Support has received your note.";
    const second = await save(
      [{ kind: "fallback", action: "message", message: fixed, enabled: true }],
      policy.id,
    );
    expect(second.version).toBe(2);
    await inbound(text, handle);
    const fixedHandle = `route-dm-fixed-${stamp}`;
    await inbound("Please check this", fixedHandle);
    expect(await tracked(fixedHandle)).toMatchObject({
      status: "delivered",
      runId: null,
      routingPolicyVersion: 2,
    });
    await vi.waitFor(
      () =>
        expect(emulator.sent).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: "dm", to: address, body: fixed }),
          ]),
        ),
      { timeout: 5_000 },
    );
    expect(await tracked(handle)).toMatchObject({ routingPolicyVersion: 1, runId: run.id });
    await save([{ kind: "fallback", action: "handoff", enabled: true }], policy.id);
    const handoff = `route-dm-handoff-${stamp}`;
    await inbound("A person can help with this?", handoff);
    expect(await tracked(handoff)).toMatchObject({
      status: "ignored",
      runId: null,
      engagementReason: "routing_handoff",
      routingPolicyVersion: 3,
    });
    expect(await rpc("messaging/conversations/list", { conversationId })).toMatchObject({
      conversations: [expect.objectContaining({ takeoverStatus: "waiting_human" })],
    });

    const oldContact = "An answer held before the line was relinked.";
    const relinked = await queued(oldContact);
    await prisma.messagingIdentity.update({
      where: { id: original.id },
      data: { botId: replacement.id },
    });
    await delivery.send([{ identityId: original.id }]);
    expect(await relinked()).toMatchObject({ status: "cancelled", body: "" });
    const sentBodies = emulator.sent.map((item) => item.body);
    expect(sentBodies).not.toContain(queuedText);
    expect(sentBodies).not.toContain(oldContact);
    expect(emulator.sent.some((item) => item.kind === "dm" && item.to === specialistAddress)).toBe(
      false,
    );
  });

  it("audits a signed replay without creating a duplicate message or send", async () => {
    const action = "messaging.webhook.replay_blocked";
    const earlierEvents = await prisma.auditEvent.findMany({
      where: { action },
      select: { id: true },
    });
    const replay = await app.request(
      emulator.buildInboundRequest({
        fromNumber: sender,
        content: "hello there",
        handle: dmHandle,
      }),
    );
    expect(replay.status).toBe(200);
    expect(
      await prisma.auditEvent.findMany({
        where: { action, id: { notIn: earlierEvents.map(({ id }) => id) } },
        select: { scope: true, spaceId: true, actorType: true, outcome: true, metadata: true },
      }),
    ).toEqual([
      {
        scope: "platform",
        spaceId: null,
        actorType: "system",
        outcome: "denied",
        metadata: { provider: "sendblue" },
      },
    ]);

    // Give any erroneous duplicate work a chance to appear.
    await new Promise((resolve) => setTimeout(resolve, 500));

    const identity = await requireIdentity(sender);
    const thread = await prisma.thread.findFirstOrThrow({ where: { botId: identity.botId } });
    const userMessages = await prisma.message.findMany({
      where: { threadId: thread.id, role: "user" },
    });
    expect(userMessages).toHaveLength(1);
    const outbound = await prisma.messagingOutbound.findMany({
      where: { identityId: identity.id, kind: "dm" },
    });
    expect(outbound).toHaveLength(1);
    expect(emulator.sent.filter((send) => send.kind === "dm" && send.to === sender)).toHaveLength(
      1,
    );
  });

  it("audits durable duplicate messages in the original Space across API instances", async () => {
    const fromNumber = uniqueNumber();
    const handle = `replica-dm-${stamp}`;
    const content = "Hello from the delivery replica test";
    const identity = await dmAndWaitForReply(fromNumber, content, handle);
    const thread = await prisma.thread.findFirstOrThrow({ where: { botId: identity.botId } });
    const original = await prisma.message.findUniqueOrThrow({
      where: {
        threadId_clientNonce: { threadId: thread.id, clientNonce: `messaging:sendblue:${handle}` },
      },
    });
    await waitForDatabase(() =>
      prisma.messagingOutbound.findFirst({
        where: { identityId: identity.id, providerHandle: { not: null } },
      }),
    );

    const { createApp } = await import("@ella/api/app");
    const replica = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir: mkdtempSync(path.join(tmpdir(), "ella-messaging-replica-")),
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      messagingOpenSignup: true,
      messaging: new ChatSdkMessagingSurface([createEmulatedSendbluePlatform(emulator)]),
    });
    stopReplica = replica.stop;

    const response = await replica.app.request(
      emulator.buildInboundRequest({ fromNumber, content, handle }),
    );
    expect(response.status).toBe(200);
    expect(
      await prisma.auditEvent.findMany({
        where: { action: "messaging.inbound.replay_blocked", spaceId: identity.spaceId },
        select: { scope: true, actorType: true, outcome: true, metadata: true },
      }),
    ).toEqual([
      {
        scope: "organization",
        actorType: "system",
        outcome: "denied",
        metadata: { provider: "sendblue" },
      },
    ]);
    expect(await prisma.message.count({ where: { threadId: thread.id, role: "user" } })).toBe(1);
    expect(await prisma.run.count({ where: { sourceMessageId: original.id } })).toBe(1);
    expect(
      await prisma.messagingOutbound.count({ where: { identityId: identity.id, kind: "dm" } }),
    ).toBe(1);
  });

  it("scans downloaded attachments and keeps their links out of messages and prompts", async () => {
    const owner = uniqueNumber();
    const identity = await dmAndWaitForReply(owner, "Hello", `media-link-owner-${stamp}`);
    const thread = await prisma.thread.findFirstOrThrow({ where: { botId: identity.botId } });
    const prompts = new Map<string, string>();
    const steering = new Map<string, string>();
    const rejectedCaption = "Please review the rejected photo.";
    const cleanCaption = "Please review the clean photo.";
    let rejectedClaimed = false;
    const finishRejected = deferred();
    await vi.waitFor(async () => {
      expect(
        await prisma.run.count({
          where: { threadId: thread.id, status: { in: [...QUEUE_HOLDING_RUN_STATUSES] } },
        }),
      ).toBe(0);
    });
    const rejectedUrl = "https://cdn.example.test/rejected-attachment.txt";
    const cleanUrl = "https://cdn.example.test/clean-attachment.txt";
    const fetch = globalThis.fetch;
    const media = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === rejectedUrl) return Promise.resolve(new Response("Rejected test file"));
      if (url === cleanUrl) return Promise.resolve(new Response("Clean test file"));
      return fetch(input, init);
    });
    const scripted = ScriptedAgentRuntime.prototype.run;
    const runtime = vi.spyOn(ScriptedAgentRuntime.prototype, "run").mockImplementation(function (
      this: ScriptedAgentRuntime,
      request,
      context,
    ) {
      if (request.threadId !== thread.id || !request.claimSteering) {
        return scripted.call(this, request, context);
      }
      prompts.set(request.runId, request.prompt);
      const claim = request.claimSteering;
      return scripted.call(
        this,
        {
          ...request,
          async claimSteering(seenIds) {
            const messages = await claim(seenIds);
            for (const message of messages) steering.set(message.messageId, message.text);
            if (request.prompt.includes(rejectedCaption)) {
              rejectedClaimed = true;
              await finishRejected.promise;
            }
            return messages;
          },
        },
        context,
      );
    });
    try {
      const receive = async (handle: string, content: string, mediaUrl: string) => {
        const response = await app.request(
          emulator.buildInboundRequest({ fromNumber: owner, content, handle, mediaUrl }),
        );
        expect(response.status).toBe(200);
        const message = await waitForDatabase(async () =>
          prisma.message.findUnique({
            where: {
              threadId_clientNonce: {
                threadId: thread.id,
                clientNonce: `messaging:sendblue:${handle}`,
              },
            },
          }),
        );
        expect(JSON.stringify(message.blocks)).not.toContain(mediaUrl);
        return message;
      };
      const readPrompt = async (messageId: string) => {
        const run = await waitForDatabase(() =>
          prisma.run.findFirst({ where: { sourceMessageId: messageId } }),
        );
        return vi.waitFor(() => {
          const prompt = prompts.get(run.id);
          if (prompt === undefined) throw new Error("Run has not reached the runtime");
          return prompt;
        });
      };
      const rejected = await receive(`media-rejected-${stamp}`, rejectedCaption, rejectedUrl);
      const body = `${rejectedCaption}\n[file: rejected-attachment.txt (unavailable: failed scan)]`;
      expect(rejected.blocks).toEqual([{ kind: "text", text: body }]);
      const firstPrompt = await readPrompt(rejected.id);
      expect(firstPrompt).toContain(body);
      expect(firstPrompt).not.toContain(rejectedUrl);
      await vi.waitFor(() => expect(rejectedClaimed).toBe(true));

      const clean = await receive(`media-clean-${stamp}`, cleanCaption, cleanUrl);
      await waitForDatabase(() =>
        prisma.steeringMessage.findFirst({ where: { messageId: clean.id } }),
      );
      finishRejected.resolve();
      const stored = await prisma.artifact.findMany({
        where: {
          botId: identity.botId,
          name: { in: ["rejected-attachment.txt", "clean-attachment.txt"] },
        },
        select: { id: true, name: true },
      });
      expect(stored).toEqual([{ id: expect.any(String), name: "clean-attachment.txt" }]);
      expect(clean.blocks).toEqual([
        { kind: "text", text: cleanCaption },
        expect.objectContaining({
          kind: "file",
          name: "clean-attachment.txt",
          artifactId: stored[0]?.id,
        }),
      ]);
      const continuationPrompt = await readPrompt(clean.id);
      expect(continuationPrompt).toContain(STEERING_CONTINUATION_PROMPT);
      expect(continuationPrompt).not.toContain(cleanUrl);
      await vi.waitFor(() => {
        expect(steering.get(clean.id)).toContain(cleanCaption);
        expect(steering.get(clean.id)).not.toContain(cleanUrl);
      });
    } finally {
      finishRejected.resolve();
      media.mockRestore();
      runtime.mockRestore();
    }
  });

  it("scans media-only messages before routing them from the original group", async () => {
    const owner = uniqueNumber();
    const identity = await dmAndWaitForReply(owner, "Hello", `group-files-owner-${stamp}`);
    if (!identity.userId) throw new Error("Expected the group's linked user");
    const { spaceId, userId, botId } = identity;
    await createChannelRoutingPolicies(prisma).save(
      { userId, spaceId, email: "group-files@example.test", isDeploymentOwner: false },
      { priority: 0, enabled: true, rules: [{ kind: "default_agent", botId, enabled: true }] },
    );
    const rejectedUrl = "https://cdn.example.test/group-rejected-attachment.txt";
    const cleanUrl = "https://cdn.example.test/group-clean-attachment.txt";
    const fetch = globalThis.fetch;
    const media = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === rejectedUrl) return Promise.resolve(new Response("Rejected test file"));
      if (url === cleanUrl) return Promise.resolve(new Response("Clean test file"));
      return fetch(input, init);
    });
    const prompts = new Map<string, string>();
    const scripted = ScriptedAgentRuntime.prototype.run;
    const runtime = vi.spyOn(ScriptedAgentRuntime.prototype, "run").mockImplementation(function (
      this: ScriptedAgentRuntime,
      request,
      context,
    ) {
      prompts.set(request.runId, request.prompt);
      return scripted.call(this, request, context);
    });
    try {
      const groupId = `group-files-${stamp}`;
      const participants = [owner, emulator.phoneNumber];
      const postGroup = (content: string, handle: string, mediaUrl?: string) =>
        app.request(
          emulator.buildInboundRequest({
            fromNumber: owner,
            groupId,
            participants,
            content,
            handle,
            mediaUrl,
          }),
        );
      expect((await postGroup("Hello", `files-invite-${stamp}`)).status).toBe(200);
      await waitForInviteSent(owner);
      expect(
        (await app.request(emulator.buildInboundRequest({ fromNumber: owner, content: "YES" })))
          .status,
      ).toBe(200);
      await waitForDatabase(async () => {
        const channel = await prisma.messagingChannel.findUnique({
          where: { threadId: groupThreadId(groupId) },
          include: { members: true },
        });
        return channel?.members.some((member) => member.status === "approved") ? channel : null;
      });
      const groupFile = async (handle: string, mediaUrl: string) => {
        expect((await postGroup("", handle, mediaUrl)).status).toBe(200);
        const run = await waitForDatabase(() =>
          prisma.run.findFirst({
            where: {
              spaceId,
              externalMessage: { routingPolicyVersion: 1 },
              sourceMessage: { clientNonce: `messaging:sendblue:${handle}` },
            },
            include: { sourceMessage: { select: { blocks: true } } },
          }),
        );
        await vi.waitFor(() => expect(prompts.get(run.id)).toBeDefined());
        expect(JSON.stringify(run.sourceMessage?.blocks)).not.toContain(mediaUrl);
        expect(prompts.get(run.id)).not.toContain(mediaUrl);
        return run.sourceMessage?.blocks;
      };
      const rejectedGroup = await groupFile(`group-file-rejected-${stamp}`, rejectedUrl);
      expect(rejectedGroup).toEqual([
        expect.objectContaining({
          kind: "channel_message",
          text: "[file: group-rejected-attachment.txt (unavailable: failed scan)]",
        }),
      ]);
      const cleanGroup = await groupFile(`group-file-clean-${stamp}`, cleanUrl);
      expect(cleanGroup).toEqual([
        expect.objectContaining({ kind: "channel_message", text: "" }),
        expect.objectContaining({ kind: "file", name: "group-clean-attachment.txt" }),
      ]);
    } finally {
      media.mockRestore();
      runtime.mockRestore();
    }
  });

  it("answers a text sent while an app turn is working back in the chat it came from", async () => {
    const texter = uniqueNumber();
    await app.request(
      emulator.buildInboundRequest({
        fromNumber: texter,
        content: "hello",
        handle: `journey-busy-hello-${stamp}`,
      }),
    );
    const identity = await waitForDatabase(async () => findIdentity(texter));
    const userId = identity.userId;
    if (!userId) throw new Error("Expected a linked messaging identity");
    const sentReplies = () =>
      prisma.messagingOutbound.count({
        where: { identityId: identity.id, kind: "dm", providerHandle: { not: null } },
      });
    await waitForDatabase(async () => (await sentReplies()) === 1);

    // The owner started a turn in the app; it is still queued when the text arrives.
    const thread = await prisma.thread.findFirstOrThrow({ where: { botId: identity.botId } });
    const task = await prisma.task.create({
      data: {
        spaceId: identity.spaceId,
        botId: identity.botId,
        threadId: thread.id,
        userId,
        prompt: "Plan the offsite",
        status: "queued",
      },
    });
    const appRun = await prisma.run.create({
      data: {
        spaceId: identity.spaceId,
        botId: identity.botId,
        threadId: thread.id,
        taskId: task.id,
        userId,
        status: "queued",
        trigger: "user",
      },
    });

    const histories = new Map<string, string>();
    const scripted = ScriptedAgentRuntime.prototype.run;
    const runtime = vi.spyOn(ScriptedAgentRuntime.prototype, "run").mockImplementation(function (
      this: ScriptedAgentRuntime,
      request,
      context,
    ) {
      histories.set(request.runId, JSON.stringify(request.history));
      return scripted.call(this, request, context);
    });
    try {
      await app.request(
        emulator.buildInboundRequest({
          fromNumber: texter,
          content: "How is it going?",
          handle: `journey-busy-status-${stamp}`,
        }),
      );
      await waitForDatabase(async () => {
        const run = await prisma.run.findUniqueOrThrow({ where: { id: appRun.id } });
        return run.status === "completed";
      });
      // The app turn's reply stays in the app, so the text needs its own reply by text.
      await waitForDatabase(async () => (await sentReplies()) === 2);
    } finally {
      runtime.mockRestore();
    }
    expect(emulator.sent.filter((send) => send.kind === "dm" && send.to === texter)).toHaveLength(
      2,
    );
    // Only the run that answers the text sees it.
    const continuation = await prisma.run.findFirstOrThrow({
      where: { threadId: thread.id, trigger: "messaging", createdAt: { gt: appRun.createdAt } },
    });
    expect(histories.get(appRun.id)).not.toContain("How is it going?");
    expect(histories.get(continuation.id)).toContain("How is it going?");
  });

  it("routes an approved member's group message within its Space and replies in the original group", async () => {
    const ownerAddress = uniqueNumber();
    const peerAddress = uniqueNumber();
    const origin = process.env.WEB_ORIGIN!;
    const email = `group-operator-${stamp}@example.test`;
    const signup = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ email, password: "group-test-password", name: "Group operator" }),
    });
    expect(signup.status).toBe(200);
    const cookie = sessionCookieHeader(signup);
    async function rpc<T = unknown>(procedure: string, input = {}): Promise<T> {
      const response = await app.request(`/rpc/${procedure}`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      });
      expect(response.status, procedure).toBe(200);
      return ((await response.json()) as { json: T }).json;
    }
    const { userId, spaceId } = await rpc<{ userId: string; spaceId: string }>("me");
    const actor = { userId, spaceId, email, isDeploymentOwner: false };
    const bot = (name: string) =>
      createRepos(prisma).createBot(actor, {
        name,
        description: "",
        instructions: "",
        notifyOnFinish: false,
      });
    const [generalist, specialist, peer] = await Promise.all([
      bot("Group assistant"),
      bot("Billing specialist"),
      dmAndWaitForReply(peerAddress, "Hello", `group-route-peer-${stamp}`),
    ]);
    const owner = await prisma.messagingIdentity.create({
      data: {
        provider: "sendblue",
        address: ownerAddress,
        dmThreadId: dmThreadId(ownerAddress),
        userId,
        spaceId,
        botId: generalist.id,
      },
    });
    expect(peer.spaceId).not.toBe(spaceId);
    const groupId = `group-route-${stamp}`;
    const threadId = groupThreadId(groupId);
    const participants = [ownerAddress, peerAddress, emulator.phoneNumber];
    const post = (content: string, handle: string) =>
      app.request(
        emulator.buildInboundRequest({
          fromNumber: ownerAddress,
          groupId,
          participants,
          content,
          handle,
        }),
      );
    expect((await post("Hello everyone", `group-route-discover-${stamp}`)).status).toBe(200);
    const channel = await waitForDatabase(() =>
      prisma.messagingChannel.findUnique({ where: { threadId } }),
    );
    for (const address of [ownerAddress, peerAddress]) {
      await waitForInviteSent(address);
      const approved = await app.request(
        emulator.buildInboundRequest({ fromNumber: address, content: "YES" }),
      );
      expect(approved.status).toBe(200);
      await waitForDatabase(async () => {
        const member = await prisma.messagingChannelMember.findUnique({
          where: { channelId_address: { channelId: channel.id, address } },
        });
        return member?.status === "approved";
      });
    }
    const policy = await rpc<ChannelRoutingPolicy>("messaging/routing/save", {
      priority: 0,
      enabled: true,
      rules: [{ kind: "keyword", keywords: ["invoice"], botId: specialist.id, enabled: true }],
    });
    const handle = `group-route-invoice-${stamp}`;
    const invoice = "Could you review the invoice for this group?";
    expect((await post(invoice, handle)).status).toBe(200);
    const runs = await waitForDatabase(async () => {
      const rows = await prisma.run.findMany({
        where: { sourceMessage: { clientNonce: `messaging:sendblue:${handle}` } },
        include: { externalMessage: { include: { externalConversation: true } } },
      });
      return rows.length >= 2 ? rows : null;
    });
    expect(runs.map(({ spaceId, botId }) => ({ spaceId, botId }))).toEqual(
      expect.arrayContaining([
        { spaceId, botId: specialist.id },
        { spaceId: peer.spaceId, botId: peer.botId },
      ]),
    );
    expect(runs).toHaveLength(2);
    const run = runs.find(({ botId }) => botId === specialist.id)!;
    const membership = await prisma.messagingChannelMember.findUniqueOrThrow({
      where: { channelId_address: { channelId: channel.id, address: ownerAddress } },
    });
    expect(run.externalMessage).toMatchObject({
      content: "",
      routingPolicyId: policy.id,
      routingPolicyVersion: 1,
      externalConversation: { groupMembershipId: membership.id, botId: owner.botId, spaceId },
    });
    const conversationId = run.externalMessage!.externalConversationId;
    const outbound = await waitForDatabase(async () => {
      const replies = await prisma.message.findMany({
        where: { runId: run.id, role: "bot" },
        select: { id: true },
      });
      return prisma.messagingOutbound.findFirst({
        where: {
          sourceMessageId: { in: replies.map(({ id }) => id) },
          status: "sent",
          providerHandle: { not: null },
        },
      });
    });
    expect(outbound).toMatchObject({
      kind: "group",
      identityId: null,
      threadId,
      groupConversationId: conversationId,
    });

    const messageFor = (providerEventId: string) =>
      waitForDatabase(() =>
        prisma.externalMessage.findUnique({
          where: {
            externalConversationId_providerEventId: {
              externalConversationId: conversationId,
              providerEventId,
            },
          },
        }),
      );
    const unmatched = `group-route-unmatched-${stamp}`;
    const unmatchedText = "Where should we start?";
    expect((await post(unmatchedText, unmatched)).status).toBe(200);
    const failed = await messageFor(unmatched);
    expect(failed).toMatchObject({
      status: "routing_failed",
      engagementReason: "routing_unmatched",
      runId: null,
    });
    expect(await rpc("messaging/routing/failures")).toMatchObject({
      items: [expect.objectContaining({ id: failed.id, conversationId })],
    });

    const lane = { identityId: null, threadId } as const;
    const queueReply = async () => {
      const where = { idempotencyKey: `pending-group-reply:${randomUUID()}` };
      await prisma.$transaction((tx) =>
        delivery.recordIn(tx, lane, [
          {
            ...where,
            kind: "group",
            threadId,
            groupConversationId: conversationId,
            body: "An automatic response is pending.",
          },
        ]),
      );
      return () => prisma.messagingOutbound.findUniqueOrThrow({ where });
    };
    const pending = await queueReply();
    expect(await rpc("messaging/conversations/takeover", { conversationId })).toMatchObject({
      status: "human_active",
    });
    expect(await pending()).toMatchObject({ status: "cancelled", body: "" });
    expect(await rpc("messaging/conversations/list", { conversationId })).toMatchObject({
      conversations: [
        expect.objectContaining({
          canReply: true,
          replyToMessageId: failed.id,
          lastMessagePreview: unmatchedText,
        }),
      ],
    });
    const held = `group-route-held-${stamp}`;
    expect((await post(invoice, held)).status).toBe(200);
    expect(await messageFor(held)).toMatchObject({
      status: "ignored",
      engagementReason: "human_takeover",
      runId: null,
    });
    const reply = "I'll review the group's invoice.";
    await rpc("messaging/conversations/reply", {
      conversationId,
      replyToMessageId: failed.id,
      content: reply,
      clientNonce: randomUUID(),
    });
    await vi.waitFor(() => {
      expect(emulator.sent).toContainEqual(
        expect.objectContaining({ kind: "group", groupId, body: reply }),
      );
    });
    expect(await rpc("messaging/conversations/release", { conversationId })).toMatchObject({
      status: "bot_active",
    });
    const revoked = await queueReply();
    await prisma.messagingChannelMember.update({
      where: { id: membership.id },
      data: { status: "left" },
    });
    await vi.waitFor(async () => {
      await delivery.send([lane]);
      expect(await revoked()).toMatchObject({ status: "cancelled", body: "" });
    });
  });

  it("runs the channel loop: discovery, invite, intro, YES, fan-out, attributed post", async () => {
    const stranger = uniqueNumber();
    const groupId = `grp-${stamp}`;
    const threadId = groupThreadId(groupId);

    // 1. Discovery: first group message creates the channel, invites the
    // linked sender, and posts one intro for the unlinked stranger.
    const discovery = await app.request(
      emulator.buildInboundRequest({
        fromNumber: sender,
        content: "hey everyone",
        groupId,
        participants: [sender, stranger, emulator.phoneNumber],
        handle: `grp-discover-${stamp}`,
      }),
    );
    expect(discovery.status).toBe(200);

    await waitForDatabase(async () =>
      Boolean(
        await prisma.messagingOutbound.findFirst({
          where: { threadId, kind: "intro", status: "sent", providerHandle: { not: null } },
        }),
      ),
    );
    const channel = await prisma.messagingChannel.findUniqueOrThrow({ where: { threadId } });
    expect(channel.provider).toBe("sendblue");
    const members = await prisma.messagingChannelMember.findMany({
      where: { channelId: channel.id },
      orderBy: { address: "asc" },
    });
    expect(members).toHaveLength(2);
    const senderMember = members.find((m) => m.address === sender);
    expect(senderMember?.status).toBe("invited");
    expect(senderMember?.identityId).toBeTruthy();
    const strangerMember = members.find((m) => m.address === stranger);
    expect(strangerMember?.identityId).toBeNull();
    // invite DM went out to the sender, intro went to the group, both once
    expect(
      emulator.sent.filter((send) => send.kind === "group" && send.groupId === groupId),
    ).toHaveLength(1);
    // the invited-only sender's message was not fanned out to any bot
    const identity = await requireIdentity(sender);
    const runsBefore = await prisma.run.count({ where: { botId: identity.botId } });

    // 2. The owner approves by text command, sent as plain SMS.
    await waitForInviteSent(sender);
    const yes = await app.request(
      emulator.buildInboundRequest({
        fromNumber: sender,
        content: "YES",
        handle: `grp-yes-${stamp}`,
        service: "SMS",
      }),
    );
    expect(yes.status).toBe(200);
    await waitForDatabase(async () => {
      const member = await prisma.messagingChannelMember.findUnique({
        where: { channelId_address: { channelId: channel.id, address: sender } },
      });
      return member?.status === "approved";
    });

    // 3. The next group message fans out to the approved bot, whose reply
    // is posted back to the group with attribution.
    const second = await app.request(
      emulator.buildInboundRequest({
        fromNumber: sender,
        content: "what do you think?",
        groupId,
        participants: [sender, stranger, emulator.phoneNumber],
        handle: `grp-second-${stamp}`,
      }),
    );
    expect(second.status).toBe(200);

    await waitForDatabase(async () =>
      Boolean(
        await prisma.messagingOutbound.findFirst({
          where: { threadId, kind: "group", status: "sent", providerHandle: { not: null } },
        }),
      ),
    );
    const posts = await prisma.messagingOutbound.findMany({
      where: { threadId, kind: "group", status: "sent" },
    });
    expect(posts).toHaveLength(1);
    // Messaging-provisioned users default to "<Provider> <last4>".
    expect(posts[0]?.body).toMatch(/^Sendblue's agent: /);
    expect(await prisma.run.count({ where: { botId: identity.botId } })).toBeGreaterThan(
      runsBefore,
    );
    await app.request(
      emulator.buildInboundRequest({
        fromNumber: sender,
        content: "summarize the venue notes in the background",
        groupId,
        participants: [sender, stranger, emulator.phoneNumber],
        handle: `grp-helper-${stamp}`,
      }),
    );
    const result = await waitForDatabase(async () =>
      prisma.run.findFirst({
        where: {
          botId: identity.botId,
          trigger: "helper_result",
          status: "completed",
          messagingMirroredAt: { not: null },
        },
      }),
    );
    const reply = await prisma.message.findFirstOrThrow({
      where: { runId: result.id, role: "bot" },
    });
    await waitForDatabase(async () =>
      prisma.messagingOutbound.findFirst({
        where: { sourceMessageId: reply.id, threadId, kind: "group", status: "sent" },
      }),
    );
    expect(
      await prisma.messagingOutbound.count({ where: { sourceMessageId: reply.id, kind: "dm" } }),
    ).toBe(0);
    // A private answer in the helper must also protect later parent replies. The source
    // blocks are sealed in Postgres, so this exercises decoding rather than a JSON filter.
    if (!result.delegatedFromRunId) throw new Error("Helper result has no originating helper");
    const helper = await prisma.run.findUniqueOrThrow({ where: { id: result.delegatedFromRunId } });
    await createThreadMessage(prisma, {
      threadId: helper.threadId,
      botId: helper.botId,
      runId: helper.id,
      role: "bot",
      blocks: [
        {
          kind: "ask",
          text: "Private question",
          status: "answered",
          answer: "Private fixture answer",
        },
      ],
    });
    const privateReply = await createThreadMessage(prisma, {
      threadId: result.threadId,
      botId: result.botId,
      runId: result.id,
      role: "bot",
      blocks: [{ kind: "text", text: "A response influenced by a private answer" }],
    });
    await delivery.deliverRun(result.id);
    expect(
      await prisma.messagingOutbound.count({ where: { sourceMessageId: privateReply.id } }),
    ).toBe(0);
  });

  it("rejects a bad signing secret and records the response in the platform audit", async () => {
    const intruder = uniqueNumber();
    const request = emulator.buildInboundRequest({
      fromNumber: intruder,
      content: "intruder",
    });
    const res = await app.request(request.url, {
      method: "POST",
      headers: { "content-type": "application/json", "sb-signing-secret": "wrong" },
      body: await request.text(),
    });
    expect(res.status).toBe(401);
    expect(await findIdentity(intruder)).toBeNull();
    expect(
      await prisma.auditEvent.findMany({
        where: { action: "messaging.webhook.rejected" },
        select: { scope: true, spaceId: true, actorType: true, outcome: true, metadata: true },
      }),
    ).toEqual([
      {
        scope: "platform",
        spaceId: null,
        actorType: "system",
        outcome: "denied",
        metadata: { provider: "sendblue", status: 401 },
      },
    ]);
  });

  it("declines a channel invite on NO without waking the bot", async () => {
    const owner = uniqueNumber();
    const stranger = uniqueNumber();
    const groupId = `grp-no-${stamp}`;

    const identity = await dmAndWaitForReply(owner, "link me", `no-dm-${stamp}`);
    const runsBefore = await prisma.run.count({ where: { botId: identity.botId } });

    const discovery = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "group hello",
        groupId,
        participants: [owner, stranger, emulator.phoneNumber],
        handle: `no-discover-${stamp}`,
      }),
    );
    expect(discovery.status).toBe(200);
    const channel = await waitForDatabase(async () =>
      prisma.messagingChannel.findUnique({ where: { threadId: groupThreadId(groupId) } }),
    );

    await waitForInviteSent(owner);
    const no = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "NO",
        handle: `no-cmd-${stamp}`,
      }),
    );
    expect(no.status).toBe(200);
    await waitForDatabase(async () => {
      const member = await prisma.messagingChannelMember.findUnique({
        where: { channelId_address: { channelId: channel.id, address: owner } },
      });
      return member?.status === "declined";
    });

    const ignored = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "should not fan out",
        groupId,
        participants: [owner, stranger, emulator.phoneNumber],
        handle: `no-ignored-${stamp}`,
      }),
    );
    expect(ignored.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await prisma.run.count({ where: { botId: identity.botId } })).toBe(runsBefore);
  });

  it("stops the owner's work on a direct STOP and answers an idle one; media and group stops stay messages", async () => {
    const owner = uniqueNumber();
    const groupId = `grp-stop-${stamp}`;
    const note = "Stopped. Anything already done stays done.";
    const text = (content: string, handle: string, extra: Record<string, unknown> = {}) =>
      app.request(emulator.buildInboundRequest({ fromNumber: owner, content, handle, ...extra }));
    const runStatus = async (id: string) =>
      (await prisma.run.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
    const running = () =>
      waitForDatabase(async () =>
        prisma.run.findFirst({ where: { botId: identity.botId, status: "running" } }),
      );
    const confirmations = () =>
      prisma.messagingOutbound.count({ where: { identityId: identity.id, body: note } });
    const notes = async () =>
      (await prisma.message.findMany({ where: { threadId: thread.id, role: "system" } })).filter(
        (message: { blocks: unknown }) => JSON.stringify(message.blocks).includes(note),
      ).length;

    await text("keep working until I stop you", `stop-work-${stamp}`);
    const identity = await waitForDatabase(async () => findIdentity(owner));
    const thread = await prisma.thread.findFirstOrThrow({ where: { botId: identity.botId } });
    const first = await running();

    await text("stop", `stop-group-${stamp}`, {
      groupId,
      participants: [owner, uniqueNumber(), emulator.phoneNumber],
    });
    // A media stop is delivered as a message; serve its file locally so the message settles
    // without resolving a real host, as the download keeps the next command waiting.
    const mediaUrl = "https://cdn.example.test/photo.jpg";
    const fetch = globalThis.fetch;
    const media = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === mediaUrl ? Promise.resolve(new Response("photo")) : fetch(input, init);
    });
    try {
      await text("stop", `stop-media-${stamp}`, { mediaUrl });
      await waitForDatabase(async () =>
        Boolean(
          await prisma.message.findFirst({
            where: { threadId: thread.id, clientNonce: `messaging:sendblue:stop-media-${stamp}` },
          }),
        ),
      );
    } finally {
      media.mockRestore();
    }
    expect(await runStatus(first.id)).toBe("running");

    expect((await text("STOP.", `stop-dm-${stamp}`)).status).toBe(200);
    await waitForDatabase(async () => (await runStatus(first.id)) === "cancelled");
    await waitForDatabase(async () =>
      emulator.sent.some((send) => send.kind === "dm" && send.to === owner && send.body === note),
    );

    const runs = await prisma.run.count({ where: { botId: identity.botId } });
    expect([await confirmations(), await notes()]).toEqual([1, 1]);

    // Nothing running: still the command, answered without a turn.
    await text("stop", `stop-idle-${stamp}`);
    await waitForDatabase(async () =>
      emulator.sent.some(
        (send) => send.kind === "dm" && send.to === owner && send.body === "Nothing is running.",
      ),
    );
    expect(await prisma.run.count({ where: { botId: identity.botId } })).toBe(runs);
    expect([await confirmations(), await notes()]).toEqual([1, 1]);
  });

  it("leaves an approved channel on LEAVE and can rejoin via a later invite", async () => {
    const owner = uniqueNumber();
    const stranger = uniqueNumber();
    const groupId = `grp-leave-${stamp}`;

    await dmAndWaitForReply(owner, "link me again", `leave-dm-${stamp}`);

    const discovery = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "group hello",
        groupId,
        participants: [owner, stranger, emulator.phoneNumber],
        handle: `leave-discover-${stamp}`,
      }),
    );
    expect(discovery.status).toBe(200);
    const channel = await waitForDatabase(async () =>
      prisma.messagingChannel.findUnique({ where: { threadId: groupThreadId(groupId) } }),
    );

    await waitForInviteSent(owner);
    const yes = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "YES",
        handle: `leave-yes-${stamp}`,
      }),
    );
    expect(yes.status).toBe(200);
    await waitForDatabase(async () => {
      const member = await prisma.messagingChannelMember.findUnique({
        where: { channelId_address: { channelId: channel.id, address: owner } },
      });
      return member?.status === "approved";
    });

    const leave = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "LEAVE",
        handle: `leave-cmd-${stamp}`,
      }),
    );
    expect(leave.status).toBe(200);
    await waitForDatabase(async () => {
      const member = await prisma.messagingChannelMember.findUnique({
        where: { channelId_address: { channelId: channel.id, address: owner } },
      });
      return member?.status === "left";
    });

    const rejoin = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "back again",
        groupId,
        participants: [owner, stranger, emulator.phoneNumber],
        handle: `leave-rejoin-${stamp}`,
      }),
    );
    expect(rejoin.status).toBe(200);
    await waitForDatabase(async () => {
      const member = await prisma.messagingChannelMember.findUnique({
        where: { channelId_address: { channelId: channel.id, address: owner } },
      });
      return member?.status === "invited";
    });
  });

  it("answers a group invite by text only right after it", async () => {
    const owner = uniqueNumber();
    const stranger = uniqueNumber();
    const groupId = `grp-answer-${stamp}`;
    await dmAndWaitForReply(owner, "hello", `answer-dm-${stamp}`);
    const discovery = await app.request(
      emulator.buildInboundRequest({
        fromNumber: owner,
        content: "group hello",
        groupId,
        participants: [owner, stranger, emulator.phoneNumber],
        handle: `answer-discover-${stamp}`,
      }),
    );
    expect(discovery.status).toBe(200);
    const channel = await waitForDatabase(async () =>
      prisma.messagingChannel.findUnique({ where: { threadId: groupThreadId(groupId) } }),
    );
    const memberStatus = async () =>
      (
        await prisma.messagingChannelMember.findUnique({
          where: { channelId_address: { channelId: channel.id, address: owner } },
        })
      )?.status;
    await waitForDatabase(async () => (await memberStatus()) === "invited");
    await waitForInviteSent(owner);

    // Once the bot has said something since, a bare YES is a reply to the bot.
    await dmAndWaitForReply(owner, "Should I book the table?", `answer-question-${stamp}`);
    await dmAndWaitForReply(owner, "YES", `answer-yes-${stamp}`);
    expect(await memberStatus()).toBe("invited");
  });

  it("keeps delivery receipts in order and scoped to their provider", async () => {
    const texter = uniqueNumber();
    const handle = `fail-status-dm-${stamp}`;
    const res = await app.request(
      emulator.buildInboundRequest({
        fromNumber: texter,
        content: "please reply",
        handle,
      }),
    );
    expect(res.status).toBe(200);

    const identity = await waitForDatabase(async () => findIdentity(texter));
    const outbound = await waitForDatabase(async () =>
      prisma.messagingOutbound.findFirst({
        where: {
          identityId: identity.id,
          kind: "dm",
          status: "sent",
          providerHandle: { not: null },
        },
      }),
    );
    const receiptHandle = outbound.providerHandle!;
    const otherProvider = await prisma.messagingOutbound.create({
      data: {
        idempotencyKey: `telegram:status-fixture:${stamp}`,
        kind: "group",
        threadId: `telegram:status-fixture-${stamp}`,
        body: "From another provider",
        status: "sent",
        providerHandle: receiptHandle,
      },
    });
    const statusOf = async (id: string) =>
      (await prisma.messagingOutbound.findUniqueOrThrow({ where: { id } })).status;
    async function receipt(status: string) {
      const response = await app.request(
        emulator.buildStatusRequest({ handle: receiptHandle, status }),
      );
      expect(response.status).toBe(200);
    }

    await receipt("ERROR");
    expect(await statusOf(outbound.id)).toBe("failed");
    expect(await statusOf(otherProvider.id)).toBe("sent");

    await receipt("SENT");
    expect(await statusOf(outbound.id)).toBe("failed");

    await receipt("READ");
    const delivered = await prisma.messagingOutbound.findUniqueOrThrow({
      where: { id: outbound.id },
    });
    expect(delivered.status).toBe("sent");
    expect(delivered.deliveredAt).toBeInstanceOf(Date);
    await receipt("DELIVERED");
    await receipt("ERROR");
    await receipt("SENT");
    expect(
      await prisma.messagingOutbound.findUniqueOrThrow({ where: { id: outbound.id } }),
    ).toMatchObject({
      status: "sent",
      deliveredAt: delivered.deliveredAt,
    });
    expect(await statusOf(otherProvider.id)).toBe("sent");
  });

  it("restricts delivery status and retries to the owning Space and role", async () => {
    const origin = process.env.WEB_ORIGIN!;
    const request = (cookie: string, procedure: string, input = {}, spaceId?: string) =>
      app.request(`/rpc/${procedure}`, {
        method: "POST",
        headers: {
          origin,
          cookie,
          "content-type": "application/json",
          ...(spaceId ? { "x-ella-space-id": spaceId } : {}),
        },
        body: JSON.stringify({ json: input }),
      });
    const groupThread = groupThreadId(`unconfirmed-${stamp}`);
    const channel = await prisma.messagingChannel.create({
      data: { provider: "sendblue", threadId: groupThread },
    });
    async function seed(label: string) {
      const signedUp = await app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          name: label,
          email: `unconfirmed-${label}-${stamp}@example.test`,
          password: "unconfirmed-test-password",
        }),
      });
      expect(signedUp.status).toBe(200);
      const cookie = sessionCookieHeader(signedUp);
      const account = await request(cookie, "me");
      expect(account.status).toBe(200);
      const { json } = (await account.json()) as { json: { spaceId: string; userId: string } };
      const created = await request(cookie, "bots/create", {
        name: "Support bot",
        title: "",
        description: "",
        instructions: "",
        notifyOnFinish: false,
      });
      expect(created.status).toBe(200);
      const { json: bot } = (await created.json()) as { json: { id: string } };
      const thread = await prisma.thread.findUniqueOrThrow({ where: { botId: bot.id } });
      const source = await createThreadMessage(prisma, {
        threadId: thread.id,
        botId: bot.id,
        role: "bot",
        blocks: [{ kind: "text", text: "Example reply" }],
      });
      const outbound = await prisma.messagingOutbound.create({
        data: {
          idempotencyKey: `workbench:${source.id}`,
          threadId: groupThread,
          sourceMessageId: source.id,
          kind: "group",
          status: "unknown",
          body: "Example reply",
        },
      });
      const membership = await prisma.messagingChannelMember.create({
        data: { channelId: channel.id, address: uniqueNumber(), status: "left" },
      });
      const conversation = await prisma.externalConversation.create({
        data: {
          provider: "sendblue",
          workspaceId: json.spaceId,
          externalKey: `group:${membership.id}`,
          conversationId: groupThread,
          groupMembershipId: membership.id,
          spaceId: json.spaceId,
          userId: json.userId,
          botId: bot.id,
        },
      });
      const pruned = await prisma.messagingOutbound.create({
        data: {
          idempotencyKey: `workbench:pruned:${conversation.id}`,
          threadId: groupThread,
          groupConversationId: conversation.id,
          sourceMessageId: randomUUID(),
          kind: "group",
          status: "unknown",
          body: "Example reply whose source was pruned",
        },
      });
      await prisma.messagingOutbound.create({
        data: {
          idempotencyKey: `workbench:other-room:${conversation.id}`,
          threadId: groupThreadId(`different-room-${stamp}`),
          groupConversationId: conversation.id,
          sourceMessageId: source.id,
          kind: "group",
          status: "unknown",
          body: "Example reply from another room",
        },
      });
      return { cookie, ...json, outbound, pruned };
    }

    const first = await seed("first");
    const second = await seed("second");
    const response = await request(first.cookie, "messaging/deliveries/list");
    expect(response.status).toBe(200);
    const firstResult = (await response.json()) as { json: { unconfirmed: unknown[] } };
    expect(firstResult.json.unconfirmed).toHaveLength(2);
    expect(firstResult).toEqual({
      json: {
        failed: [],
        unconfirmed: expect.arrayContaining([
          {
            id: first.outbound.id,
            kind: "group",
            updatedAt: first.outbound.updatedAt.toISOString(),
          },
          {
            id: first.pruned.id,
            kind: "group",
            updatedAt: first.pruned.updatedAt.toISOString(),
          },
        ]),
      },
    });
    const other = await request(second.cookie, "messaging/deliveries/list");
    expect(other.status).toBe(200);
    const own = (await other.json()) as { json: { unconfirmed: Array<{ id: string }> } };
    expect(own.json.unconfirmed.map(({ id }) => id).sort()).toEqual(
      [second.outbound.id, second.pruned.id].sort(),
    );
    const outside = await request(first.cookie, "messaging/deliveries/list", {}, second.spaceId);
    expect(outside.status).toBe(401);

    const { organizationId } = await prisma.space.findUniqueOrThrow({
      where: { id: first.spaceId },
    });
    await prisma.member.create({
      data: {
        id: `workbench-guest-${stamp}`,
        organizationId,
        userId: second.userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    await prisma.spaceMember.update({
      where: { spaceId_userId: { spaceId: first.spaceId, userId: second.userId } },
      data: { role: "guest" },
    });
    const guest = await request(second.cookie, "messaging/deliveries/list", {}, first.spaceId);
    expect(guest.status).toBe(403);
    const anotherSpace = await request(first.cookie, "messaging/deliveries/resend", {
      id: second.pruned.id,
    });
    expect(anotherSpace.status).toBe(404);
    const retryInFirstSpace = (cookie: string, id = first.pruned.id) =>
      request(cookie, "messaging/deliveries/resend", { id }, first.spaceId);
    expect((await retryInFirstSpace(second.cookie)).status).toBe(403);
    await prisma.spaceMember.update({
      where: { spaceId_userId: { spaceId: first.spaceId, userId: second.userId } },
      data: { role: "member" },
    });
    expect(
      (await request(second.cookie, "messaging/deliveries/list", {}, first.spaceId)).status,
    ).toBe(200);
    expect((await retryInFirstSpace(second.cookie)).status).toBe(403);
    expect((await retryInFirstSpace(first.cookie)).status).toBe(200);
    expect(
      await prisma.messagingOutbound.findUniqueOrThrow({ where: { id: first.pruned.id } }),
    ).toMatchObject({ status: "unknown", providerHandle: null });

    await prisma.messagingOutbound.update({
      where: { id: first.outbound.id },
      data: { status: "failed", failureCode: "retry_exhausted" },
    });
    for (const [cookie, canRetry] of [
      [first.cookie, true],
      [second.cookie, false],
    ] as const) {
      const result = await request(cookie, "messaging/deliveries/list", {}, first.spaceId);
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({
        json: { failed: [{ id: first.outbound.id, failureCode: "retry_exhausted", canRetry }] },
      });
    }
    expect((await retryInFirstSpace(second.cookie, first.outbound.id)).status).toBe(403);
    const retries = await Promise.all([
      retryInFirstSpace(first.cookie, first.outbound.id),
      retryInFirstSpace(first.cookie, first.outbound.id),
    ]);
    expect(retries.map(({ status }) => status)).toEqual([200, 200]);
    const retried = await waitForDatabase(() =>
      prisma.messagingOutbound.findFirst({
        where: { id: first.outbound.id, status: "sent", providerHandle: { not: null } },
      }),
    );
    expect(retried.idempotencyKey).toBe(first.outbound.idempotencyKey);
    expect(
      await prisma.auditEvent.findMany({
        where: { action: "messaging.delivery.resend", targetId: first.outbound.id },
        select: { actorId: true, spaceId: true },
      }),
    ).toEqual([{ actorId: first.userId, spaceId: first.spaceId }]);
  });

  it("still accepts sendblue inbound on the legacy phone webhook path", async () => {
    const texter = uniqueNumber();
    const source = emulator.buildInboundRequest({
      fromNumber: texter,
      content: "legacy path",
      handle: `legacy-dm-${stamp}`,
    });
    const res = await app.request("https://ella.test/api/v1/phone/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sb-signing-secret": emulator.signingSecret,
      },
      body: await source.text(),
    });
    expect(res.status).toBe(200);
    // Provisioning proves the legacy route reached the sendblue platform.
    await waitForDatabase(async () => findIdentity(texter));
  });

  it("ignores a nested vendor envelope that is not a flat inbound message", async () => {
    const stranger = uniqueNumber();
    // A mistaken parser that unwraps `data` would treat this as a message and
    // provision. The SendBlue inbound shape is flat; nested envelopes are ignored.
    const res = await app.request("https://ella.test/api/v1/phone/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sb-signing-secret": emulator.signingSecret,
      },
      body: JSON.stringify({
        data: {
          content: "should not provision",
          is_outbound: false,
          status: "RECEIVED",
          service: "iMessage",
          message_handle: `envelope-trap-${stamp}`,
          from_number: stranger,
          to_number: emulator.phoneNumber,
          sendblue_number: emulator.phoneNumber,
          participants: [stranger, emulator.phoneNumber],
        },
      }),
    });
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await findIdentity(stranger)).toBeNull();
  });

  // Runs last: it unlinks the first journey's identity to free its bot.
  it("links a new address to an existing account via a web-issued code", async () => {
    const owner = await requireIdentity(sender);
    if (!owner.userId) throw new Error("Expected a linked messaging identity");
    // Unlink (as the web UI would) so the bot is free to link again.
    await prisma.messagingIdentity.delete({ where: { id: owner.id } });
    const issued = await issueMessagingLinkCode(prisma, {
      userId: owner.userId,
      spaceId: owner.spaceId,
      botId: owner.botId,
    });
    const newAddress = uniqueNumber();
    const response = await app.request(
      emulator.buildInboundRequest({
        fromNumber: newAddress,
        content: formatMessagingLinkCode(issued.code),
      }),
    );
    expect(response.status).toBe(200);
    const linked = await waitForDatabase(() => findIdentity(newAddress));
    expect(linked.userId).toBe(owner.userId);
    expect(linked.botId).toBe(owner.botId);
    // The confirmation DM drains through the vendor to the new address.
    await waitForDatabase(async () =>
      emulator.sent.find(
        (message) => message.to === newAddress && message.body.startsWith("Linked"),
      ),
    );
    // The code is single-use: a replay never binds another address to the
    // issuer's account. (This suite runs the open line, so the replayer
    // auto-provisions a fresh account of their own instead.)
    const replayAddress = uniqueNumber();
    const replay = await app.request(
      emulator.buildInboundRequest({
        fromNumber: replayAddress,
        content: formatMessagingLinkCode(issued.code),
      }),
    );
    expect(replay.status).toBe(200);
    const replayIdentity = await waitForDatabase(() => findIdentity(replayAddress));
    expect(replayIdentity.userId).not.toBe(owner.userId);
    expect(replayIdentity.botId).not.toBe(owner.botId);
  });
});

async function waitForDatabase<T>(pred: () => Promise<T | false | null | undefined>): Promise<T> {
  return vi.waitFor(
    async () => {
      const value = await pred();
      if (value) return value as T;
      throw new Error("timeout waiting for database state");
    },
    { timeout: 15_000, interval: 25 },
  );
}

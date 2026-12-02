import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedAgentRuntime } from "@ella/adapters";
import type { ChannelRoutingPolicy, ChannelRoutingRule } from "@ella/contracts";
import { deferred } from "@ella/core/test-async";
import { describe, expect, it, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

const origin = "http://127.0.0.1:5173";
const widgetOrigin = "https://support.example.test";

describe.skipIf(process.env.VERIFY_DATABASE !== "1")("widget routing (PostgreSQL)", () => {
  it("routes by connection and version, records failures, and stops routed work for a person", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "ella-widget-routing-"));
    const { createApp } = await import("@ella/api/app");
    const { app, prisma, stop } = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      encryptionKey: "widget-routing-test-encryption-key",
      dataDir,
      webOrigin: origin,
      authUrl: origin,
      signupsEnabled: "true",
      agentRuntime: "scripted",
      defaultProvider: "scripted",
      defaultModel: "scripted",
      sandboxProvider: "fake",
      wakeupDriver: "memory",
    });
    const db = asSystem(prisma);
    const heldQuestion = "Please arrange a special return.";
    const started = deferred<string>();
    const finish = deferred();
    const released = deferred();
    const run = ScriptedAgentRuntime.prototype.run;
    const runtime = vi
      .spyOn(ScriptedAgentRuntime.prototype, "run")
      .mockImplementation(async function* (this: ScriptedAgentRuntime, request, context) {
        if (!request.prompt.includes(heldQuestion)) {
          yield* run.call(this, request, context);
          return;
        }
        started.resolve(request.runId);
        await finish.promise;
        try {
          yield { type: "done", text: "A late reply from the routed agent." };
        } finally {
          released.resolve();
        }
      });
    try {
      const signup = await app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          email: `widget-routing-${randomUUID()}@example.test`,
          name: "Support owner",
          password: "widget-routing-test-password",
        }),
      });
      expect(signup.status).toBe(200);
      const cookie = sessionCookieHeader(signup);
      async function rpc<T>(procedure: string, input: unknown): Promise<T> {
        const response = await app.request(`/rpc/${procedure}`, {
          method: "POST",
          headers: { origin, cookie, "content-type": "application/json" },
          body: JSON.stringify({ json: input }),
        });
        expect(response.status, procedure).toBe(200);
        return ((await response.json()) as { json: T }).json;
      }
      const { userId, spaceId } = await rpc<{ userId: string; spaceId: string }>("me", {});
      const createBot = (name: string) =>
        rpc<{ id: string }>("bots/create", {
          name,
          title: "",
          description: "",
          instructions: "",
          notifyOnFinish: false,
        });
      const [{ id: defaultBot }, { id: returnsBot }, { id: wrongBot }] = await Promise.all([
        createBot("Support"),
        createBot("Returns"),
        createBot("Other line"),
      ]);
      const openWidget = async (botId: string) => {
        const { connectionId } = await rpc<{ connectionId: string }>(
          "messaging/installations/widget/set",
          { botId, origins: [widgetOrigin] },
        );
        const path = `/api/v1/messaging/widget/${connectionId}`;
        const session = await app.request(`${path}/session`, {
          method: "POST",
          headers: { origin: widgetOrigin },
        });
        expect(session.status).toBe(200);
        const { token } = (await session.json()) as { token: string };
        const headers = { origin: widgetOrigin, authorization: `Bearer ${token}` };
        return {
          connectionId,
          post: async (content: string, clientNonce = randomUUID()) => {
            const response = await app.request(`${path}/messages`, {
              method: "POST",
              headers: { ...headers, "content-type": "application/json" },
              body: JSON.stringify({ clientNonce, content }),
            });
            expect(response.status).toBe(200);
            return response.json();
          },
          read: async () => {
            const response = await app.request(`${path}/messages`, { headers });
            expect(response.status).toBe(200);
            return response.json();
          },
        };
      };
      const widget = await openWidget(defaultBot);
      const other = await openWidget(wrongBot);
      const tracked = (providerEventId: string) =>
        db.externalMessage.findFirstOrThrow({
          where: { providerEventId, externalConversation: { spaceId } },
          include: { run: true, threadMessage: true },
        });
      const { organizationId } = await db.space.findUniqueOrThrow({ where: { id: spaceId } });
      const organizationMember = { organizationId_userId: { organizationId, userId } };
      const spaceMember = { spaceId_userId: { spaceId, userId } };
      const ownerRoles = await Promise.all([
        db.member.findUniqueOrThrow({ where: organizationMember }),
        db.spaceMember.findUniqueOrThrow({ where: spaceMember }),
      ]);
      try {
        await db.member.update({ where: organizationMember, data: { role: "member" } });
        await db.spaceMember.update({ where: spaceMember, data: { role: "guest" } });
        const revoked = randomUUID();
        await other.post("Please check this order.", revoked);
        expect(await tracked(revoked)).toMatchObject({
          status: "routing_failed",
          engagementReason: "routing_unavailable",
          runId: null,
        });
      } finally {
        await db.spaceMember.update({ where: spaceMember, data: { role: ownerRoles[1].role } });
        await db.member.update({ where: organizationMember, data: { role: ownerRoles[0].role } });
      }
      const savePolicy = (
        connectionId: string,
        priority: number,
        rules: ChannelRoutingRule[],
        policyId?: string,
      ) =>
        rpc<ChannelRoutingPolicy>("messaging/routing/save", {
          policyId,
          connectionId,
          priority,
          enabled: true,
          rules,
        });
      await savePolicy(other.connectionId, 0, [
        { kind: "fixed_agent", botId: wrongBot, enabled: true },
      ]);
      const policy = await savePolicy(widget.connectionId, 10, [
        { kind: "keyword", keywords: ["return"], botId: returnsBot, enabled: true },
        { kind: "default_agent", botId: defaultBot, enabled: true },
      ]);
      // A stale rule encoding is skipped, leaving the next valid policy in order.
      await db.channelRoutingPolicy.create({
        data: {
          spaceId,
          connectionId: widget.connectionId,
          priority: 1,
          rules: [{ kind: "keyword" }],
        },
      });

      const first = randomUUID();
      const question = "Can I return this?";
      expect(await widget.post(question, first)).toMatchObject({ duplicate: false });
      const routed = await tracked(first);
      expect(routed.run).toMatchObject({ botId: returnsBot, userId, spaceId });
      expect(routed.threadMessage?.authorUserId).toBeNull();
      expect(routed).toMatchObject({
        routingPolicyId: policy.id,
        routingPolicyVersion: 1,
      });
      await vi.waitFor(async () => {
        expect(await widget.read()).toMatchObject({
          replies: expect.arrayContaining([expect.objectContaining({ role: "bot" })]),
        });
      });
      expect(
        await db.message.findFirst({
          where: { threadId: routed.threadMessage!.threadId, role: "bot", botId: returnsBot },
        }),
      ).not.toBeNull();

      const revised = await savePolicy(
        widget.connectionId,
        10,
        [{ kind: "default_agent", botId: defaultBot, enabled: true }],
        policy.id,
      );
      expect(revised.version).toBe(2);
      expect(await widget.post(question, first)).toMatchObject({ duplicate: true });
      expect(await tracked(first)).toMatchObject({
        routingPolicyId: policy.id,
        routingPolicyVersion: 1,
        runId: routed.runId,
      });
      const second = randomUUID();
      await widget.post("Please check the order.", second);
      expect(await tracked(second)).toMatchObject({
        routingPolicyId: policy.id,
        routingPolicyVersion: 2,
        run: { botId: defaultBot },
      });

      await savePolicy(
        widget.connectionId,
        10,
        [{ kind: "keyword", keywords: ["return"], botId: returnsBot, enabled: true }],
        policy.id,
      );
      const unmatched = randomUUID();
      await widget.post("Opening times?", unmatched);
      const failed = await tracked(unmatched);
      expect(failed).toMatchObject({
        status: "routing_failed",
        engagementReason: "routing_unmatched",
        runId: null,
      });
      const audit = await rpc<{ events: unknown[] }>("audit/events", {
        action: "messaging.routing.failed",
        spaceId,
      });
      expect(audit.events).toContainEqual(
        expect.objectContaining({
          targetId: failed.id,
          outcome: "failure",
          metadata: expect.objectContaining({ reason: "routing_unmatched" }),
        }),
      );
      const queue = await rpc<{ items: unknown[]; nextCursor: string | null }>(
        "messaging/routing/failures",
        { limit: 1 },
      );
      expect(queue).toMatchObject({
        items: [
          {
            id: failed.id,
            conversationId: failed.externalConversationId,
            provider: "web_widget",
            reason: "routing_unmatched",
            policyVersion: null,
          },
        ],
        nextCursor: failed.id,
      });
      expect(JSON.stringify(queue)).not.toContain("Opening times?");
      const older = await rpc<{ items: unknown[]; nextCursor: string | null }>(
        "messaging/routing/failures",
        { cursor: queue.nextCursor, limit: 1 },
      );
      expect(older.items).toHaveLength(1);
      expect(older.items[0]).toMatchObject({ reason: "routing_unavailable" });
      expect(older.nextCursor).toBeNull();

      await savePolicy(
        widget.connectionId,
        10,
        [
          {
            kind: "fallback",
            action: "message",
            message: "Please try again tomorrow.",
            enabled: true,
          },
        ],
        policy.id,
      );
      const fallback = randomUUID();
      await widget.post("Are you open?", fallback);
      const defaultReply = await tracked(fallback);
      expect(defaultReply).toMatchObject({
        routingPolicyVersion: 4,
        engagementReason: "routing_reply",
        runId: null,
      });
      expect(await widget.post("Are you open?", fallback)).toMatchObject({ duplicate: true });
      await expect(widget.read()).resolves.toMatchObject({
        replies: expect.arrayContaining([
          expect.objectContaining({ role: "bot", text: "Please try again tomorrow." }),
        ]),
      });
      expect(
        await db.externalMessage.count({
          where: {
            externalConversationId: failed.externalConversationId,
            providerEventId: `widget-routing:${defaultReply.id}`,
          },
        }),
      ).toBe(1);

      await savePolicy(
        widget.connectionId,
        10,
        [{ kind: "fallback", action: "handoff", enabled: true }],
        policy.id,
      );
      const handoff = randomUUID();
      await widget.post("Could a person help?", handoff);
      expect(await tracked(handoff)).toMatchObject({
        routingPolicyVersion: 5,
        engagementReason: "routing_handoff",
        runId: null,
      });
      const conversationId = failed.externalConversationId;
      const conversation = () =>
        db.externalConversation.findUniqueOrThrow({ where: { id: conversationId } });
      await expect(conversation()).resolves.toMatchObject({ takeoverStatus: "waiting_human" });

      await savePolicy(
        widget.connectionId,
        10,
        [{ kind: "takeover_state", statuses: ["waiting_human"], botId: returnsBot, enabled: true }],
        policy.id,
      );
      await db.bot.update({ where: { id: returnsBot }, data: { archivedAt: new Date() } });
      const unavailable = randomUUID();
      await widget.post(heldQuestion, unavailable);
      expect(await tracked(unavailable)).toMatchObject({
        status: "routing_failed",
        engagementReason: "routing_unavailable",
        routingPolicyId: policy.id,
        routingPolicyVersion: 6,
        runId: null,
      });
      await db.bot.update({ where: { id: returnsBot }, data: { archivedAt: null } });
      const rerouted = randomUUID();
      await widget.post(heldQuestion, rerouted);
      const routedRun = await tracked(rerouted);
      expect(routedRun).toMatchObject({ run: { botId: returnsBot }, routingPolicyVersion: 6 });
      expect(await started.promise).toBe(routedRun.runId);
      await rpc("messaging/conversations/takeover", { conversationId });
      finish.resolve();
      await released.promise;
      await expect(
        db.run.findUniqueOrThrow({ where: { id: routedRun.runId! } }),
      ).resolves.toMatchObject({ status: "cancelled" });
      const duringTakeover = randomUUID();
      await widget.post(heldQuestion, duringTakeover);
      expect(await tracked(duringTakeover)).toMatchObject({
        engagementReason: "human_takeover",
        runId: null,
      });
      expect(JSON.stringify(await widget.read())).not.toContain(
        "A late reply from the routed agent.",
      );
    } finally {
      finish.resolve();
      runtime.mockRestore();
      await stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

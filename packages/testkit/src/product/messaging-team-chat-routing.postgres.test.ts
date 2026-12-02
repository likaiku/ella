import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryRealtimeFanout, MessagingTeamChatEmulator } from "@ella/adapters";
import type { ChannelRoutingPolicy, ChannelRoutingRule } from "@ella/contracts";
import { createRepos } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

const origin = "http://127.0.0.1:5173";

describe.skipIf(process.env.VERIFY_DATABASE !== "1")(
  "team chat channel routing (PostgreSQL)",
  () => {
    it("uses the published agent in the original channel thread and keeps the first decision on replay", async () => {
      const dataDir = await mkdtemp(join(tmpdir(), "ella-team-routing-"));
      const { createApp } = await import("@ella/api/app");
      const defaultBotId = randomUUID();
      const emulator = new MessagingTeamChatEmulator({ provider: "slack" });
      const realtime = new InMemoryRealtimeFanout();
      const publish = vi.spyOn(realtime, "publish");
      const { app, prisma, stop } = await createApp({
        databaseUrl: process.env.DATABASE_URL!,
        dataDir,
        encryptionKey: "fake-team-routing-encryption-key",
        webOrigin: origin,
        authUrl: origin,
        signupsEnabled: "true",
        agentRuntime: "scripted",
        defaultProvider: "scripted",
        defaultModel: "scripted",
        sandboxProvider: "fake",
        wakeupDriver: "graphile",
        messaging: emulator,
        realtime,
        teamChatBotId: defaultBotId,
      });
      const db = asSystem(prisma);
      try {
        async function signUpOwner() {
          const signup = await app.request("/api/auth/sign-up/email", {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({
              email: `team-routing-${randomUUID()}@example.test`,
              name: "Support owner",
              password: "fake-team-routing-password",
            }),
          });
          expect(signup.status).toBe(200);
          return sessionCookieHeader(signup);
        }
        const cookie = await signUpOwner();
        async function rpc<T>(procedure: string, input: unknown, session = cookie): Promise<T> {
          const response = await app.request(`/rpc/${procedure}`, {
            method: "POST",
            headers: { origin, cookie: session, "content-type": "application/json" },
            body: JSON.stringify({ json: input }),
          });
          expect(response.status, procedure).toBe(200);
          return ((await response.json()) as { json: T }).json;
        }
        const { userId, spaceId } = await rpc<{ userId: string; spaceId: string }>("me", {});
        await createRepos(db).createBot(
          { spaceId, userId, email: "support@example.test", isDeploymentOwner: false },
          {
            id: defaultBotId,
            name: "Support",
            description: "",
            instructions: "",
            notifyOnFinish: false,
          },
        );
        const { id: specialistId } = await rpc<{ id: string }>("bots/create", {
          name: "Billing support",
          title: "",
          description: "",
          instructions: "",
          notifyOnFinish: false,
        });
        const save = (rules: ChannelRoutingRule[], policyId?: string) =>
          rpc<ChannelRoutingPolicy>("messaging/routing/save", {
            policyId,
            priority: 0,
            enabled: true,
            rules,
          });
        const first = await save([
          { kind: "keyword", keywords: ["invoice"], botId: specialistId, enabled: true },
        ]);
        const inbound = {
          workspaceId: `workspace-${randomUUID()}`,
          threadId: "slack:C-SUPPORT",
          conversationKey: "C-SUPPORT",
          channelName: "support",
          replyThreadId: "1700000000.000100",
          kind: "mention" as const,
          content: "Can you help me with this invoice?",
        };
        const tracked = (providerEventId: string) =>
          db.externalMessage.findFirstOrThrow({
            where: { providerEventId, externalConversation: { spaceId } },
            include: { run: true, externalConversation: true },
          });
        const event = await emulator.emitInbound(inbound);
        const routed = await tracked(event.handle);
        expect(routed.run).toMatchObject({ botId: specialistId, userId, spaceId });
        expect(routed).toMatchObject({
          routingPolicyId: first.id,
          routingPolicyVersion: 1,
          externalConversation: { botId: defaultBotId },
        });
        await vi.waitFor(
          () => {
            expect(emulator.sent).toHaveLength(1);
            expect(emulator.sent[0]).toMatchObject({
              threadId: `${inbound.threadId}:${inbound.replyThreadId}`,
            });
          },
          { timeout: 5_000 },
        );

        const unmatched = await emulator.emitInbound({ ...inbound, content: "Who can help?" });
        const failed = await tracked(unmatched.handle);
        expect(failed).toMatchObject({
          status: "routing_failed",
          engagementReason: "routing_unmatched",
          runId: null,
        });
        expect(await rpc("messaging/routing/failures", {})).toMatchObject({
          items: [
            {
              id: failed.id,
              conversationId: failed.externalConversationId,
              reason: "routing_unmatched",
            },
          ],
        });

        await db.bot.update({ where: { id: specialistId }, data: { archivedAt: new Date() } });
        const retired = await emulator.emitInbound(inbound);
        expect(await tracked(retired.handle)).toMatchObject({
          status: "routing_failed",
          engagementReason: "routing_unavailable",
          routingPolicyId: first.id,
          routingPolicyVersion: 1,
          runId: null,
        });

        expect(
          await save([{ kind: "default_agent", botId: defaultBotId, enabled: true }], first.id),
        ).toMatchObject({ version: 2 });
        publish.mockClear();
        await emulator.emitInbound({ ...inbound, handle: event.handle });
        await vi.waitFor(() =>
          expect(publish).toHaveBeenCalledWith(
            `space-changes:${spaceId}`,
            "messagingConversations",
          ),
        );
        const auditFilter = { action: "messaging.inbound.replay_blocked", spaceId };
        const { events } = await rpc<{ events: unknown[] }>("audit/events", auditFilter);
        expect(events).toEqual([
          expect.objectContaining({
            ...auditFilter,
            outcome: "denied",
            metadata: { provider: "slack" },
          }),
        ]);
        const outsider = await signUpOwner();
        expect(await rpc("audit/events", auditFilter, outsider)).toMatchObject({ events: [] });
        expect(await tracked(event.handle)).toMatchObject({
          routingPolicyId: first.id,
          routingPolicyVersion: 1,
          runId: routed.runId,
        });
        expect(emulator.sent).toHaveLength(1);
        const next = await emulator.emitInbound(inbound);
        expect(await tracked(next.handle)).toMatchObject({
          routingPolicyId: first.id,
          routingPolicyVersion: 2,
          run: { botId: defaultBotId },
        });

        const acknowledgement = "A person from support will review this message.";
        await save(
          [{ kind: "fallback", action: "message", message: acknowledgement, enabled: true }],
          first.id,
        );
        const fixed = await emulator.emitInbound(inbound);
        expect(await tracked(fixed.handle)).toMatchObject({
          status: "delivered",
          engagementReason: "routing_reply",
          runId: null,
          routingPolicyVersion: 3,
        });
        await emulator.emitInbound({ ...inbound, handle: fixed.handle });
        expect(emulator.sent.filter(({ body }) => body === acknowledgement)).toEqual([
          expect.objectContaining({ threadId: `${inbound.threadId}:${inbound.replyThreadId}` }),
        ]);

        await save([{ kind: "fallback", action: "handoff", enabled: true }], first.id);
        const handoff = await emulator.emitInbound(inbound);
        expect(await tracked(handoff.handle)).toMatchObject({
          status: "ignored",
          engagementReason: "routing_handoff",
          runId: null,
          routingPolicyVersion: 4,
          externalConversation: { takeoverStatus: "waiting_human" },
        });
      } finally {
        await stop();
        await rm(dataDir, { recursive: true, force: true });
      }
    });
  },
);

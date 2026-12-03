import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ScriptedAgentRuntime } from "@ella/adapters";
import { deferred } from "@ella/core/test-async";
import { createPool } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

const origin = "http://127.0.0.1:5173";
const widgetOrigin = "https://help.example.test";

describe.skipIf(process.env.VERIFY_DATABASE !== "1")(
  "widget conversation takeover (PostgreSQL)",
  () => {
    it("checks permission under the takeover lock and delivers an operator reply once", async () => {
      const dataDir = await mkdtemp(path.join(tmpdir(), "ella-takeover-fixture-"));
      const { createApp } = await import("@ella/api/app");
      const { app, prisma, stop } = await createApp({
        databaseUrl: process.env.DATABASE_URL!,
        encryptionKey: "takeover-test-encryption-key",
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
      const pool = createPool(process.env.DATABASE_MIGRATION_URL!);
      const openingQuestion = "Can I return this item?";
      const oldAgentReply = "The agent already had a reply ready.";
      const started = deferred<string>();
      const finish = deferred();
      const run = ScriptedAgentRuntime.prototype.run;
      const runtime = vi
        .spyOn(ScriptedAgentRuntime.prototype, "run")
        .mockImplementation(async function* (this: ScriptedAgentRuntime, request, context) {
          if (!request.prompt.includes(openingQuestion)) {
            yield* run.call(this, request, context);
            return;
          }
          started.resolve(request.runId);
          await finish.promise;
          yield { type: "text", text: oldAgentReply };
          yield { type: "done", text: oldAgentReply };
        });
      try {
        async function signup(label: string) {
          const response = await app.request("/api/auth/sign-up/email", {
            method: "POST",
            headers: { "content-type": "application/json", origin },
            body: JSON.stringify({
              email: `takeover-${randomUUID()}@example.test`,
              password: "takeover-test-password",
              name: label,
            }),
          });
          expect(response.status).toBe(200);
          return sessionCookieHeader(response);
        }

        function request(cookie: string, procedure: string, input: unknown, spaceId?: string) {
          return app.request(`/rpc/${procedure}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin,
              cookie,
              ...(spaceId ? { "x-ella-space-id": spaceId } : {}),
            },
            body: JSON.stringify({ json: input }),
          });
        }

        async function rpc<T>(cookie: string, procedure: string, input: unknown, spaceId?: string) {
          const response = await request(cookie, procedure, input, spaceId);
          const body = (await response.json()) as { json: T };
          expect(response.status, procedure).toBe(200);
          return body.json;
        }

        const owner = await signup("Workspace owner");
        const operator = await signup("Support operator");
        const { spaceId, userId: ownerUserId } = await rpc<{ spaceId: string; userId: string }>(
          owner,
          "me",
          {},
        );
        const { userId } = await rpc<{ userId: string }>(operator, "me", {});
        const { organizationId } = await db.space.findUniqueOrThrow({ where: { id: spaceId } });
        const memberId = randomUUID();
        await db.member.create({
          data: { id: memberId, organizationId, userId, role: "member", createdAt: new Date() },
        });
        await db.spaceMember.update({
          where: { spaceId_userId: { spaceId, userId } },
          data: { role: "guest" },
        });
        const { id: roleId } = await rpc<{ id: string }>(
          owner,
          "organizations/authorization/roles/create",
          {
            organizationId,
            key: "support-operator",
            name: "Support operator",
            permissions: [
              { key: "conversation:read", scope: "space" },
              { key: "conversation:takeover", scope: "space" },
              { key: "conversation:release", scope: "space" },
            ],
          },
        );
        const assignment = { organizationId, memberId, roleId };
        const grant = () =>
          rpc(owner, "organizations/authorization/members/assignRole", assignment);
        const revoke = () =>
          rpc(owner, "organizations/authorization/members/unassignRole", assignment);
        await grant();

        const { id: botId } = await rpc<{ id: string }>(owner, "bots/create", {
          name: "Support bot",
          title: "",
          description: "",
          instructions: "",
          notifyOnFinish: false,
        });
        const { connectionId } = await rpc<{ connectionId: string }>(
          owner,
          "messaging/installations/widget/set",
          { botId, origins: [widgetOrigin] },
        );
        const widgetPath = `/api/v1/messaging/widget/${connectionId}`;
        const session = await app.request(`${widgetPath}/session`, {
          method: "POST",
          headers: { origin: widgetOrigin },
        });
        expect(session.status).toBe(200);
        const { token } = (await session.json()) as { token: string };
        async function sendVisitorMessage(content: string, clientNonce = randomUUID()) {
          const response = await app.request(`${widgetPath}/messages`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: widgetOrigin,
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ clientNonce, content }),
          });
          expect(response.status).toBe(200);
        }
        async function visitorReplies() {
          const response = await app.request(`${widgetPath}/messages`, {
            headers: { origin: widgetOrigin, authorization: `Bearer ${token}` },
          });
          expect(response.status).toBe(200);
          const page = (await response.json()) as {
            replies: Array<{ text: string; role: string; sender?: string }>;
          };
          return page.replies;
        }

        await sendVisitorMessage(openingQuestion);
        const existingRunId = await started.promise;
        const conversation = await db.externalConversation.findFirstOrThrow({
          where: { spaceId, botId },
          select: { id: true, thread: { select: { id: true } } },
        });
        const conversationId = conversation.id;
        const threadId = conversation.thread!.id;
        expect(
          (await request(operator, "messaging/conversations/takeover", { conversationId })).status,
        ).toBe(404);
        const readTakeover = () =>
          db.externalConversation.findUniqueOrThrow({
            where: { id: conversationId },
            select: { takeoverStatus: true, takeoverUserId: true },
          });

        async function revokeDuring(
          procedure: string,
          input: {
            conversationId: string;
            summary?: string;
            content?: string;
            clientNonce?: string;
          },
        ): Promise<Response> {
          const holder = await pool.connect();
          let pending: Promise<Response> | undefined;
          let committed = false;
          try {
            await holder.query("BEGIN");
            const { rows } = await holder.query<{ pid: number }>("select pg_backend_pid() as pid");
            await holder.query("select id from external_conversations where id = $1 for update", [
              conversationId,
            ]);
            const response = Promise.resolve(request(operator, procedure, input, spaceId));
            pending = response;
            await vi.waitFor(
              async () => {
                const { rows: waiting } = await pool.query<{ blocked: boolean }>(
                  "select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))) as blocked",
                  [rows[0]!.pid],
                );
                expect(waiting[0]?.blocked).toBe(true);
              },
              { timeout: 4_000 },
            );
            await revoke();
            await holder.query("COMMIT");
            committed = true;
            return await response;
          } finally {
            if (!committed) await holder.query("ROLLBACK");
            holder.release();
            await pending;
          }
        }

        expect(
          (await revokeDuring("messaging/conversations/takeover", { conversationId })).status,
        ).toBe(403);
        expect(await readTakeover()).toEqual({
          takeoverStatus: "bot_active",
          takeoverUserId: null,
        });
        await grant();

        const procedure = "messaging/conversations/takeover";
        const event = { action: "messaging.conversation.takeover", spaceId };
        const badRequest = await request(
          operator,
          procedure,
          { conversationId, reasonCode: "unsupported_reason" },
          spaceId,
        );
        expect(badRequest.status).toBe(400);
        expect(await readTakeover()).toEqual({
          takeoverStatus: "bot_active",
          takeoverUserId: null,
        });
        expect(
          await rpc(
            operator,
            procedure,
            { conversationId, reasonCode: "person_requested" },
            spaceId,
          ),
        ).toMatchObject({ status: "human_active", takeoverUserId: userId });
        await rpc(operator, procedure, { conversationId, reasonCode: "bot_needs_help" }, spaceId);
        const audit = await rpc<{ events: unknown[] }>(owner, "audit/events", event, spaceId);
        expect(audit.events).toEqual([
          expect.objectContaining({
            actorId: userId,
            targetType: "external_conversation",
            targetId: conversationId,
            metadata: expect.objectContaining({
              takeoverReason: "person_requested",
              fromStatus: "bot_active",
              toStatus: "human_active",
            }),
          }),
        ]);

        const transfer = "messaging/conversations/transfer";
        const transferOptions = "messaging/conversations/transferOptions";
        expect((await request(operator, transferOptions, { conversationId }, spaceId)).status).toBe(
          403,
        );
        const transferToOwner = {
          conversationId,
          expectedTakeoverUserId: userId,
          recipientUserId: ownerUserId,
        };
        expect((await request(operator, transfer, transferToOwner, spaceId)).status).toBe(403);
        const otherSpace = await signup("Unrelated member");
        const unrelated = await rpc<{ userId: string }>(otherSpace, "me", {});
        expect(await rpc(owner, transferOptions, { conversationId }, spaceId)).toEqual({
          expectedTakeoverUserId: userId,
          recipients: [{ userId: ownerUserId, name: "Workspace owner" }],
        });
        const { takeoverExpiresAt } = await db.externalConversation.findUniqueOrThrow({
          where: { id: conversationId },
          select: { takeoverExpiresAt: true },
        });
        await db.externalConversation.update({
          where: { id: conversationId },
          data: { takeoverExpiresAt: new Date(0) },
        });
        expect((await request(owner, transfer, transferToOwner, spaceId)).status).toBe(409);
        expect((await request(owner, transferOptions, { conversationId }, spaceId)).status).toBe(
          409,
        );
        await db.externalConversation.update({
          where: { id: conversationId },
          data: { takeoverExpiresAt },
        });
        expect(
          (
            await request(
              owner,
              transfer,
              { ...transferToOwner, recipientUserId: unrelated.userId },
              spaceId,
            )
          ).status,
        ).toBe(403);
        expect(await readTakeover()).toEqual({
          takeoverStatus: "human_active",
          takeoverUserId: userId,
        });

        expect(await rpc(owner, transfer, transferToOwner, spaceId)).toMatchObject({
          status: "human_active",
          takeoverUserId: ownerUserId,
        });
        const formerHolder = await request(
          operator,
          "messaging/conversations/reply",
          { conversationId, clientNonce: randomUUID(), content: "Reply from the former holder." },
          spaceId,
        );
        expect(formerHolder.status).toBe(403);
        expect(await readTakeover()).toEqual({
          takeoverStatus: "human_active",
          takeoverUserId: ownerUserId,
        });
        const transferAudit = await rpc<{ events: unknown[] }>(
          owner,
          "audit/events",
          { action: "messaging.conversation.transfer", spaceId },
          spaceId,
        );
        expect(transferAudit.events).toEqual([
          expect.objectContaining({
            actorId: ownerUserId,
            targetId: conversationId,
            metadata: expect.objectContaining({ fromUserId: userId, toUserId: ownerUserId }),
          }),
        ]);
        const transferBack = {
          conversationId,
          expectedTakeoverUserId: ownerUserId,
          recipientUserId: userId,
        };
        await revoke();
        expect(await rpc(owner, transferOptions, { conversationId }, spaceId)).toEqual({
          expectedTakeoverUserId: ownerUserId,
          recipients: [],
        });
        expect((await request(owner, transfer, transferBack, spaceId)).status).toBe(403);
        expect(await readTakeover()).toEqual({
          takeoverStatus: "human_active",
          takeoverUserId: ownerUserId,
        });
        await grant();
        const competing = await Promise.all([
          request(owner, transfer, transferBack, spaceId),
          request(owner, transfer, transferBack, spaceId),
        ]);
        expect(competing.map(({ status }) => status).sort()).toEqual([200, 409]);
        expect(await readTakeover()).toEqual({
          takeoverStatus: "human_active",
          takeoverUserId: userId,
        });
        expect(
          await db.auditEvent.count({
            where: {
              action: "messaging.conversation.transfer",
              spaceId,
              targetId: conversationId,
            },
          }),
        ).toBe(2);
        finish.resolve();
        await vi.waitFor(async () => {
          const existingRun = await db.run.findUniqueOrThrow({ where: { id: existingRunId } });
          expect(existingRun.status).toBe("cancelled");
        });
        expect(
          await db.runControlRequest.count({
            where: { runId: existingRunId, actorId: userId, action: "cancel" },
          }),
        ).toBe(1);
        expect((await visitorReplies()).some((message) => message.text === oldAgentReply)).toBe(
          false,
        );
        const visitorMessage = "I am waiting for support.";
        const visitorNonce = randomUUID();
        await sendVisitorMessage(visitorMessage, visitorNonce);
        await sendVisitorMessage(visitorMessage, visitorNonce);
        const pausedMessage = await db.externalMessage.findFirstOrThrow({
          where: { externalConversationId: conversationId, providerEventId: visitorNonce },
        });
        expect(pausedMessage).toMatchObject({
          status: "ignored",
          engagementReason: "human_takeover",
          runId: null,
          threadMessageId: expect.any(String),
        });
        expect(
          (await visitorReplies()).filter((message) => message.text === visitorMessage),
        ).toEqual([expect.objectContaining({ role: "user", text: visitorMessage })]);
        expect(
          await db.run.count({ where: { sourceMessageId: pausedMessage.threadMessageId } }),
        ).toBe(0);
        const listProcedure = "messaging/conversations/list";
        const operated = await rpc<{ conversations: unknown[] }>(
          operator,
          listProcedure,
          {},
          spaceId,
        );
        expect(operated.conversations).toContainEqual(
          expect.objectContaining({
            id: conversationId,
            canReply: true,
            lastMessagePreview: visitorMessage,
          }),
        );
        const bystander = await rpc<{
          conversations: Array<{ id: string; canReply?: boolean; lastMessagePreview?: string }>;
        }>(owner, listProcedure, {}, spaceId);
        const readOnly = bystander.conversations.find(({ id }) => id === conversationId);
        expect(readOnly?.canReply).toBe(false);
        expect(readOnly?.lastMessagePreview).toBeUndefined();

        const replyProcedure = "messaging/conversations/reply";
        const reply = {
          conversationId,
          content: "I can help you return it.",
          clientNonce: randomUUID(),
        };
        expect((await request(owner, replyProcedure, reply)).status).toBe(403);
        expect((await request(operator, replyProcedure, reply)).status).toBe(404);
        expect((await revokeDuring(replyProcedure, reply)).status).toBe(403);
        expect((await visitorReplies()).some((message) => message.text === reply.content)).toBe(
          false,
        );
        await grant();
        const sent = await rpc<{ messageId: string }>(operator, replyProcedure, reply, spaceId);
        expect(await rpc(operator, replyProcedure, reply, spaceId)).toEqual(sent);
        expect(await db.message.findUniqueOrThrow({ where: { id: sent.messageId } })).toMatchObject(
          {
            threadId,
            authorUserId: userId,
            runId: null,
          },
        );
        expect(await db.run.count({ where: { sourceMessageId: sent.messageId } })).toBe(0);
        expect(
          (await visitorReplies()).filter((message) => message.text === reply.content),
        ).toEqual([
          expect.objectContaining({ role: "bot", sender: "operator", text: reply.content }),
        ]);

        const summary = "The visitor is asking about a return.";
        expect(
          (await revokeDuring("messaging/conversations/release", { conversationId, summary }))
            .status,
        ).toBe(403);
        expect(await readTakeover()).toEqual({
          takeoverStatus: "human_active",
          takeoverUserId: userId,
        });
        expect(
          await db.message.count({
            where: { threadId, clientNonce: { startsWith: `takeover-release:${conversationId}:` } },
          }),
        ).toBe(0);
        await grant();

        async function expectResumeRefused(input: { conversationId: string; summary?: string }) {
          const response = await request(
            operator,
            "messaging/conversations/release",
            input,
            spaceId,
          );
          expect(response.status).toBe(409);
          expect(await response.json()).toMatchObject({
            json: { code: "CONVERSATION_RESUME_UNAVAILABLE" },
          });
          expect(await readTakeover()).toEqual({
            takeoverStatus: "human_active",
            takeoverUserId: userId,
          });
          expect(
            await db.message.count({
              where: {
                threadId,
                clientNonce: { startsWith: `takeover-release:${conversationId}:` },
              },
            }),
          ).toBe(0);
          expect(await db.run.count({ where: { threadId } })).toBe(1);
        }

        await db.messagingInstallation.update({
          where: { id: connectionId },
          data: { status: "disconnected" },
        });
        await expectResumeRefused({ conversationId });
        await expectResumeRefused({ conversationId, summary });
        await db.messagingInstallation.update({
          where: { id: connectionId },
          data: { status: "active" },
        });

        await rpc(owner, "messaging/installations/widget/set", {
          botId,
          origins: ["https://other.example.test"],
        });
        await expectResumeRefused({ conversationId, summary });
        await rpc(owner, "messaging/installations/widget/set", { botId, origins: [widgetOrigin] });

        await rpc(owner, "bots/archive", { botId });
        await expectResumeRefused({ conversationId, summary });
        await rpc(owner, "bots/restore", { botId });

        const ownerMembership = { spaceId_userId: { spaceId, userId: ownerUserId } };
        const ownerOrganization = {
          organizationId_userId: { organizationId, userId: ownerUserId },
        };
        const { role: ownerRole } = await db.member.findUniqueOrThrow({ where: ownerOrganization });
        const { role: ownerSpaceRole } = await db.spaceMember.findUniqueOrThrow({
          where: ownerMembership,
        });
        await db.member.update({ where: ownerOrganization, data: { role: "member" } });
        await db.spaceMember.update({ where: ownerMembership, data: { role: "guest" } });
        await expectResumeRefused({ conversationId, summary });
        await db.spaceMember.update({ where: ownerMembership, data: { role: ownerSpaceRole } });
        await db.member.update({ where: ownerOrganization, data: { role: ownerRole } });

        expect(
          await rpc(
            operator,
            "messaging/conversations/release",
            { conversationId, summary },
            spaceId,
          ),
        ).toMatchObject({ status: "bot_active", takeoverUserId: null });
        const resumed = await db.message.findFirstOrThrow({
          where: { threadId, clientNonce: { startsWith: `takeover-release:${conversationId}:` } },
          select: { id: true },
        });
        expect(await db.run.count({ where: { sourceMessageId: resumed.id } })).toBe(1);
        expect((await visitorReplies()).some((message) => message.text === summary)).toBe(false);
        expect((await request(operator, replyProcedure, reply, spaceId)).status).toBe(409);
        expect(
          await db.auditEvent.findMany({
            where: { spaceId, targetType: "external_conversation", targetId: conversationId },
            select: { action: true, actorId: true },
            orderBy: { action: "asc" },
          }),
        ).toEqual([
          { action: "messaging.conversation.release", actorId: userId },
          { action: "messaging.conversation.reply", actorId: userId },
          { action: "messaging.conversation.takeover", actorId: userId },
          { action: "messaging.conversation.transfer", actorId: ownerUserId },
          { action: "messaging.conversation.transfer", actorId: ownerUserId },
        ]);
      } finally {
        finish.resolve();
        runtime.mockRestore();
        await stop();
        await pool.end();
        await rm(dataDir, { recursive: true, force: true });
      }
    }, 25_000);
  },
);

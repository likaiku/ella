import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { messagingSendJobKey } from "@ella/adapter-kit";
import { MessagingTeamChatEmulator, ScriptedAgentRuntime } from "@ella/adapters";
import { deferred } from "@ella/core/test-async";
import { createPool, createRepos } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

const origin = "http://127.0.0.1:5173";

describe.skipIf(process.env.VERIFY_DATABASE !== "1")("team chat release (PostgreSQL)", () => {
  it.each(["installed", "deployment"] as const)(
    "keeps a takeover until the %s channel and agent are available",
    async (mode) => {
      const dataDir = await mkdtemp(join(tmpdir(), "ella-team-resume-"));
      const { createApp } = await import("@ella/api/app");
      const botId = randomUUID();
      const emulator = new MessagingTeamChatEmulator({ provider: "slack" });
      const activeQuestion = "Can someone check my account?";
      const lateReply = "This reply was being generated when support took over.";
      const started = deferred<string>();
      const finish = deferred();
      const exited = deferred();
      const runtime = new ScriptedAgentRuntime();
      const run = runtime.run.bind(runtime);
      vi.spyOn(runtime, "run").mockImplementation(async function* (input, context) {
        if (!input.prompt.includes(activeQuestion)) {
          yield* run(input, context);
          return;
        }
        started.resolve(input.runId);
        try {
          await finish.promise;
          yield { type: "text", text: lateReply };
          yield { type: "done", text: lateReply };
        } finally {
          exited.resolve();
        }
      });
      const { app, prisma, stop } = await createApp({
        databaseUrl: process.env.DATABASE_URL!,
        dataDir,
        encryptionKey: "fake-team-resume-encryption-key",
        webOrigin: origin,
        authUrl: origin,
        signupsEnabled: "true",
        agentRuntime: "scripted",
        runtime,
        defaultProvider: "scripted",
        defaultModel: "scripted",
        sandboxProvider: "fake",
        wakeupDriver: "graphile",
        ...(mode === "installed"
          ? {
              slackClientId: "fake-install-client",
              slackClientSecret: "fake-install-secret",
              slackSigningSecret: "fake-signing-secret",
            }
          : { messaging: emulator, teamChatBotId: botId }),
      });
      const db = asSystem(prisma);
      const jobs = createPool(process.env.DATABASE_MIGRATION_URL!);
      try {
        async function signup(name: string) {
          const signUp = await app.request("/api/auth/sign-up/email", {
            method: "POST",
            headers: { "content-type": "application/json", origin },
            body: JSON.stringify({
              email: `team-resume-${randomUUID()}@example.test`,
              password: "fake-team-resume-password",
              name,
            }),
          });
          expect(signUp.status).toBe(200);
          return sessionCookieHeader(signUp);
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
        async function account(cookie: string) {
          const me = await request(cookie, "me", {});
          expect(me.status).toBe(200);
          return ((await me.json()) as { json: { userId: string; spaceId: string } }).json;
        }
        const owner = await signup("Support owner");
        const operator = await signup("Support operator");
        const { userId, spaceId } = await account(owner);
        const { userId: operatorId, spaceId: operatorHome } = await account(operator);
        const { organizationId } = await db.space.findUniqueOrThrow({ where: { id: spaceId } });
        await db.member.create({
          data: {
            id: randomUUID(),
            userId: operatorId,
            organizationId,
            role: "member",
            createdAt: new Date(),
          },
        });
        await createRepos(db).createBot(
          { spaceId, userId, email: "support@example.test", isDeploymentOwner: false },
          { id: botId, name: "Support", description: "", instructions: "", notifyOnFinish: false },
        );

        const channel = "slack:C-SUPPORT";
        const workspaceId = `workspace-${randomUUID()}`;
        const installation =
          mode === "installed"
            ? await db.messagingInstallation.create({
                data: {
                  provider: "slack",
                  workspaceId,
                  workspaceName: "Test workspace",
                  userId,
                  spaceId,
                  botId,
                  ciphertext: "fake-sealed-credential",
                },
              })
            : null;
        if (installation) {
          // Recreate the stored address produced by the verified installation adapter. The release
          // request uses that record and the real tenant database, without contacting the platform.
          await db.externalConversation.create({
            data: {
              provider: "slack",
              workspaceId,
              externalKey: `${installation.id}:${channel}`,
              conversationId: `slack~${installation.id}:C-SUPPORT`,
              userId,
              spaceId,
              botId,
              thread: { create: { userId, spaceId } },
            },
          });
        } else {
          await emulator.emitInbound({
            workspaceId,
            threadId: channel,
            conversationKey: "C-SUPPORT",
            replyThreadId: "1700000000.000100",
            kind: "ambient",
            content: "Can a person help?",
          });
        }
        const conversation = await db.externalConversation.findFirstOrThrow({
          where: { botId, spaceId, workspaceId },
          include: { thread: { select: { id: true } } },
        });
        const conversationId = conversation.id;
        const threadId = conversation.thread!.id;
        // These rows predate the takeover and deliberately share one provider delivery lane.
        // The HTTP handler can cancel only the queued automatic reply from this conversation.
        const queued = !installation
          ? await (async () => {
              const foreignBot = await createRepos(db).createBot(
                {
                  spaceId: operatorHome,
                  userId: operatorId,
                  email: "operator@example.test",
                  isDeploymentOwner: false,
                },
                {
                  name: "Other support bot",
                  description: "",
                  instructions: "",
                  notifyOnFinish: false,
                },
              );
              const [fromHere, fromElsewhere] = await Promise.all([
                db.externalMessage.findFirstOrThrow({
                  where: { externalConversationId: conversationId },
                }),
                db.externalMessage.create({
                  data: {
                    providerEventId: randomUUID(),
                    senderId: "visitor-2",
                    senderName: "Visitor",
                    content: "A different workspace has the same route.",
                    externalConversation: {
                      create: {
                        provider: "slack",
                        workspaceId: randomUUID(),
                        externalKey: "C-SUPPORT",
                        conversationId: channel,
                        spaceId: operatorHome,
                        userId: operatorId,
                        botId: foreignBot.id,
                      },
                    },
                  },
                }),
              ]);
              const outbox = {
                kind: "team",
                threadId: `${channel}:1700000000.000100`,
                body: "Queued reply",
              };
              return db.messagingOutbound.createManyAndReturn({
                data: [
                  { ...outbox, idempotencyKey: `external-message:${fromHere.id}`, status: "retry" },
                  {
                    ...outbox,
                    idempotencyKey: `external-message:${fromHere.id}:failure`,
                    status: "sent",
                    claimedAt: new Date(),
                  },
                  {
                    ...outbox,
                    idempotencyKey: `external-message:${fromElsewhere.id}`,
                    status: "pending",
                  },
                  {
                    ...outbox,
                    idempotencyKey: `operator-reply:${randomUUID()}:0`,
                    status: "pending",
                  },
                ],
                select: { id: true, status: true },
              });
            })()
          : [];
        const takeover = await request(
          operator,
          "messaging/conversations/takeover",
          { conversationId },
          spaceId,
        );
        expect(takeover.status).toBe(200);
        for (const entry of queued) {
          expect(
            await db.messagingOutbound.findUniqueOrThrow({ where: { id: entry.id } }),
          ).toMatchObject({
            status: entry.status === "retry" ? "cancelled" : entry.status,
            providerHandle: null,
          });
        }
        await db.messagingOutbound.deleteMany({
          where: { id: { in: queued.map(({ id }) => id) } },
        });
        const replyProcedure = "messaging/conversations/reply";
        const reply = {
          conversationId,
          clientNonce: randomUUID(),
          content: "I can take a look at this.",
        };
        if (mode === "deployment") {
          const original = await db.externalMessage.findFirstOrThrow({
            where: { externalConversationId: conversationId, content: "Can a person help?" },
          });
          const list = await request(operator, "messaging/conversations/list", {}, spaceId);
          expect(list.status).toBe(200);
          const preview = await list.json();
          const bystanderList = await request(owner, "messaging/conversations/list", {}, spaceId);
          expect(bystanderList.status).toBe(200);
          const bystanders = (
            (await bystanderList.json()) as {
              json: { conversations: Array<{ id: string }> };
            }
          ).json.conversations;
          const bystander = bystanders.find((entry) => entry.id === conversationId);
          expect(bystander).toMatchObject({ canReply: false });
          expect(bystander).not.toHaveProperty("lastMessagePreview");
          expect(bystander).not.toHaveProperty("replyToMessageId");
          expect((await request(owner, replyProcedure, reply, spaceId)).status).toBe(403);
          expect(emulator.sent).toEqual([]);
          const note = await emulator.emitInbound({
            workspaceId,
            threadId: "slack:C-OTHER",
            kind: "ambient",
            content: "From a different channel.",
          });
          const other = await db.externalMessage.findFirstOrThrow({
            where: { providerEventId: note.handle },
          });
          const detail = { conversationId };
          const targeted = await request(operator, "messaging/conversations/list", detail, spaceId);
          expect(targeted.status).toBe(200);
          expect(await targeted.json()).toMatchObject({
            json: {
              conversations: [
                { id: conversationId, canTakeOver: false, canRelease: true, canReply: true },
              ],
            },
          });
          const personal = await request(
            operator,
            "messaging/conversations/list",
            detail,
            operatorHome,
          );
          expect(personal.status).toBe(200);
          expect(await personal.json()).toMatchObject({ json: { conversations: [] } });
          const sendFromPreview = { ...reply, replyToMessageId: original.id };
          await emulator.emitInbound({
            workspaceId,
            threadId: `${channel}:1700000000.000200`,
            conversationKey: "C-SUPPORT",
            replyThreadId: "1700000000.000200",
            kind: "ambient",
            content: "A newer thread needs another answer.",
          });
          const automated = await emulator.emitInbound({
            workspaceId,
            threadId: `${channel}:1700000000.000200`,
            conversationKey: "C-SUPPORT",
            replyThreadId: "1700000000.000200",
            senderIsBot: true,
            kind: "ambient",
            content: "An automated status update.",
          });
          const automatedMessage = await db.externalMessage.findFirstOrThrow({
            where: { externalConversationId: conversationId, providerEventId: automated.handle },
          });
          const refreshed = await request(operator, "messaging/conversations/list", {}, spaceId);
          expect(refreshed.status).toBe(200);
          expect(await refreshed.json()).toMatchObject({
            json: {
              conversations: expect.arrayContaining([
                expect.objectContaining({
                  id: conversationId,
                  lastMessagePreview: "A newer thread needs another answer.",
                }),
              ]),
            },
          });
          const witnessedBackups: string[] = [];
          const send = emulator.sendToThread.bind(emulator);
          const transport = vi
            .spyOn(emulator, "sendToThread")
            .mockImplementation(async (input, context) => {
              const outbound = await db.messagingOutbound.findUniqueOrThrow({
                where: { idempotencyKey: input.idempotencyKey },
                select: { id: true },
              });
              const key = messagingSendJobKey(outbound.id);
              const pending = await jobs.query<{ key: string }>(
                "select key from graphile_worker._private_jobs where key = $1",
                [key],
              );
              witnessedBackups.push(...pending.rows.map((row) => row.key));
              return send(input, context);
            });
          const responses = await Promise.all([
            request(operator, replyProcedure, sendFromPreview, spaceId),
            request(operator, replyProcedure, sendFromPreview, spaceId),
          ]).finally(() => transport.mockRestore());
          expect(responses.map((response) => response.status)).toEqual([200, 200]);
          const [first, second] = (await Promise.all(
            responses.map((response) => response.json()),
          )) as Array<{ json: { messageId: string } }>;
          expect(first).toEqual(second);
          const messageId = first!.json.messageId;
          expect(await db.message.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({
            threadId,
            authorUserId: operatorId,
            runId: null,
          });
          expect(emulator.sent).toEqual([
            expect.objectContaining({
              threadId: `${channel}:1700000000.000100`,
              body: reply.content,
            }),
          ]);
          const outbound = await db.messagingOutbound.findMany({
            where: { sourceMessageId: messageId },
          });
          expect(outbound).toEqual([
            expect.objectContaining({ status: "sent", providerHandle: emulator.sent[0]!.handle }),
          ]);
          expect(witnessedBackups).toEqual([messagingSendJobKey(outbound[0]!.id)]);
          expect(
            await db.auditEvent.count({
              where: {
                targetType: "external_conversation",
                targetId: conversationId,
                action: "messaging.conversation.reply",
              },
            }),
          ).toBe(1);
          expect(await db.run.count({ where: { threadId } })).toBe(0);
          expect(preview).toMatchObject({
            json: {
              conversations: [
                expect.objectContaining({
                  id: conversationId,
                  canReply: true,
                  lastMessagePreview: original.content,
                  replyToMessageId: original.id,
                }),
              ],
            },
          });
          const foreign = await request(
            operator,
            replyProcedure,
            {
              ...reply,
              clientNonce: randomUUID(),
              replyToMessageId: other.id,
            },
            spaceId,
          );
          expect(foreign.status).toBe(404);
          const botTarget = await request(
            operator,
            replyProcedure,
            {
              ...reply,
              clientNonce: randomUUID(),
              replyToMessageId: automatedMessage.id,
            },
            spaceId,
          );
          expect(botTarget.status).toBe(404);
          expect(emulator.sent).toHaveLength(1);

          const root = await emulator.emitInbound({
            workspaceId,
            conversationKey: "C-SUPPORT",
            threadId: channel,
            kind: "ambient",
            content: "This was posted to the channel.",
          });
          await emulator.emitInbound({
            workspaceId,
            conversationKey: "C-SUPPORT",
            threadId: `${channel}:1700000000.000300`,
            replyThreadId: "1700000000.000300",
            kind: "ambient",
            content: "Another thread.",
          });
          const channelMessage = await db.externalMessage.findFirstOrThrow({
            where: { externalConversationId: conversationId, providerEventId: root.handle },
          });
          const channelReply = await request(
            operator,
            replyProcedure,
            {
              ...reply,
              clientNonce: randomUUID(),
              replyToMessageId: channelMessage.id,
            },
            spaceId,
          );
          expect(channelReply.status).toBe(200);
          expect(emulator.sent.at(-1)?.threadId).toBe(channel);
        }
        const options = await request(
          owner,
          "messaging/conversations/transferOptions",
          { conversationId },
          spaceId,
        );
        expect(options.status).toBe(200);
        expect(await options.json()).toMatchObject({
          json: {
            expectedTakeoverUserId: operatorId,
            recipients: [{ userId, name: "Support owner" }],
          },
        });
        const transfer = "messaging/conversations/transfer";
        const toOwner = {
          conversationId,
          expectedTakeoverUserId: operatorId,
          recipientUserId: userId,
        };
        if (installation) {
          await db.messagingInstallation.update({
            where: { id: installation.id },
            data: { status: "disconnected" },
          });
          expect((await request(owner, transfer, toOwner, spaceId)).status).toBe(409);
          expect(
            await db.externalConversation.findUnique({ where: { id: conversationId } }),
          ).toMatchObject({
            takeoverUserId: operatorId,
            takeoverStatus: "human_active",
          });
          await db.messagingInstallation.update({
            where: { id: installation.id },
            data: { status: "active" },
          });
        }
        expect((await request(owner, transfer, toOwner, spaceId)).status).toBe(200);
        expect(
          (
            await request(
              owner,
              transfer,
              { conversationId, expectedTakeoverUserId: userId, recipientUserId: operatorId },
              spaceId,
            )
          ).status,
        ).toBe(200);

        const procedure = "messaging/conversations/release";
        const summary = "Keep this conversation with the current agent.";
        async function refused(input: { conversationId: string; summary?: string }) {
          const result = await request(operator, procedure, input, spaceId);
          expect(result.status).toBe(409);
          expect(await result.json()).toMatchObject({
            json: { code: "CONVERSATION_RESUME_UNAVAILABLE" },
          });
          expect(
            await db.externalConversation.findUniqueOrThrow({ where: { id: conversationId } }),
          ).toMatchObject({ takeoverStatus: "human_active", takeoverUserId: operatorId });
          expect(await db.run.count({ where: { threadId } })).toBe(0);
        }
        if (installation) {
          const setStatus = async (status: string) => {
            const result = await request(
              owner,
              "messaging/installations/setStatus",
              { id: installation.id, status },
              spaceId,
            );
            expect(result.status).toBe(200);
          };
          await setStatus("disabled");
          expect((await request(operator, replyProcedure, reply, spaceId)).status).toBe(409);
          await refused({ conversationId });
          await setStatus("active");
          await db.externalConversation.update({
            where: { id: conversationId },
            data: { conversationId: "slack~removed-installation:C-SUPPORT" },
          });
          await refused({ conversationId, summary });
        } else {
          await db.externalConversation.update({
            where: { id: conversationId },
            data: { conversationId: "unmounted:C-SUPPORT" },
          });
          await refused({ conversationId });
        }
        await db.externalConversation.update({
          where: { id: conversationId },
          data: { conversationId: conversation.conversationId },
        });
        await db.bot.update({ where: { id: botId }, data: { archivedAt: new Date() } });
        await refused({ conversationId, summary });
        await db.bot.update({ where: { id: botId }, data: { archivedAt: null } });

        const orgMember = { organizationId_userId: { organizationId, userId } };
        const spaceMember = { spaceId_userId: { spaceId, userId } };
        const organizationRole = (await db.member.findUniqueOrThrow({ where: orgMember })).role;
        const spaceRole = (await db.spaceMember.findUniqueOrThrow({ where: spaceMember })).role;
        await db.member.update({ where: orgMember, data: { role: "member" } });
        await db.spaceMember.update({ where: spaceMember, data: { role: "guest" } });
        await refused({ conversationId, summary });
        await db.spaceMember.update({ where: spaceMember, data: { role: spaceRole } });
        await db.member.update({ where: orgMember, data: { role: organizationRole } });

        const released = await request(operator, procedure, { conversationId, summary }, spaceId);
        expect(released.status).toBe(200);
        expect(await released.json()).toMatchObject({ json: { status: "bot_active" } });
        expect(await db.run.count({ where: { threadId } })).toBe(1);
        if (mode === "deployment") {
          const activeChannel = "slack:C-ACTIVE";
          const inbound = await emulator.emitInbound({
            workspaceId,
            threadId: activeChannel,
            kind: "mention",
            content: activeQuestion,
          });
          const activeConversation = await db.externalConversation.findFirstOrThrow({
            where: { spaceId, botId, workspaceId, conversationId: activeChannel },
            select: { id: true },
          });
          const activeMessage = await db.externalMessage.findUniqueOrThrow({
            where: {
              externalConversationId_providerEventId: {
                externalConversationId: activeConversation.id,
                providerEventId: inbound.handle,
              },
            },
          });
          expect(activeMessage.runId, activeMessage.status).toBeTruthy();
          const activeRunId = activeMessage.runId!;
          await vi.waitFor(() =>
            expect(runtime.run).toHaveBeenCalledWith(
              expect.objectContaining({
                runId: activeRunId,
                prompt: expect.stringContaining(activeQuestion),
              }),
              expect.anything(),
            ),
          );
          expect(await started.promise).toBe(activeRunId);
          const tookOver = await request(
            operator,
            "messaging/conversations/takeover",
            { conversationId: activeConversation.id },
            spaceId,
          );
          expect(tookOver.status).toBe(200);
          expect(await db.run.findUniqueOrThrow({ where: { id: activeRunId } })).toMatchObject({
            status: "cancelled",
          });
          expect(
            await db.runControlRequest.count({
              where: { runId: activeRunId, actorId: operatorId, action: "cancel" },
            }),
          ).toBe(1);
          finish.resolve();
          await exited.promise;
          expect(await db.message.count({ where: { runId: activeRunId, role: "bot" } })).toBe(0);
          expect(emulator.sent.some((message) => message.body === lateReply)).toBe(false);
        }
      } finally {
        finish.resolve();
        await stop();
        await jobs.end();
        await rm(dataDir, { recursive: true, force: true });
      }
    },
    25_000,
  );
});

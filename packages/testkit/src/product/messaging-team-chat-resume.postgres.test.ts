import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessagingTeamChatEmulator } from "@ella/adapters";
import { describe, expect, it } from "vitest";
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
      const { app, prisma, stop } = await createApp({
        databaseUrl: process.env.DATABASE_URL!,
        dataDir,
        encryptionKey: "fake-team-resume-encryption-key",
        webOrigin: origin,
        authUrl: origin,
        signupsEnabled: "true",
        agentRuntime: "scripted",
        defaultProvider: "scripted",
        defaultModel: "scripted",
        sandboxProvider: "fake",
        wakeupDriver: "memory",
        ...(mode === "installed"
          ? {
              slackClientId: "fake-install-client",
              slackClientSecret: "fake-install-secret",
              slackSigningSecret: "fake-signing-secret",
            }
          : { messaging: emulator, teamChatBotId: botId }),
      });
      const db = asSystem(prisma);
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
        const { userId: operatorId } = await account(operator);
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
        await db.bot.create({
          data: { id: botId, userId, spaceId, name: "Support", color: "blue" },
        });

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
        const takeover = await request(
          operator,
          "messaging/conversations/takeover",
          { conversationId },
          spaceId,
        );
        expect(takeover.status).toBe(200);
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
      } finally {
        await stop();
        await rm(dataDir, { recursive: true, force: true });
      }
    },
    25_000,
  );
});

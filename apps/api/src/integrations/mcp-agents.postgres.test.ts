import { randomUUID } from "node:crypto";
import {
  createConnectorRuntime,
  EncryptedSecretStore,
  InMemoryJobQueue,
  runRuntimeEnvFromProcess,
  withSecretPersistence,
} from "@ella/adapters";
import type { Actor } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { createDb, createThreadEvents, runAsSystem, runAsTenant } from "@ella/db";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("MCP server agents (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let actor: Actor;
  const suffix = randomUUID();
  const organizationId = `mcp-agents-org-${suffix}`;
  const secrets = new EncryptedSecretStore("fake-mcp-agents-test-encryption-key");
  const botIds = { chief: `mcp-agents-chief-${suffix}`, writer: `mcp-agents-writer-${suffix}` };
  const client = () =>
    createRouterClient(
      createRouter({
        prisma,
        secrets,
        remoteConnectors: {
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
        },
        events: { notify: vi.fn() },
        env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
        dataDir: "/tmp/mcp-agents-db-test",
      } as unknown as RouterDeps),
      { context: { actor } },
    );
  const asActor = (fn: () => Promise<void>) => () => runAsTenant(actor, fn);

  beforeAll(() =>
    runAsSystem("mcp agents fixture", async () => {
      db = createDb(process.env.DATABASE_URL!);
      prisma = withSecretPersistence(db.prisma, secrets);
      const userId = `mcp-agents-user-${suffix}`;
      const spaceId = `mcp-agents-space-${suffix}`;
      await prisma.user.create({
        data: { id: userId, name: "MCP Agents", email: `${userId}@example.test` },
      });
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "MCP Agents",
          slug: organizationId,
          createdAt: new Date(),
        },
      });
      await prisma.space.create({
        data: {
          id: spaceId,
          organizationId,
          name: "General",
          isDefault: true,
          createdByUserId: userId,
        },
      });
      for (const [name, id] of Object.entries(botIds))
        await prisma.bot.create({ data: { id, spaceId, userId, name, color: "blue" } });
      actor = { spaceId, userId, email: `${userId}@example.test`, isDeploymentOwner: false };
    }),
  );
  afterAll(() =>
    runAsSystem("mcp agents fixture", async () => {
      if (prisma) {
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { id: actor?.userId } });
        await prisma.$disconnect();
        await db.pool.end();
      }
      await secrets.close();
    }),
  );

  it(
    "shares a server the user adds with every agent, and narrows it to chosen agents",
    asActor(async () => {
      const created = await client().mcp.servers.create({
        transport: "streamable_http",
        slug: "search-console",
        name: "Search Console",
        endpoint: "https://mcp.search-console.test/mcp",
        headers: {},
        enabled: true,
      });
      expect(created.allBots).toBe(true);

      const narrowed = await client().mcp.servers.agents({
        id: created.id,
        allBots: false,
        botIds: [botIds.writer],
      });
      expect(narrowed.server.allBots).toBe(false);
      expect(narrowed.assignments.map((row) => row.botId)).toEqual([botIds.writer]);

      const switched = await client().mcp.servers.agents({
        id: created.id,
        allBots: false,
        botIds: [botIds.chief],
      });
      expect(switched.assignments.map((row) => row.botId)).toEqual([botIds.chief]);

      // Sharing again keeps the choice, so narrowing later starts from it.
      const shared = await client().mcp.servers.agents({ id: created.id, allBots: true });
      expect(shared.server.allBots).toBe(true);
      expect(shared.assignments.map((row) => row.botId)).toEqual([botIds.chief]);
    }),
  );

  it(
    "lists a server for each agent with how that agent reaches it",
    asActor(async () => {
      const [server] = await client().mcp.servers.list();
      await client().mcp.servers.agents({ id: server!.id, allBots: false, botIds: [botIds.chief] });
      const assigned = await client().mcp.servers.forBot({ botId: botIds.chief });
      expect(assigned.servers.map((entry) => entry.access)).toEqual(["bot"]);
      const writer = await client().mcp.servers.forBot({ botId: botIds.writer });
      expect(writer.servers.map((entry) => entry.access)).toEqual(["available"]);

      // Removing one agent's own assignment leaves the other agent's alone.
      await client().mcp.servers.agents({
        id: server!.id,
        allBots: false,
        botIds: [botIds.chief, botIds.writer],
      });
      await client().mcp.assignments.remove({ botId: botIds.chief, serverId: server!.id });
      expect(
        (await client().mcp.servers.forBot({ botId: botIds.chief })).servers.map(
          (entry) => entry.access,
        ),
      ).toEqual(["available"]);
      expect(
        (await client().mcp.servers.forBot({ botId: botIds.writer })).servers.map(
          (entry) => entry.access,
        ),
      ).toEqual(["bot"]);

      await client().mcp.servers.agents({ id: server!.id, allBots: true });
      const shared = await client().mcp.servers.forBot({ botId: botIds.writer });
      expect(shared.servers.map((entry) => entry.access)).toEqual(["all_bots"]);
    }),
  );

  it(
    "refuses agents and servers the user does not own",
    asActor(async () => {
      const [server] = await client().mcp.servers.list();
      await expect(
        client().mcp.servers.agents({ id: server!.id, allBots: false, botIds: ["other-bot"] }),
      ).rejects.toThrow();
      await expect(
        client().mcp.servers.agents({ id: "other-server", allBots: true }),
      ).rejects.toThrow();
      await expect(client().mcp.servers.forBot({ botId: "other-bot" })).rejects.toThrow();
      expect((await client().mcp.servers.list())[0]?.allBots).toBe(true);
    }),
  );

  it(
    "signals only the owner after a personal MCP connection's persisted health changes",
    asActor(async () => {
      const created = await client().mcp.servers.create({
        transport: "streamable_http",
        slug: "personal-health",
        name: "Personal health fixture",
        endpoint: "https://personal-health.example.test/mcp",
        enabled: true,
      });
      const server = await prisma.mcpServer.findFirstOrThrow({ where: { id: created.id } });
      const publishSpaceChange = vi.fn(async () => undefined);
      const publishOrganizationChange = vi.fn(async () => undefined);
      const runtime = createConnectorRuntime(
        runRuntimeEnvFromProcess({ NODE_ENV: "test" }),
        {
          prisma,
          secrets,
          events: { ...createThreadEvents(prisma), publishSpaceChange, publishOrganizationChange },
          jobs: new InMemoryJobQueue(),
        },
        {
          network: {
            resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
            fetch: async () => new Response(null, { status: 503 }),
          },
        },
      );
      try {
        await expect(runtime.mcp.probe(server, actor)).resolves.toMatchObject({
          status: "error",
          issue: "unavailable",
        });
        await expect(
          prisma.mcpServer.findFirstOrThrow({ where: { id: server.id } }),
        ).resolves.toMatchObject({ healthStatus: "error", healthIssue: "unavailable" });
        expect(publishSpaceChange).toHaveBeenCalledExactlyOnceWith(
          `mcp-health:${actor.userId}`,
          "mcpHealth",
        );
        expect(publishOrganizationChange).not.toHaveBeenCalled();
      } finally {
        await runtime.mcp.close();
      }
    }),
  );
});

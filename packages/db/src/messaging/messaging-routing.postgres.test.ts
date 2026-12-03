import { randomUUID } from "node:crypto";
import type { Actor } from "@ella/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganizationWithDefaultSpace } from "../account/bootstrap-user.js";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { createChannelRoutingPolicies } from "./messaging-routing.js";

const runtimeUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && runtimeUrl ? describe : describe.skip;

describePostgres("channel routing policies (PostgreSQL)", () => {
  const ownerId = randomUUID();
  const outsiderId = randomUUID();
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const spaceId = organizationId;
  const otherSpaceId = otherOrganizationId;
  let handle: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let service: ReturnType<typeof createChannelRoutingPolicies>;
  let botId: string;

  const actor = (userId: string, workspaceId = spaceId): Actor => ({
    userId,
    spaceId: workspaceId,
    email: `${userId}@example.test`,
    isDeploymentOwner: false,
  });
  const asActor = <T>(user: Actor, work: () => Promise<T>) => runAsTenant(user, work);

  beforeAll(async () => {
    handle = createDb(runtimeUrl!);
    prisma = handle.prisma;
    system = asSystem(prisma);
    service = createChannelRoutingPolicies(prisma);
    await system.user.createMany({
      data: [ownerId, outsiderId].map((id) => ({
        id,
        name: "Routing test",
        email: `${id}@example.test`,
        emailVerified: false,
      })),
    });
    await createOrganizationWithDefaultSpace(system, {
      userId: ownerId,
      orgId: organizationId,
      name: "Routing test",
      slug: organizationId,
      kind: "enterprise",
    });
    await createOrganizationWithDefaultSpace(system, {
      userId: outsiderId,
      orgId: otherOrganizationId,
      name: "Other routing test",
      slug: otherOrganizationId,
      kind: "enterprise",
    });
    botId = randomUUID();
    await system.bot.create({
      data: { id: botId, spaceId, userId: ownerId, name: "Support", color: "#000" },
    });
  });

  afterAll(async () => {
    if (!handle) return;
    await system.organization.deleteMany({
      where: { id: { in: [organizationId, otherOrganizationId] } },
    });
    await system.user.deleteMany({ where: { id: { in: [ownerId, outsiderId] } } });
    await handle.prisma.$disconnect();
    await handle.pool.end();
  });

  it("creates version 1 and appends a new version on change, leaving the old one untouched", async () => {
    const created = await asActor(actor(ownerId), () =>
      service.save(actor(ownerId), {
        enabled: true,
        priority: 10,
        rules: [{ kind: "fixed_agent", botId, enabled: true }],
      }),
    );
    expect(created.version).toBe(1);

    const changed = await asActor(actor(ownerId), () =>
      service.save(actor(ownerId), {
        enabled: true,
        policyId: created.id,
        priority: 5,
        rules: [{ kind: "default_agent", botId, enabled: true }],
      }),
    );
    expect(changed).toMatchObject({ id: created.id, version: 2, priority: 5 });

    const unchanged = await asActor(actor(ownerId), () =>
      service.save(actor(ownerId), {
        enabled: true,
        policyId: created.id,
        priority: 5,
        rules: [{ kind: "default_agent", botId, enabled: true }],
      }),
    );
    expect(unchanged.version).toBe(2);

    const history = await asActor(actor(ownerId), () =>
      service.history(actor(ownerId), created.id),
    );
    expect(history.map((row) => row.version)).toEqual([2, 1]);
    expect(history[1]!.rules).toEqual([{ kind: "fixed_agent", botId, enabled: true }]);
  });

  it("rejects any update to a stored version, so old versions stay immutable", async () => {
    const policy = await asActor(actor(ownerId), () =>
      service.save(actor(ownerId), {
        enabled: true,
        priority: 20,
        rules: [{ kind: "default_agent", botId, enabled: true }],
      }),
    );
    await expect(
      system.$executeRaw`
        UPDATE channel_routing_policy_versions SET "version" = 99 WHERE "policyId" = ${policy.id}`,
    ).rejects.toThrow(/immutable/i);
  });

  it("does not show another Space's policies or history", async () => {
    const policy = await asActor(actor(ownerId), () =>
      service.save(actor(ownerId), {
        enabled: true,
        priority: 30,
        rules: [{ kind: "default_agent", botId, enabled: true }],
      }),
    );
    const visible = await asActor(actor(outsiderId, otherSpaceId), () =>
      service.list(actor(outsiderId, otherSpaceId)),
    );
    expect(visible).toEqual([]);
    await expect(
      asActor(actor(outsiderId, otherSpaceId), () =>
        service.history(actor(outsiderId, otherSpaceId), policy.id),
      ),
    ).rejects.toMatchObject({ code: "ROUTING_POLICY_NOT_FOUND" });
  });

  it("refuses to route to an agent outside the Space", async () => {
    await expect(
      asActor(actor(ownerId), () =>
        service.save(actor(ownerId), {
          enabled: true,
          priority: 40,
          rules: [{ kind: "fixed_agent", botId: "someone-elses-bot", enabled: true }],
        }),
      ),
    ).rejects.toMatchObject({ code: "ROUTING_AGENT_NOT_FOUND" });
  });

  it("requires conversation management even when a policy only sends a fixed reply", async () => {
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId,
        userId: outsiderId,
        role: "member",
        createdAt: new Date(),
      },
    });
    const member = actor(outsiderId);
    await expect(
      asActor(member, () =>
        service.save(member, {
          enabled: true,
          priority: 1,
          rules: [{ kind: "fallback", action: "message", message: "Closed", enabled: true }],
        }),
      ),
    ).rejects.toMatchObject({ code: "ROUTING_FORBIDDEN" });
  });

  it("does not expose a failure or its pagination cursor to another Space", async () => {
    const conversation = await system.externalConversation.create({
      data: {
        provider: "web_widget",
        workspaceId: "test-widget",
        externalKey: randomUUID(),
        conversationId: randomUUID(),
        spaceId,
        botId,
        userId: ownerId,
      },
    });
    const failure = await system.externalMessage.create({
      data: {
        externalConversationId: conversation.id,
        providerEventId: randomUUID(),
        senderId: "visitor",
        senderName: "Website visitor",
        content: "A private visitor message.",
        status: "routing_failed",
        engagementReason: "routing_unmatched",
      },
    });
    const owner = actor(ownerId);
    const page = await asActor(owner, () => service.failures(owner, { limit: 10 }));
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ id: failure.id, conversationId: conversation.id });
    expect(JSON.stringify(page)).not.toContain("A private visitor message.");
    const outsider = actor(outsiderId, otherSpaceId);
    for (const cursor of [undefined, failure.id]) {
      await expect(
        asActor(outsider, () => service.failures(outsider, { limit: 10, cursor })),
      ).resolves.toEqual({
        items: [],
        nextCursor: null,
      });
    }
  });
});

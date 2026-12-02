import { randomUUID } from "node:crypto";
import type { Actor, AgentBehaviorConfigV1 } from "@ella/contracts";
import { createDefaultAgentBehaviorConfig } from "@ella/contracts";
import { agentBehaviorConfigDigest } from "@ella/core/node/agent-behavior-config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganizationWithDefaultSpace } from "../account/bootstrap-user.js";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { JsonColumnMismatchError } from "../database/json-column.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { createBotRevisionService } from "./bot-revisions.js";

const runtimeUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && runtimeUrl ? describe : describe.skip;

describePostgres("bot draft and revision service (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const spaceId = organizationId;
  const otherOrganizationId = randomUUID();
  const otherSpaceId = otherOrganizationId;
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const guestId = randomUUID();
  const outsiderId = randomUUID();
  let handle: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let service: ReturnType<typeof createBotRevisionService>;

  const actor = (userId: string, workspaceId = spaceId): Actor => ({
    userId,
    spaceId: workspaceId,
    email: `${userId}@example.test`,
    isDeploymentOwner: false,
  });
  const asActor = <T>(user: Actor, work: () => Promise<T>) => runAsTenant(user, work);

  async function makeBot(
    userId = ownerId,
    overrides: { name?: string; instructions?: string; archivedAt?: Date } = {},
  ) {
    const id = randomUUID();
    await system.bot.create({
      data: {
        id,
        spaceId,
        userId,
        name: overrides.name ?? "Legacy agent",
        description: "Legacy description",
        instructions: overrides.instructions ?? "Follow the legacy instructions",
        color: "#000",
        archivedAt: overrides.archivedAt ?? null,
      },
    });
    return id;
  }

  async function publishRevision(botId: string, config: AgentBehaviorConfigV1, revisionNumber = 1) {
    const id = randomUUID();
    const publishedAt = new Date("2026-12-01T00:00:00.000Z");
    const revision = await system.botRevision.create({
      data: {
        id,
        spaceId,
        botId,
        revisionNumber,
        configSchemaVersion: "1",
        config,
        configDigest: agentBehaviorConfigDigest(config),
        compatibilityReport: { status: "ok", issues: [] },
        createdByUserId: ownerId,
        publishedAt,
      },
    });
    await system.bot.update({
      where: { id: botId },
      data: { publishedRevisionId: id, publishedAt },
    });
    return revision;
  }

  async function replaceDraftConfig(
    botId: string,
    config: AgentBehaviorConfigV1,
    userId = ownerId,
  ) {
    const initialized = await asActor(actor(userId), () =>
      service.initializeDraft(actor(userId), { botId }),
    );
    return asActor(actor(userId), () =>
      service.updateDraft(actor(userId), {
        botId,
        expectedRevisionCounter: initialized.revisionCounter,
        config,
      }),
    );
  }

  beforeAll(async () => {
    handle = createDb(runtimeUrl!);
    prisma = handle.prisma;
    system = asSystem(prisma);
    service = createBotRevisionService(prisma);
    await system.user.createMany({
      data: [ownerId, memberId, guestId, outsiderId].map((id) => ({
        id,
        name: "Revision test",
        email: `${id}@example.test`,
        emailVerified: false,
      })),
    });
    await createOrganizationWithDefaultSpace(system, {
      userId: ownerId,
      orgId: organizationId,
      name: "Revision test",
      slug: organizationId,
      kind: "enterprise",
    });
    await createOrganizationWithDefaultSpace(system, {
      userId: outsiderId,
      orgId: otherOrganizationId,
      name: "Other revision test",
      slug: otherOrganizationId,
      kind: "enterprise",
    });
    const now = new Date();
    await system.member.createMany({
      data: [
        {
          id: randomUUID(),
          organizationId,
          userId: memberId,
          role: "member",
          createdAt: now,
        },
        {
          id: randomUUID(),
          organizationId,
          userId: guestId,
          role: "guest",
          createdAt: now,
        },
      ],
    });
    await system.spaceMember.createMany({
      data: [
        {
          id: randomUUID(),
          spaceId,
          organizationId,
          userId: memberId,
          role: "member",
          createdAt: now,
        },
        {
          id: randomUUID(),
          spaceId,
          organizationId,
          userId: guestId,
          role: "guest",
          createdAt: now,
        },
      ],
      skipDuplicates: true,
    });
  });

  afterAll(async () => {
    if (!handle) return;
    await system.bot.updateMany({
      where: { spaceId: { in: [spaceId, otherSpaceId] } },
      data: { publishedRevisionId: null },
    });
    await system.botDraft.updateMany({
      where: { spaceId: { in: [spaceId, otherSpaceId] } },
      data: { baseRevisionId: null },
    });
    await system.organization.deleteMany({
      where: { id: { in: [organizationId, otherOrganizationId] } },
    });
    await system.user.deleteMany({
      where: { id: { in: [ownerId, memberId, guestId, outsiderId] } },
    });
    await prisma.$disconnect();
    await handle.pool.end();
  });

  it("initializes from actual legacy fields, bindings, taught skills, and visible skills without publishing", async () => {
    const botId = await makeBot();
    const serverId = randomUUID();
    await system.mcpServer.create({
      data: {
        id: serverId,
        spaceId,
        userId: ownerId,
        slug: serverId,
        name: "Legacy server",
        transport: "streamable_http",
        endpoint: "https://mcp.example.test",
      },
    });
    await system.botMcpServer.create({
      data: {
        spaceId,
        botId,
        serverId,
        userId: ownerId,
        allowAllTools: true,
        allowedTools: ["stale_tool"],
      },
    });
    await system.taughtSkill.create({
      data: {
        spaceId,
        botId,
        userId: ownerId,
        goal: "Demonstrate a workflow",
        status: "completed",
      },
    });
    const visibleSkillId = randomUUID();
    await system.agentSkill.create({
      data: {
        id: visibleSkillId,
        spaceId,
        userId: ownerId,
        name: "Visible skill",
        description: "Visible to the bot owner",
        content: "Skill content",
        source: "user",
      },
    });
    await system.agentSkill.create({
      data: {
        id: randomUUID(),
        spaceId,
        userId: memberId,
        name: "Other user skill",
        description: "Not visible to the bot owner",
        content: "Other content",
        source: "user",
      },
    });

    const draft = await asActor(actor(ownerId), () =>
      service.initializeDraft(actor(ownerId), { botId }),
    );

    expect(draft).toMatchObject({
      botId,
      baseRevisionId: null,
      publishedRevisionId: null,
      revisionCounter: 1,
      status: "ACTIVE",
      configSchemaVersion: "1",
    });
    expect(draft.config.instructions.system).toBe("Follow the legacy instructions");
    expect(draft.config.capabilities.skills).toEqual([
      { skillId: visibleSkillId, version: null, source: "user", enabled: true },
    ]);
    expect(draft.config.capabilities.mcpServers).toEqual([{ serverId, allowedTools: [] }]);
    expect(draft.compatibilityReport.status).toBe("blocked");
    expect(draft.compatibilityReport.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "mcp_allow_all_unresolved", severity: "blocked" }),
        expect.objectContaining({ code: "taught_skills_require_review", severity: "review" }),
        expect.objectContaining({ code: "floating_skill_version", severity: "review" }),
      ]),
    );
    expect(draft.configDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    const bot = await system.bot.findUniqueOrThrow({ where: { id: botId } });
    expect(bot.publishedRevisionId).toBeNull();
    expect(bot.publishedAt).toBeNull();
    const audits = await system.auditEvent.findMany({ where: { targetId: draft.id } });
    expect(audits.map((event) => event.action)).toEqual(["DRAFT_CREATED"]);
    expect(audits[0]?.metadata).toEqual({
      botId,
      draftId: draft.id,
      configDigest: draft.configDigest,
      revisionCounter: 1,
    });
    expect(JSON.stringify(audits.map((event) => event.metadata))).not.toContain(
      "Follow the legacy instructions",
    );
  });

  it("returns one row for concurrent idempotent initialization and audits only its creation", async () => {
    const botId = await makeBot();

    const drafts = await Promise.all(
      Array.from({ length: 4 }, () =>
        asActor(actor(ownerId), () => service.initializeDraft(actor(ownerId), { botId })),
      ),
    );

    expect(new Set(drafts.map((draft) => draft.id)).size).toBe(1);
    expect(await system.botDraft.count({ where: { botId } })).toBe(1);
    expect(
      await system.auditEvent.count({
        where: { targetId: drafts[0]!.id, action: "DRAFT_CREATED" },
      }),
    ).toBe(1);
  });

  it("returns NOT_FOUND for a missing draft without silently initializing it", async () => {
    const botId = await makeBot();

    await expect(
      asActor(actor(ownerId), () => service.getDraft(actor(ownerId), { botId })),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "DRAFT_NOT_FOUND" });
    expect(await system.botDraft.count({ where: { botId } })).toBe(0);
  });

  it("refuses to initialize an archived bot", async () => {
    const botId = await makeBot(ownerId, { archivedAt: new Date() });

    await expect(
      asActor(actor(ownerId), () => service.initializeDraft(actor(ownerId), { botId })),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "BOT_ARCHIVED" });
    expect(await system.botDraft.count({ where: { botId } })).toBe(0);
  });

  it("recomputes digest and static review on update, increments the counter, and rejects stale writes", async () => {
    const botId = await makeBot();
    const initialized = await asActor(actor(ownerId), () =>
      service.initializeDraft(actor(ownerId), { botId }),
    );
    const repaired = createDefaultAgentBehaviorConfig({ displayName: "Repaired agent" });

    const updated = await asActor(actor(ownerId), () =>
      service.updateDraft(actor(ownerId), {
        botId,
        expectedRevisionCounter: initialized.revisionCounter,
        config: repaired,
      }),
    );

    expect(updated.revisionCounter).toBe(2);
    expect(updated.config).toEqual(repaired);
    expect(updated.configDigest).toBe(agentBehaviorConfigDigest(repaired));
    expect(updated.configDigest).not.toBe(initialized.configDigest);
    expect(updated.compatibilityReport).toEqual({ status: "ok", issues: [] });
    expect(updated.baseRevisionId).toBe(initialized.baseRevisionId);
    await expect(
      asActor(actor(ownerId), () =>
        service.updateDraft(actor(ownerId), {
          botId,
          expectedRevisionCounter: initialized.revisionCounter,
          config: createDefaultAgentBehaviorConfig({ displayName: "Stale overwrite" }),
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "DRAFT_VERSION_CONFLICT" });
    const current = await asActor(actor(ownerId), () =>
      service.getDraft(actor(ownerId), { botId }),
    );
    expect(current.config.metadata.displayName).toBe("Repaired agent");
    expect(current.revisionCounter).toBe(2);
    const audits = await system.auditEvent.findMany({
      where: { targetId: updated.id, action: "DRAFT_UPDATED" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toEqual({
      botId,
      draftId: updated.id,
      configDigest: updated.configDigest,
      revisionCounter: 2,
    });
  });

  it("rejects invalid and sensitive configs without persisting their values or advancing the counter", async () => {
    const botId = await makeBot();
    const initialized = await asActor(actor(ownerId), () =>
      service.initializeDraft(actor(ownerId), { botId }),
    );
    const sensitiveValue = "not-a-real-secret-value";
    const config = createDefaultAgentBehaviorConfig();

    for (const invalid of [
      { ...config, schemaVersion: 2 },
      { ...config, unknownEnvelope: { accessToken: sensitiveValue } },
    ]) {
      let thrown: unknown;
      try {
        await asActor(actor(ownerId), () =>
          service.updateDraft(actor(ownerId), {
            botId,
            expectedRevisionCounter: initialized.revisionCounter,
            config: invalid,
          }),
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ kind: "BAD_REQUEST", code: "INVALID_AGENT_CONFIG" });
      expect(JSON.stringify(thrown)).not.toContain(sensitiveValue);
    }

    const current = await asActor(actor(ownerId), () =>
      service.getDraft(actor(ownerId), { botId }),
    );
    expect(current.revisionCounter).toBe(initialized.revisionCounter);
    expect(current.configDigest).toBe(initialized.configDigest);
    const stored = await system.botDraft.findUniqueOrThrow({ where: { botId } });
    expect(JSON.stringify(stored.config)).not.toContain(sensitiveValue);
    expect(
      await system.auditEvent.count({
        where: { targetId: initialized.id, action: "DRAFT_UPDATED" },
      }),
    ).toBe(0);
  });

  it("initializes and resets from the actual published revision rather than a client-selected revision", async () => {
    const initializedBotId = await makeBot();
    const publishedConfig = createDefaultAgentBehaviorConfig({ displayName: "Published agent" });
    const published = await publishRevision(initializedBotId, publishedConfig);

    const initialized = await asActor(actor(ownerId), () =>
      service.initializeDraft(actor(ownerId), { botId: initializedBotId }),
    );
    expect(initialized.config).toEqual(publishedConfig);
    expect(initialized.baseRevisionId).toBe(published.id);
    expect(initialized.publishedRevisionId).toBe(published.id);
    expect(initialized.configDigest).toBe(published.configDigest);

    const resetBotId = await makeBot(ownerId, { instructions: "Legacy before publication" });
    const draft = await asActor(actor(ownerId), () =>
      service.initializeDraft(actor(ownerId), { botId: resetBotId }),
    );
    const resetConfig = createDefaultAgentBehaviorConfig({ displayName: "Reset target" });
    const resetRevision = await publishRevision(resetBotId, resetConfig);

    const reset = await asActor(actor(ownerId), () =>
      service.resetDraft(actor(ownerId), {
        botId: resetBotId,
        expectedRevisionCounter: draft.revisionCounter,
      }),
    );
    expect(reset.config).toEqual(resetConfig);
    expect(reset.configDigest).toBe(resetRevision.configDigest);
    expect(reset.baseRevisionId).toBe(resetRevision.id);
    expect(reset.publishedRevisionId).toBe(resetRevision.id);
    expect(reset.revisionCounter).toBe(draft.revisionCounter + 1);
    const audit = await system.auditEvent.findFirst({
      where: { targetId: reset.id, action: "DRAFT_RESET" },
    });
    expect(audit?.metadata).toEqual({
      botId: resetBotId,
      draftId: reset.id,
      baseRevisionId: resetRevision.id,
      configDigest: resetRevision.configDigest,
      revisionCounter: reset.revisionCounter,
    });
  });

  it("isolates every operation from another Space", async () => {
    const botId = await makeBot();
    const revision = await publishRevision(
      botId,
      createDefaultAgentBehaviorConfig({ displayName: "Private revision" }),
    );
    const outsider = actor(outsiderId, otherSpaceId);
    const calls: Array<() => Promise<unknown>> = [
      () => service.initializeDraft(outsider, { botId }),
      () => service.getDraft(outsider, { botId }),
      () =>
        service.updateDraft(outsider, {
          botId,
          expectedRevisionCounter: 1,
          config: createDefaultAgentBehaviorConfig(),
        }),
      () => service.resetDraft(outsider, { botId, expectedRevisionCounter: 1 }),
      () => service.listRevisions(outsider, { botId }),
      () => service.getRevision(outsider, { botId, revisionId: revision.id }),
    ];

    for (const call of calls) {
      await expect(asActor(outsider, call)).rejects.toBeInstanceOf(IsolationError);
    }
    expect(await system.botDraft.count({ where: { botId } })).toBe(0);
  });

  it("allows members their own bots but denies other bots and all guest draft access", async () => {
    const ownBotId = await makeBot(memberId);
    const ownDraft = await asActor(actor(memberId), () =>
      service.initializeDraft(actor(memberId), { botId: ownBotId }),
    );
    expect(ownDraft.botId).toBe(ownBotId);

    const otherBotId = await makeBot(ownerId);
    await expect(
      asActor(actor(memberId), () =>
        service.initializeDraft(actor(memberId), { botId: otherBotId }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      asActor(actor(memberId), () => service.listRevisions(actor(memberId), { botId: otherBotId })),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    const guestBotId = await makeBot(guestId);
    await expect(
      asActor(actor(guestId), () => service.initializeDraft(actor(guestId), { botId: guestBotId })),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(
      await system.botDraft.count({ where: { botId: { in: [otherBotId, guestBotId] } } }),
    ).toBe(0);
  });

  it("reads revision DTOs, rejects corrupted JSON on get, and leaves corrupted rows out of lists", async () => {
    const botId = await makeBot();
    const config = createDefaultAgentBehaviorConfig({ displayName: "Revision reader" });
    const revision = await publishRevision(botId, config);
    const corruptedId = randomUUID();
    await system.botRevision.create({
      data: {
        id: corruptedId,
        spaceId,
        botId,
        revisionNumber: 2,
        configSchemaVersion: "1",
        config: { schemaVersion: 1, unexpected: true },
        configDigest: agentBehaviorConfigDigest(config),
        compatibilityReport: { status: "ok", issues: [] },
        createdByUserId: ownerId,
      },
    });

    const read = await asActor(actor(ownerId), () =>
      service.getRevision(actor(ownerId), { botId, revisionId: revision.id }),
    );
    expect(read).toMatchObject({
      id: revision.id,
      botId,
      revisionNumber: 1,
      configSchemaVersion: "1",
      configDigest: revision.configDigest,
      compatibilityReport: { status: "ok", issues: [] },
      status: "PUBLISHED",
    });
    expect(read.config).toEqual(config);
    const listed = await asActor(actor(ownerId), () =>
      service.listRevisions(actor(ownerId), { botId }),
    );
    expect(listed.map((entry) => entry.id)).toEqual([revision.id]);
    await expect(
      asActor(actor(ownerId), () =>
        service.getRevision(actor(ownerId), { botId, revisionId: corruptedId }),
      ),
    ).rejects.toBeInstanceOf(JsonColumnMismatchError);
  });

  it("publishes sequential immutable revisions and atomically advances the pointer and draft", async () => {
    const botId = await makeBot();
    const firstConfig = createDefaultAgentBehaviorConfig({ displayName: "First publication" });
    const draft = await replaceDraftConfig(botId, firstConfig);

    const first = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        botId,
        expectedRevisionCounter: draft.revisionCounter,
        expectedPublishedRevisionId: null,
        idempotencyKey: "first-publication",
        changeSummary: "Initial release",
        acknowledgedIssueCodes: [],
      }),
    );

    expect(first.revision).toMatchObject({
      botId,
      revisionNumber: 1,
      config: firstConfig,
      configDigest: agentBehaviorConfigDigest(firstConfig),
      dependencyDigest: null,
      compatibilityReport: { status: "ok", issues: [] },
      status: "PUBLISHED",
    });
    expect(first.draft).toMatchObject({
      id: draft.id,
      baseRevisionId: first.revision.id,
      publishedRevisionId: first.revision.id,
      revisionCounter: draft.revisionCounter + 1,
      config: firstConfig,
    });
    const storedFirst = await system.botRevision.findUniqueOrThrow({
      where: { id: first.revision.id },
    });
    expect(storedFirst).toMatchObject({
      sourceDraftId: draft.id,
      changeSummary: "Initial release",
      displaySnapshot: firstConfig.metadata,
      dependencyDigest: null,
      publishedAt: new Date(first.revision.publishedAt!),
    });
    const publishedBot = await system.bot.findUniqueOrThrow({ where: { id: botId } });
    expect(publishedBot.publishedRevisionId).toBe(first.revision.id);
    expect(publishedBot.publishedAt).toEqual(new Date(first.revision.publishedAt!));

    const secondConfig = createDefaultAgentBehaviorConfig({ displayName: "Second publication" });
    const secondDraft = await replaceDraftConfig(botId, secondConfig);
    const second = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        botId,
        expectedRevisionCounter: secondDraft.revisionCounter,
        expectedPublishedRevisionId: first.revision.id,
        idempotencyKey: "second-publication",
        acknowledgedIssueCodes: [],
      }),
    );
    expect(second.revision.revisionNumber).toBe(2);
    expect(second.draft.revisionCounter).toBe(secondDraft.revisionCounter + 1);
    expect(
      (await system.botRevision.findUniqueOrThrow({ where: { id: first.revision.id } })).config,
    ).toEqual(firstConfig);
    await expect(
      system.botRevision.update({
        where: { id: first.revision.id },
        data: { changeSummary: "Rewrite history" },
      }),
    ).rejects.toThrow(/only status may be updated/i);

    const createdAudit = await system.auditEvent.findFirst({
      where: { targetId: first.revision.id, action: "REVISION_CREATED" },
    });
    const publishedAudit = await system.auditEvent.findFirst({
      where: { targetId: first.revision.id, action: "REVISION_PUBLISHED" },
    });
    expect(createdAudit?.metadata).toMatchObject({
      botId,
      draftId: draft.id,
      revisionId: first.revision.id,
      revisionNumber: 1,
      configDigest: first.revision.configDigest,
    });
    expect(publishedAudit?.metadata).toMatchObject({
      botId,
      previousPublishedRevisionId: null,
      publishedRevisionId: first.revision.id,
    });
    expect(JSON.stringify([createdAudit?.metadata, publishedAudit?.metadata])).not.toContain(
      firstConfig.metadata.displayName,
    );
    expect(JSON.stringify([createdAudit?.metadata, publishedAudit?.metadata])).not.toContain(
      "first-publication",
    );
  });

  it("rejects stale publish expectations, digest drift, and archived bots without writes", async () => {
    const botId = await makeBot();
    const draft = await replaceDraftConfig(botId, createDefaultAgentBehaviorConfig());
    const request = {
      botId,
      expectedRevisionCounter: draft.revisionCounter,
      expectedPublishedRevisionId: null,
      idempotencyKey: "publish-before-stale",
      acknowledgedIssueCodes: [],
    };
    const published = await asActor(actor(ownerId), () => service.publish(actor(ownerId), request));

    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), {
          ...request,
          expectedPublishedRevisionId: published.revision.id,
          idempotencyKey: "stale-draft",
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "DRAFT_VERSION_CONFLICT" });
    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), {
          ...request,
          expectedRevisionCounter: published.draft.revisionCounter,
          idempotencyKey: "stale-pointer",
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "PUBLISHED_REVISION_CONFLICT" });

    const current = await system.botDraft.findUniqueOrThrow({ where: { botId } });
    await system.botDraft.update({
      where: { botId },
      data: {
        config: createDefaultAgentBehaviorConfig({ displayName: "Digest drift" }),
        configDigest: current.configDigest,
      },
    });
    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), {
          ...request,
          expectedRevisionCounter: published.draft.revisionCounter,
          expectedPublishedRevisionId: published.revision.id,
          idempotencyKey: "digest-drift",
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "DRAFT_DIGEST_MISMATCH" });
    expect(await system.botRevision.count({ where: { botId } })).toBe(1);

    const archivedBotId = await makeBot();
    const archivedDraft = await replaceDraftConfig(
      archivedBotId,
      createDefaultAgentBehaviorConfig(),
    );
    await system.bot.update({ where: { id: archivedBotId }, data: { archivedAt: new Date() } });
    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), {
          botId: archivedBotId,
          expectedRevisionCounter: archivedDraft.revisionCounter,
          expectedPublishedRevisionId: null,
          idempotencyKey: "archived-publish",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "BOT_ARCHIVED" });
    expect(await system.botRevision.count({ where: { botId: archivedBotId } })).toBe(0);
  });

  it("preserves legacy compatibility blocks and review requirements at publish time", async () => {
    const blockedBotId = await makeBot();
    const serverId = randomUUID();
    await system.mcpServer.create({
      data: {
        id: serverId,
        spaceId,
        userId: ownerId,
        slug: serverId,
        name: "Unresolved legacy server",
        transport: "streamable_http",
        endpoint: "https://mcp.example.test",
      },
    });
    await system.botMcpServer.create({
      data: {
        spaceId,
        botId: blockedBotId,
        serverId,
        userId: ownerId,
        allowAllTools: true,
        allowedTools: [],
      },
    });
    const blockedDraft = await asActor(actor(ownerId), () =>
      service.initializeDraft(actor(ownerId), { botId: blockedBotId }),
    );
    expect(blockedDraft.compatibilityReport.status).toBe("blocked");

    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), {
          botId: blockedBotId,
          expectedRevisionCounter: blockedDraft.revisionCounter,
          expectedPublishedRevisionId: null,
          idempotencyKey: "legacy-blocked-publish",
          acknowledgedIssueCodes: blockedDraft.compatibilityReport.issues
            .filter((issue) => issue.severity === "review")
            .map((issue) => issue.code),
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_BLOCKED" });
    expect(await system.botRevision.count({ where: { botId: blockedBotId } })).toBe(0);

    const reviewBotId = await makeBot();
    await system.taughtSkill.create({
      data: {
        spaceId,
        botId: reviewBotId,
        userId: ownerId,
        goal: "Legacy workflow requiring review",
        status: "completed",
      },
    });
    const reviewDraft = await asActor(actor(ownerId), () =>
      service.initializeDraft(actor(ownerId), { botId: reviewBotId }),
    );
    expect(reviewDraft.compatibilityReport.status).toBe("requires_review");
    const request = {
      botId: reviewBotId,
      expectedRevisionCounter: reviewDraft.revisionCounter,
      expectedPublishedRevisionId: null,
      idempotencyKey: "legacy-review-publish",
    };
    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), { ...request, acknowledgedIssueCodes: [] }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_REVIEW_REQUIRED" });
    const published = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        ...request,
        acknowledgedIssueCodes: reviewDraft.compatibilityReport.issues
          .filter((issue) => issue.severity === "review")
          .map((issue) => issue.code),
      }),
    );
    expect(published.revision.compatibilityReport.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "taught_skills_require_review", severity: "review" }),
      ]),
    );
  });

  it("requires complete review acknowledgements and blocks missing dependencies", async () => {
    const botId = await makeBot();
    const skillId = randomUUID();
    await system.agentSkill.create({
      data: {
        id: skillId,
        spaceId,
        userId: ownerId,
        name: "Reviewable skill",
        description: "A visible skill",
        content: "Skill content",
        source: "user",
      },
    });
    const base = createDefaultAgentBehaviorConfig();
    const reviewConfig: AgentBehaviorConfigV1 = {
      ...base,
      capabilities: {
        ...base.capabilities,
        skills: [{ skillId, version: null, source: "user", enabled: true }],
      },
    };
    const draft = await replaceDraftConfig(botId, reviewConfig);
    const request = {
      botId,
      expectedRevisionCounter: draft.revisionCounter,
      expectedPublishedRevisionId: null,
      idempotencyKey: "review-publish",
    };

    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), { ...request, acknowledgedIssueCodes: [] }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_REVIEW_REQUIRED" });
    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), {
          ...request,
          acknowledgedIssueCodes: ["unrelated_review"],
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_REVIEW_REQUIRED" });
    const published = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        ...request,
        acknowledgedIssueCodes: ["floating_skill_version"],
      }),
    );
    expect(published.revision.compatibilityReport.status).toBe("requires_review");

    const missingConfig: AgentBehaviorConfigV1 = {
      ...base,
      capabilities: {
        ...base.capabilities,
        skills: [{ skillId: randomUUID(), version: "1", source: "user", enabled: true }],
      },
    };
    const missingDraft = await replaceDraftConfig(botId, missingConfig);
    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), {
          botId,
          expectedRevisionCounter: missingDraft.revisionCounter,
          expectedPublishedRevisionId: published.revision.id,
          idempotencyKey: "missing-dependency",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_BLOCKED" });
    expect(await system.botRevision.count({ where: { botId } })).toBe(1);
  });

  it("replays a committed publish, rejects key reuse, and stores only safe operation pointers", async () => {
    const botId = await makeBot();
    const config = createDefaultAgentBehaviorConfig({ displayName: "Replay-safe agent" });
    const draft = await replaceDraftConfig(botId, config);
    const request = {
      botId,
      expectedRevisionCounter: draft.revisionCounter,
      expectedPublishedRevisionId: null,
      idempotencyKey: "publish-replay-secret-key",
      changeSummary: "Replay summary",
      acknowledgedIssueCodes: [],
    };
    const first = await asActor(actor(ownerId), () => service.publish(actor(ownerId), request));
    const replayed = await asActor(actor(ownerId), () => service.publish(actor(ownerId), request));

    expect(replayed).toEqual(first);
    await expect(
      asActor(actor(ownerId), () =>
        service.publish(actor(ownerId), { ...request, changeSummary: "Different request" }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "IDEMPOTENCY_KEY_REUSED" });
    expect(await system.botRevision.count({ where: { botId } })).toBe(1);
    expect(
      await system.auditEvent.count({
        where: { targetId: first.revision.id, action: "REVISION_PUBLISHED" },
      }),
    ).toBe(1);
    const operation = await system.botRevisionOperation.findFirstOrThrow({
      where: { botId, idempotencyKey: request.idempotencyKey },
    });
    expect(operation.result).toEqual({
      revisionId: first.revision.id,
      draftId: first.draft.id,
      draftRevisionCounter: first.draft.revisionCounter,
      publishedRevisionId: first.revision.id,
    });
    expect(JSON.stringify(operation.result)).not.toContain(config.metadata.displayName);
    expect(JSON.stringify(operation.result)).not.toContain(request.idempotencyKey);
    expect(JSON.stringify(operation.result)).not.toContain(request.changeSummary);
  });

  it("serializes concurrent same-key publishes into one revision and one audit pair", async () => {
    const botId = await makeBot();
    const draft = await replaceDraftConfig(botId, createDefaultAgentBehaviorConfig());
    const request = {
      botId,
      expectedRevisionCounter: draft.revisionCounter,
      expectedPublishedRevisionId: null,
      idempotencyKey: "concurrent-publish",
      acknowledgedIssueCodes: [],
    };

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        asActor(actor(ownerId), () => service.publish(actor(ownerId), request)),
      ),
    );

    expect(new Set(results.map((result) => result.revision.id)).size).toBe(1);
    expect(
      results.every((result) => result.draft.revisionCounter === draft.revisionCounter + 1),
    ).toBe(true);
    expect(await system.botRevision.count({ where: { botId } })).toBe(1);
    expect(await system.botRevisionOperation.count({ where: { botId } })).toBe(1);
    expect(
      await system.auditEvent.count({
        where: { targetId: results[0]!.revision.id, action: "REVISION_CREATED" },
      }),
    ).toBe(1);
    expect(
      await system.auditEvent.count({
        where: { targetId: results[0]!.revision.id, action: "REVISION_PUBLISHED" },
      }),
    ).toBe(1);
  });

  it("rolls back only the pointer and preserves unpublished draft edits and revision history", async () => {
    const botId = await makeBot();
    const firstDraft = await replaceDraftConfig(
      botId,
      createDefaultAgentBehaviorConfig({ displayName: "Rollback target" }),
    );
    const first = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        botId,
        expectedRevisionCounter: firstDraft.revisionCounter,
        expectedPublishedRevisionId: null,
        idempotencyKey: "rollback-target-publish",
        acknowledgedIssueCodes: [],
      }),
    );
    const secondDraft = await replaceDraftConfig(
      botId,
      createDefaultAgentBehaviorConfig({ displayName: "Current publication" }),
    );
    const second = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        botId,
        expectedRevisionCounter: secondDraft.revisionCounter,
        expectedPublishedRevisionId: first.revision.id,
        idempotencyKey: "rollback-current-publish",
        acknowledgedIssueCodes: [],
      }),
    );
    const uncommitted = await replaceDraftConfig(
      botId,
      createDefaultAgentBehaviorConfig({ displayName: "Uncommitted edit" }),
    );
    const request = {
      botId,
      targetRevisionId: first.revision.id,
      expectedPublishedRevisionId: second.revision.id,
      idempotencyKey: "rollback-once",
      acknowledgedIssueCodes: [],
    };

    const rolledBack = await asActor(actor(ownerId), () =>
      service.rollback(actor(ownerId), request),
    );

    expect(rolledBack.revision).toEqual(first.revision);
    expect(rolledBack.draft).toEqual({
      ...uncommitted,
      publishedRevisionId: first.revision.id,
    });
    expect(rolledBack.draft.config.metadata.displayName).toBe("Uncommitted edit");
    expect(rolledBack.draft.baseRevisionId).toBe(second.revision.id);
    expect(await system.botRevision.count({ where: { botId } })).toBe(2);
    const bot = await system.bot.findUniqueOrThrow({ where: { id: botId } });
    expect(bot.publishedRevisionId).toBe(first.revision.id);
    expect(
      (await system.botRevision.findUniqueOrThrow({ where: { id: second.revision.id } })).config,
    ).toEqual(second.revision.config);
    expect((await system.botDraft.findUniqueOrThrow({ where: { botId } })).revisionCounter).toBe(
      uncommitted.revisionCounter,
    );

    const replayed = await asActor(actor(ownerId), () => service.rollback(actor(ownerId), request));
    expect(replayed).toEqual(rolledBack);
    expect(
      await system.auditEvent.count({
        where: { targetId: first.revision.id, action: "REVISION_ROLLED_BACK" },
      }),
    ).toBe(1);
    await expect(
      asActor(actor(ownerId), () =>
        service.rollback(actor(ownerId), { ...request, idempotencyKey: "stale-rollback" }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "PUBLISHED_REVISION_CONFLICT" });

    await system.botRevision.update({
      where: { id: second.revision.id },
      data: { status: "RETIRED" },
    });
    await expect(
      asActor(actor(ownerId), () =>
        service.rollback(actor(ownerId), {
          ...request,
          targetRevisionId: second.revision.id,
          expectedPublishedRevisionId: first.revision.id,
          idempotencyKey: "retired-rollback",
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_NOT_PUBLISHED" });
    expect(await system.botRevision.count({ where: { botId } })).toBe(2);
  });

  it("rechecks revoked dependencies during rollback without moving the pointer", async () => {
    const botId = await makeBot();
    const skillId = randomUUID();
    await system.agentSkill.create({
      data: {
        id: skillId,
        spaceId,
        userId: ownerId,
        name: "Revocable skill",
        description: "Will be revoked",
        content: "Skill content",
        source: "user",
      },
    });
    const base = createDefaultAgentBehaviorConfig();
    const dependentConfig: AgentBehaviorConfigV1 = {
      ...base,
      capabilities: {
        ...base.capabilities,
        skills: [{ skillId, version: "1", source: "user", enabled: true }],
      },
    };
    const firstDraft = await replaceDraftConfig(botId, dependentConfig);
    const first = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        botId,
        expectedRevisionCounter: firstDraft.revisionCounter,
        expectedPublishedRevisionId: null,
        idempotencyKey: "dependent-publish",
        acknowledgedIssueCodes: [],
      }),
    );
    const secondDraft = await replaceDraftConfig(botId, base);
    const second = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        botId,
        expectedRevisionCounter: secondDraft.revisionCounter,
        expectedPublishedRevisionId: first.revision.id,
        idempotencyKey: "independent-publish",
        acknowledgedIssueCodes: [],
      }),
    );
    await system.agentSkill.delete({ where: { id: skillId } });

    await expect(
      asActor(actor(ownerId), () =>
        service.rollback(actor(ownerId), {
          botId,
          targetRevisionId: first.revision.id,
          expectedPublishedRevisionId: second.revision.id,
          idempotencyKey: "revoked-rollback",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_BLOCKED" });
    expect((await system.bot.findUniqueOrThrow({ where: { id: botId } })).publishedRevisionId).toBe(
      second.revision.id,
    );
    expect(await system.botRevision.count({ where: { botId } })).toBe(2);
    expect(
      await system.auditEvent.count({
        where: { targetId: first.revision.id, action: "REVISION_ROLLED_BACK" },
      }),
    ).toBe(0);
  });

  it("fails closed for unresolved resource kinds and disabled or cross-space resources", async () => {
    const botId = await makeBot();
    const base = createDefaultAgentBehaviorConfig();
    const disabledServerId = randomUUID();
    await system.mcpServer.create({
      data: {
        id: disabledServerId,
        spaceId,
        userId: ownerId,
        slug: disabledServerId,
        name: "Disabled server",
        transport: "streamable_http",
        endpoint: "https://mcp.example.test",
        enabled: false,
      },
    });
    const configs: AgentBehaviorConfigV1[] = [
      { ...base, memory: { ...base.memory, policyRef: "memory-policy" } },
      { ...base, knowledge: { ...base.knowledge, ragConfigId: "rag-config" } },
      { ...base, interaction: { ...base.interaction, voiceId: "voice" } },
      { ...base, safety: { ...base.safety, approvalProfileRef: "approval-profile" } },
      { ...base, safety: { ...base.safety, networkProfileRef: "network-profile" } },
      { ...base, knowledge: { ...base.knowledge, spaceId: otherSpaceId } },
      { ...base, capabilities: { ...base.capabilities, computerId: randomUUID() } },
      {
        ...base,
        capabilities: {
          ...base.capabilities,
          mcpServers: [{ serverId: disabledServerId, allowedTools: ["tool"] }],
        },
      },
    ];

    for (const [index, config] of configs.entries()) {
      const draft = await replaceDraftConfig(botId, config);
      await expect(
        asActor(actor(ownerId), () =>
          service.publish(actor(ownerId), {
            botId,
            expectedRevisionCounter: draft.revisionCounter,
            expectedPublishedRevisionId: null,
            idempotencyKey: `blocked-resource-${index}`,
            acknowledgedIssueCodes: [],
          }),
        ),
      ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_BLOCKED" });
    }
    expect(await system.botRevision.count({ where: { botId } })).toBe(0);
  });

  it("isolates publish and rollback by Space and by bot and enforces member and guest permissions", async () => {
    const ownBotId = await makeBot(memberId);
    const ownDraft = await replaceDraftConfig(
      ownBotId,
      createDefaultAgentBehaviorConfig(),
      memberId,
    );
    const own = await asActor(actor(memberId), () =>
      service.publish(actor(memberId), {
        botId: ownBotId,
        expectedRevisionCounter: ownDraft.revisionCounter,
        expectedPublishedRevisionId: null,
        idempotencyKey: "member-publish",
        acknowledgedIssueCodes: [],
      }),
    );
    await expect(
      asActor(actor(memberId), () =>
        service.rollback(actor(memberId), {
          botId: ownBotId,
          targetRevisionId: own.revision.id,
          expectedPublishedRevisionId: own.revision.id,
          idempotencyKey: "member-rollback",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).resolves.toMatchObject({ revision: { id: own.revision.id } });

    const otherBotId = await makeBot(ownerId);
    const otherDraft = await replaceDraftConfig(otherBotId, createDefaultAgentBehaviorConfig());
    const other = await asActor(actor(ownerId), () =>
      service.publish(actor(ownerId), {
        botId: otherBotId,
        expectedRevisionCounter: otherDraft.revisionCounter,
        expectedPublishedRevisionId: null,
        idempotencyKey: "other-publish",
        acknowledgedIssueCodes: [],
      }),
    );
    await expect(
      asActor(actor(memberId), () =>
        service.publish(actor(memberId), {
          botId: otherBotId,
          expectedRevisionCounter: other.draft.revisionCounter,
          expectedPublishedRevisionId: other.revision.id,
          idempotencyKey: "member-other-publish",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      asActor(actor(memberId), () =>
        service.rollback(actor(memberId), {
          botId: otherBotId,
          targetRevisionId: other.revision.id,
          expectedPublishedRevisionId: other.revision.id,
          idempotencyKey: "member-other-rollback",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    await expect(
      asActor(actor(ownerId), () =>
        service.rollback(actor(ownerId), {
          botId: ownBotId,
          targetRevisionId: other.revision.id,
          expectedPublishedRevisionId: own.revision.id,
          idempotencyKey: "cross-bot-rollback",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);

    const outsider = actor(outsiderId, otherSpaceId);
    await expect(
      asActor(outsider, () =>
        service.publish(outsider, {
          botId: otherBotId,
          expectedRevisionCounter: other.draft.revisionCounter,
          expectedPublishedRevisionId: other.revision.id,
          idempotencyKey: "cross-space-publish",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
    await expect(
      asActor(outsider, () =>
        service.rollback(outsider, {
          botId: otherBotId,
          targetRevisionId: other.revision.id,
          expectedPublishedRevisionId: other.revision.id,
          idempotencyKey: "cross-space-rollback",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);

    const guestBotId = await makeBot(guestId);
    const guestDraft = await replaceDraftConfig(guestBotId, createDefaultAgentBehaviorConfig());
    await expect(
      asActor(actor(guestId), () =>
        service.publish(actor(guestId), {
          botId: guestBotId,
          expectedRevisionCounter: guestDraft.revisionCounter,
          expectedPublishedRevisionId: null,
          idempotencyKey: "guest-publish",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      asActor(actor(guestId), () =>
        service.rollback(actor(guestId), {
          botId: guestBotId,
          targetRevisionId: other.revision.id,
          expectedPublishedRevisionId: other.revision.id,
          idempotencyKey: "guest-rollback",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
  });

  it("refuses rollback when the stored revision config does not match its digest", async () => {
    const botId = await makeBot();
    const targetConfig = createDefaultAgentBehaviorConfig({ displayName: "Target" });
    const targetId = randomUUID();
    await system.botRevision.create({
      data: {
        id: targetId,
        spaceId,
        botId,
        revisionNumber: 1,
        configSchemaVersion: "1",
        config: targetConfig,
        configDigest: agentBehaviorConfigDigest(createDefaultAgentBehaviorConfig()),
        compatibilityReport: { status: "ok", issues: [] },
        createdByUserId: ownerId,
        publishedAt: new Date("2026-12-01T00:00:00.000Z"),
      },
    });
    const current = await publishRevision(
      botId,
      createDefaultAgentBehaviorConfig({ displayName: "Current" }),
      2,
    );

    await expect(
      asActor(actor(ownerId), () =>
        service.rollback(actor(ownerId), {
          botId,
          targetRevisionId: targetId,
          expectedPublishedRevisionId: current.id,
          idempotencyKey: "digest-mismatch-rollback",
          acknowledgedIssueCodes: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "REVISION_DIGEST_MISMATCH" });
    expect((await system.bot.findUniqueOrThrow({ where: { id: botId } })).publishedRevisionId).toBe(
      current.id,
    );
  });
});

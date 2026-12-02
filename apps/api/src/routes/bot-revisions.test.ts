import type { Actor, BotDraft, BotRevision } from "@ella/contracts";
import { appContract, createDefaultAgentBehaviorConfig } from "@ella/contracts";
import { createRouterClient, implement, ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { createRouter } from "../router.js";
import type { RouterContext } from "./context.js";

const mocks = vi.hoisted(() => ({
  createBotRevisionService: vi.fn(),
  initializeDraft: vi.fn(),
  getDraft: vi.fn(),
  updateDraft: vi.fn(),
  resetDraft: vi.fn(),
  listRevisions: vi.fn(),
  getRevision: vi.fn(),
  publish: vi.fn(),
  rollback: vi.fn(),
}));

vi.mock("@ella/db", async (original) => ({
  ...(await original<typeof import("@ella/db")>()),
  createBotRevisionService: mocks.createBotRevisionService,
}));

import { botsRoutes } from "./bots.js";

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "user@example.test",
  isDeploymentOwner: false,
};
const prisma = { marker: "prisma" };
const config = createDefaultAgentBehaviorConfig({ displayName: "Draft agent" });
const configDigest = `sha256:${"0".repeat(64)}`;
const timestamp = "2026-12-01T00:00:00.000Z";
const draft: BotDraft = {
  id: "draft-1",
  botId: "bot-1",
  baseRevisionId: null,
  publishedRevisionId: null,
  revisionCounter: 1,
  status: "ACTIVE",
  configSchemaVersion: "1",
  config,
  configDigest,
  compatibilityReport: { status: "ok", issues: [] },
  createdAt: timestamp,
  updatedAt: timestamp,
};
const revision: BotRevision = {
  id: "revision-1",
  botId: "bot-1",
  revisionNumber: 1,
  configSchemaVersion: "1",
  config,
  configDigest,
  dependencyDigest: null,
  compatibilityReport: { status: "ok", issues: [] },
  status: "PUBLISHED",
  createdAt: timestamp,
  publishedAt: timestamp,
};
const publishResult = { revision, draft: { ...draft, publishedRevisionId: revision.id } };
const rollbackResult = { revision, draft };

function client() {
  const os = implement(appContract).$context<{ actor: Actor | null }>();
  const authed = os.use(async ({ context, next }) => {
    if (!context.actor) throw new ORPCError("UNAUTHORIZED");
    return next({ context: { ...context, actor: context.actor } });
  });
  const routes = botsRoutes({ deps: { prisma }, authed } as unknown as RouterContext);
  return createRouterClient(routes as unknown as ReturnType<typeof createRouter>, {
    context: { actor },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createBotRevisionService.mockReturnValue({
    initializeDraft: mocks.initializeDraft,
    getDraft: mocks.getDraft,
    updateDraft: mocks.updateDraft,
    resetDraft: mocks.resetDraft,
    listRevisions: mocks.listRevisions,
    getRevision: mocks.getRevision,
    publish: mocks.publish,
    rollback: mocks.rollback,
  });
  mocks.initializeDraft.mockResolvedValue(draft);
  mocks.getDraft.mockResolvedValue(draft);
  mocks.updateDraft.mockResolvedValue(draft);
  mocks.resetDraft.mockResolvedValue(draft);
  mocks.listRevisions.mockResolvedValue([revision]);
  mocks.getRevision.mockResolvedValue(revision);
  mocks.publish.mockResolvedValue(publishResult);
  mocks.rollback.mockResolvedValue(rollbackResult);
});

describe("bot draft and revision routes", () => {
  it("delegates every draft operation to the service with the authenticated actor and input", async () => {
    const rpc = client();
    const update = { botId: "bot-1", expectedRevisionCounter: 1, config };
    const reset = { botId: "bot-1", expectedRevisionCounter: 1 };

    await expect(rpc.bots.draft.initialize({ botId: "bot-1" })).resolves.toEqual(draft);
    await expect(rpc.bots.draft.get({ botId: "bot-1" })).resolves.toEqual(draft);
    await expect(rpc.bots.draft.update(update)).resolves.toEqual(draft);
    await expect(rpc.bots.draft.reset(reset)).resolves.toEqual(draft);

    expect(mocks.createBotRevisionService).toHaveBeenCalledExactlyOnceWith(prisma);
    expect(mocks.initializeDraft).toHaveBeenCalledExactlyOnceWith(actor, { botId: "bot-1" });
    expect(mocks.getDraft).toHaveBeenCalledExactlyOnceWith(actor, { botId: "bot-1" });
    expect(mocks.updateDraft).toHaveBeenCalledExactlyOnceWith(actor, update);
    expect(mocks.resetDraft).toHaveBeenCalledExactlyOnceWith(actor, reset);
  });

  it("delegates revision reads to the service", async () => {
    const rpc = client();

    await expect(rpc.bots.revisions.list({ botId: "bot-1" })).resolves.toEqual([revision]);
    await expect(
      rpc.bots.revisions.get({ botId: "bot-1", revisionId: "revision-1" }),
    ).resolves.toEqual(revision);

    expect(mocks.listRevisions).toHaveBeenCalledExactlyOnceWith(actor, { botId: "bot-1" });
    expect(mocks.getRevision).toHaveBeenCalledExactlyOnceWith(actor, {
      botId: "bot-1",
      revisionId: "revision-1",
    });
  });

  it("delegates publish and rollback with their optimistic and idempotency inputs", async () => {
    const rpc = client();
    const publish = {
      botId: "bot-1",
      expectedRevisionCounter: 1,
      expectedPublishedRevisionId: null,
      idempotencyKey: "publish-once",
      changeSummary: "Ready",
      acknowledgedIssueCodes: ["floating_skill_version"],
    };
    const rollback = {
      botId: "bot-1",
      targetRevisionId: "revision-1",
      expectedPublishedRevisionId: "revision-2",
      idempotencyKey: "rollback-once",
      acknowledgedIssueCodes: [],
    };

    await expect(rpc.bots.publish(publish)).resolves.toEqual(publishResult);
    await expect(rpc.bots.rollback(rollback)).resolves.toEqual(rollbackResult);
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(actor, publish);
    expect(mocks.rollback).toHaveBeenCalledExactlyOnceWith(actor, rollback);
  });
});

import type { PrismaClient } from "@ella/db";
import { describe, expect, it } from "vitest";
import {
  createWidgetConnections,
  WidgetSettingsRefusedError,
  widgetOriginsFrom,
} from "./widget-connections.js";

const OWNER = { userId: "owner-1", spaceId: "space-1", botId: "bot-1" };

type Row = Record<string, unknown>;

/** Only the calls the service makes, so a test states exactly what the database answered. */
function fakePrisma(input: { bot?: Row | null; installation?: Row | null } = {}) {
  const state = {
    installation: input.installation ?? null,
    deleted: [] as string[],
    created: [] as Row[],
    updated: [] as Row[],
  };
  const prisma = {
    bot: {
      findFirst: async ({ where }: { where: { id: string; spaceId: string; userId: string } }) =>
        input.bot === null
          ? null
          : {
              id: where.id,
              name: "Support",
              spaceId: where.spaceId,
              userId: where.userId,
            },
    },
    messagingInstallation: {
      findUnique: async () => state.installation,
      upsert: async ({
        create,
        update,
        where,
      }: {
        create: Row;
        update: Row;
        where: { provider_workspaceId: { workspaceId: string } };
      }) => {
        if (state.installation) {
          Object.assign(state.installation, update);
          state.updated.push(update);
          return state.installation;
        }
        const row: Row = { id: "connection-1", ...create };
        state.installation = row;
        state.created.push({ ...create, workspaceId: where.provider_workspaceId.workspaceId });
        return row;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        state.deleted.push(where.id);
        state.installation = null;
        return { id: where.id };
      },
    },
  };
  return { prisma: prisma as unknown as PrismaClient, state };
}

describe("widgetOriginsFrom", () => {
  it("keeps scheme, host and port, and drops a path a browser never sends", () => {
    expect(widgetOriginsFrom(["https://example.test/chat?x=1", "http://localhost:3000"])).toEqual([
      "https://example.test",
      "http://localhost:3000",
    ]);
  });

  it("keeps the first of two addresses for the same site", () => {
    expect(widgetOriginsFrom(["https://example.test", "https://EXAMPLE.test/"])).toEqual([
      "https://example.test",
    ]);
  });

  it("refuses a value the browser could never send as an origin", () => {
    for (const value of ["example.test", "ftp://example.test", "https://user:pw@example.test", ""])
      expect(() => widgetOriginsFrom([value])).toThrow(WidgetSettingsRefusedError);
  });

  it("refuses more sites than one chat may be embedded on", () => {
    const many = Array.from({ length: 21 }, (_, index) => `https://site-${index}.test`);
    expect(() => widgetOriginsFrom(many)).toThrow(WidgetSettingsRefusedError);
  });
});

describe("createWidgetConnections", () => {
  it("answers nothing for a bot that has no widget yet", async () => {
    const { prisma } = fakePrisma();
    await expect(createWidgetConnections({ prisma }).get(OWNER)).resolves.toBeNull();
  });

  it("creates one connection for the bot, holding the normalized sites and no credential", async () => {
    const { prisma, state } = fakePrisma();
    await expect(
      createWidgetConnections({ prisma }).save({
        ...OWNER,
        origins: ["https://example.test/", "https://example.test"],
      }),
    ).resolves.toEqual({
      connectionId: "connection-1",
      botId: "bot-1",
      origins: ["https://example.test"],
    });
    expect(state.created).toEqual([
      expect.objectContaining({
        provider: "web_widget",
        workspaceId: "bot-1",
        workspaceName: "Support",
        spaceId: "space-1",
        userId: "owner-1",
        botId: "bot-1",
        widgetOrigins: ["https://example.test"],
      }),
    ]);
    expect(state.created[0]).not.toHaveProperty("ciphertext");
  });

  it("replaces the sites of a connection that already exists", async () => {
    const { prisma, state } = fakePrisma({
      installation: { id: "connection-1", botId: "bot-1", spaceId: "space-1", userId: "owner-1" },
    });
    await expect(
      createWidgetConnections({ prisma }).save({ ...OWNER, origins: ["https://new.test"] }),
    ).resolves.toEqual({
      connectionId: "connection-1",
      botId: "bot-1",
      origins: ["https://new.test"],
    });
    expect(state.created).toEqual([]);
  });

  it("removes the connection once no site is left", async () => {
    const { prisma, state } = fakePrisma({
      installation: { id: "connection-1", botId: "bot-1", spaceId: "space-1", userId: "owner-1" },
    });
    await expect(
      createWidgetConnections({ prisma }).save({ ...OWNER, origins: [] }),
    ).resolves.toBeNull();
    expect(state.deleted).toEqual(["connection-1"]);
  });

  it("refuses a bot the caller does not own in the space they are acting in", async () => {
    const { prisma, state } = fakePrisma({ bot: null });
    await expect(
      createWidgetConnections({ prisma }).save({ ...OWNER, origins: ["https://example.test"] }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "widget_settings_not_found" });
    expect(state.created).toEqual([]);
  });

  it("refuses a connection another member owns instead of taking it over", async () => {
    const { prisma, state } = fakePrisma({
      installation: { id: "connection-1", botId: "bot-1", spaceId: "space-2", userId: "owner-2" },
    });
    await expect(
      createWidgetConnections({ prisma }).save({ ...OWNER, origins: ["https://example.test"] }),
    ).rejects.toMatchObject({ code: "widget_settings_not_found" });
    expect(state.updated).toEqual([]);
  });
});

import type { Actor } from "@ella/contracts";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it } from "vitest";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";

const adminId = "admin-user";
const memberId = "member-user";

function actor(id: string, email: string): Actor {
  return { spaceId: `space-${id}`, userId: id, email, isDeploymentOwner: false };
}

const admin = actor(adminId, "admin@example.test");
const member = actor(memberId, "member@example.test");

function setup() {
  const plugins: Array<Record<string, unknown>> = [];
  let settings: Record<string, unknown> | null = null;
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        email: where.id === adminId ? admin.email : member.email,
        emailVerified: true,
      }),
    },
    adminGrant: { findUnique: async () => null },
    pluginSubmission: {
      count: async () => 0,
      findMany: async () => [],
    },
    deploymentPlugin: {
      count: async (args?: { where?: { enabled?: boolean } }) =>
        args?.where?.enabled === undefined
          ? plugins.length
          : plugins.filter((row) => row.enabled === args.where?.enabled).length,
      findMany: async (args?: { where?: { enabled?: boolean } }) =>
        args?.where?.enabled === undefined
          ? plugins
          : plugins.filter((row) => row.enabled === args.where?.enabled),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `plugin-${plugins.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        plugins.push(row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = plugins.find((item) => item.id === where.id);
        if (!row) throw Object.assign(new Error("missing"), { code: "P2025" });
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      deleteMany: async ({ where }: { where: { id: string } }) => {
        const index = plugins.findIndex((item) => item.id === where.id);
        if (index >= 0) plugins.splice(index, 1);
        return { count: index >= 0 ? 1 : 0 };
      },
    },
    deploymentSettings: {
      findUnique: async () => settings,
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: object }) => {
        settings = { ...(settings ?? create), ...update };
        return settings;
      },
    },
  };
  const router = createRouter({
    prisma: prisma as never,
    env: {
      webOrigin: "http://localhost:5173",
      defaultProvider: "fake",
      defaultModel: "fake",
      adminEmails: [admin.email],
    },
    dataDir: "/tmp/admin-plugins-rpc-test",
  } as unknown as RouterDeps);
  return {
    client: (current: Actor | null) => createRouterClient(router, { context: { actor: current } }),
  };
}

describe("admin plugin RPC", () => {
  it("keeps every admin call to admins", async () => {
    const { client } = setup();
    await expect(client(member).admin.plugins.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(client(member).admin.settings.get()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(client(member).admin.overview()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lists a deployment plugin in the marketplace", async () => {
    const { client } = setup();
    const created = await client(admin).admin.plugins.create({
      displayName: "Team Notes",
      source: "https://github.com/example/plugins#notes",
    });
    expect(created).toMatchObject({ name: "team-notes", enabled: true });
    const catalog = await client(member).marketplace.catalog({ query: "notes" });
    expect(catalog.entries.map((entry) => [entry.registry, entry.displayName])).toEqual([
      ["Deployment", "Team Notes"],
    ]);
  });

  it("refuses a source that is not a public GitHub repository", async () => {
    const { client } = setup();
    await expect(
      client(admin).admin.plugins.create({
        displayName: "Local",
        source: "https://git.example.com/team/plugin",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client(admin).admin.plugins.create({
        displayName: "Plain",
        source: "http://github.com/example/plugin",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("preserves installed plugins and their normalized sources across settings changes", async () => {
    const { client } = setup();
    const created = await client(admin).admin.plugins.create({
      displayName: "Team Notes",
      source: "https://github.com/example/plugins#notes",
      description: "Shared notes",
    });
    await client(admin).admin.settings.update({ marketplaceEnabled: false });
    const updated = await client(admin).admin.plugins.update({
      id: created.id,
      plugin: {
        displayName: "Team Notes",
        source: "https://github.com/example/plugins#notes",
        description: "Shared notes",
        enabled: false,
      },
    });
    expect(updated).toMatchObject({ id: created.id, source: created.source, enabled: false });
    await expect(client(admin).admin.plugins.list()).resolves.toEqual([updated]);
    await expect(client(admin).admin.settings.get()).resolves.toEqual({
      marketplaceEnabled: false,
      githubInstallEnabled: true,
    });
    const hidden = await client(member).marketplace.catalog({ query: "notes" });
    expect(hidden.entries).toEqual([]);
  });

  it("saves the deployment's marketplace switches", async () => {
    const { client } = setup();
    await expect(
      client(admin).admin.settings.update({ marketplaceEnabled: false }),
    ).resolves.toEqual({ marketplaceEnabled: false, githubInstallEnabled: true });
    await expect(client(admin).admin.settings.get()).resolves.toEqual({
      marketplaceEnabled: false,
      githubInstallEnabled: true,
    });
  });
});

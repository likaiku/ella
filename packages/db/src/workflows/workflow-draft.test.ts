import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_WORKFLOW_QUOTA } from "@ella/core";
import { describe, expect, it } from "vitest";
import {
  createWorkflowDraft,
  publishWorkflowDraft,
  readWorkflowDefinition,
  updateWorkflowDraft,
} from "./workflow-api.js";

const migrationsDir = fileURLToPath(new URL("../../prisma/migrations", import.meta.url));

const definition = {
  schemaVersion: 1,
  nodes: [
    { nodeKey: "start", type: "agent", config: { prompt: "hi" } },
    { nodeKey: "end", type: "end", config: {} },
  ],
  edges: [{ source: "start", target: "end" }],
};

type DefinitionRow = {
  id: string;
  spaceId: string;
  userId: string;
  name: string;
  draftDefinition: unknown;
  draftDigest: string;
};

type VersionRow = {
  id: string;
  spaceId: string;
  workflowDefinitionId: string;
  versionNumber: number;
  schemaVersion: number;
  definition: unknown;
  definitionDigest: string;
  status: string;
  createdByUserId: string;
  publishedAt?: Date;
};

function draftStore() {
  const definitions: DefinitionRow[] = [];
  const versions: VersionRow[] = [];
  let next = 0;
  const versionUpdates: unknown[] = [];
  const tx = {
    workflowDefinition: {
      create: async ({ data }: { data: Omit<DefinitionRow, "id"> }) => {
        next += 1;
        const row = { id: `def-${next}`, ...data };
        definitions.push(row);
        return { id: row.id };
      },
      update: async ({
        where,
        data,
      }: {
        where: { id_spaceId: { id: string; spaceId: string } };
        data: Partial<DefinitionRow>;
      }) => {
        const row = definitions.find(
          (item) => item.id === where.id_spaceId.id && item.spaceId === where.id_spaceId.spaceId,
        );
        if (!row) throw new Error("definition not found");
        Object.assign(row, data);
        return row;
      },
      findFirst: async ({ where }: { where: { id: string; spaceId: string } }) => {
        const row = definitions.find(
          (item) => item.id === where.id && item.spaceId === where.spaceId,
        );
        if (!row) return null;
        return {
          ...row,
          versions: versions
            .filter((item) => item.workflowDefinitionId === row.id && item.spaceId === row.spaceId)
            .sort((left, right) => right.versionNumber - left.versionNumber),
        };
      },
    },
    workflowVersion: {
      create: async ({ data }: { data: Omit<VersionRow, "id"> }) => {
        next += 1;
        const row = { id: `ver-${next}`, ...data };
        versions.push(row);
        return { id: row.id, versionNumber: row.versionNumber };
      },
      findFirst: async ({
        where,
        orderBy,
      }: {
        where: { spaceId: string; workflowDefinitionId: string; status?: string };
        orderBy?: { versionNumber: "desc" };
      }) => {
        const matches = versions
          .filter(
            (item) =>
              item.spaceId === where.spaceId &&
              item.workflowDefinitionId === where.workflowDefinitionId &&
              (where.status === undefined || item.status === where.status),
          )
          .sort((left, right) =>
            orderBy?.versionNumber === "desc" ? right.versionNumber - left.versionNumber : 0,
          );
        return matches[0] ? { ...matches[0] } : null;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id_spaceId: { id: string; spaceId: string } };
        data: Partial<VersionRow>;
      }) => {
        const row = versions.find(
          (item) => item.id === where.id_spaceId.id && item.spaceId === where.id_spaceId.spaceId,
        );
        if (!row) throw new Error("version not found");
        versionUpdates.push(data);
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Pick<VersionRow, "id" | "spaceId" | "status" | "definitionDigest">;
        data: Partial<VersionRow>;
      }) => {
        const row = versions.find(
          (item) =>
            item.id === where.id &&
            item.spaceId === where.spaceId &&
            item.status === where.status &&
            item.definitionDigest === where.definitionDigest,
        );
        if (!row) return { count: 0 };
        versionUpdates.push(data);
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
  return {
    definitions,
    versions,
    versionUpdates,
    prisma: {
      $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
      ...tx,
    },
  };
}

describe("workflow draft migration", () => {
  const committed = readFileSync(
    path.join(migrationsDir, "20270101230000_workflow_tables", "migration.sql"),
    "utf8",
  );
  const successor = readFileSync(
    path.join(migrationsDir, "20270102120000_workflow_draft_revision", "migration.sql"),
    "utf8",
  );

  it("leaves the committed workflow migration and its columns in place", () => {
    const duplicate = readFileSync(
      path.join(migrationsDir, "20270101270000_workflow_tables", "migration.sql"),
      "utf8",
    );
    expect(duplicate).not.toMatch(/\bCREATE\s+TABLE\b/i);
    expect(duplicate).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
    expect(committed).toContain("CREATE FUNCTION workflow_versions_immutable()");
    expect(committed).toContain('"userId" TEXT NOT NULL');
    expect(committed).toContain('"draftDefinition" JSONB NOT NULL');
    expect(committed).toContain('"draftDigest" TEXT NOT NULL');
    expect(committed).toContain('"versionNumber" INTEGER NOT NULL');
    expect(committed).toContain('"schemaVersion" INTEGER NOT NULL');
    expect(committed).toContain('"createdByUserId" TEXT NOT NULL');
    expect(successor).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
    expect(successor).not.toMatch(/\bRENAME\b/i);
    expect(successor).not.toMatch(/\bALTER\s+TABLE\b/i);
    expect(successor).toContain("CREATE OR REPLACE FUNCTION workflow_versions_immutable()");
    expect(successor).toContain("OLD.status = 'draft' AND NEW.status = 'draft'");
    expect(successor).not.toContain("workflow_version_immutable");
  });
});

describe("workflow draft create, read, update, and publish", () => {
  it("writes the committed definition and version columns", async () => {
    const store = draftStore();
    const created = await createWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      userId: "user-1",
      name: "Intake",
      definition,
    });
    expect(created).toMatchObject({ revision: 1, status: "draft" });
    expect(store.definitions[0]).toMatchObject({
      spaceId: "space-1",
      userId: "user-1",
      name: "Intake",
      draftDigest: created.digest,
    });
    expect(store.definitions[0]).not.toHaveProperty("createdByUserId");
    expect(store.versions[0]).toMatchObject({
      versionNumber: 1,
      schemaVersion: 1,
      status: "draft",
      createdByUserId: "user-1",
      definitionDigest: created.digest,
    });
    expect(store.versions[0]).not.toHaveProperty("revision");
    expect(store.definitions[0]?.draftDefinition).toEqual(store.versions[0]?.definition);

    const read = await readWorkflowDefinition(store.prisma as never, {
      spaceId: "space-1",
      definitionId: created.id,
    });
    expect(read).toMatchObject({
      createdByUserId: "user-1",
      latestRevision: 1,
      latestStatus: "draft",
      digest: created.digest,
    });
  });

  it("refuses a draft with more nodes than the Space allows", async () => {
    const store = draftStore();
    await expect(
      createWorkflowDraft(store.prisma as never, {
        spaceId: "space-1",
        userId: "user-1",
        name: "Too large",
        definition,
        quota: { ...DEFAULT_WORKFLOW_QUOTA, maxNodes: 1 },
      }),
    ).rejects.toMatchObject({ code: "workflow.quota.nodes" });
    expect(store.definitions).toHaveLength(0);
    expect(store.versions).toHaveLength(0);
  });

  it("updates a draft in both committed copies and publishes without rewriting the snapshot", async () => {
    const store = draftStore();
    const created = await createWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      userId: "user-1",
      name: "Intake",
      definition,
    });
    const renamed = {
      ...definition,
      nodes: [
        { nodeKey: "start", type: "agent", config: { prompt: "hello" } },
        definition.nodes[1],
      ],
    };
    const updated = await updateWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      definitionId: created.id,
      name: "Intake renamed",
      definition: renamed,
    });
    expect(updated.revision).toBe(1);
    expect(updated.digest).not.toBe(created.digest);
    expect(store.versionUpdates[0]).toEqual({
      definition: store.versions[0]?.definition,
      definitionDigest: updated.digest,
    });
    expect(store.definitions[0]).toMatchObject({
      name: "Intake renamed",
      draftDigest: updated.digest,
    });

    const published = await publishWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      definitionId: created.id,
    });
    expect(published).toMatchObject({
      versionId: created.versionId,
      digest: updated.digest,
      status: "published",
    });
    expect(store.versionUpdates[1]).toMatchObject({ status: "published" });
    expect(store.versionUpdates[1]).not.toHaveProperty("definition");
    expect(store.versions[0]?.definitionDigest).toBe(updated.digest);

    await expect(
      updateWorkflowDraft(store.prisma as never, {
        spaceId: "space-1",
        definitionId: created.id,
        name: "After publish",
      }),
    ).rejects.toMatchObject({ code: "workflow.version.immutable" });
    expect(store.definitions[0]?.name).toBe("Intake renamed");
  });

  it("revalidates a stored draft before publishing it", async () => {
    const store = draftStore();
    const created = await createWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      userId: "user-1",
      name: "Intake",
      definition,
    });
    store.versions[0]!.definition = {
      ...definition,
      nodes: [
        {
          nodeKey: "start",
          type: "approval",
          config: { riskLevel: "NOT_A_BUSINESS_RISK" },
        },
        definition.nodes[1],
      ],
    };

    await expect(
      publishWorkflowDraft(store.prisma as never, {
        spaceId: "space-1",
        definitionId: created.id,
      }),
    ).rejects.toMatchObject({ code: "workflow.definition.invalid" });
    expect(store.versions[0]?.status).toBe("draft");
    expect(store.versionUpdates).toHaveLength(0);
  });

  it.each([
    {
      nodeType: "condition",
      config: { when: { op: "eval", path: "input" } },
    },
    {
      nodeType: "transform",
      config: { set: { name: "{{customer}} extra" } },
    },
  ] as const)("rejects a stored $nodeType expression that cannot execute", async (scenario) => {
    const store = draftStore();
    const created = await createWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      userId: "user-1",
      name: "Intake",
      definition,
    });
    store.versions[0]!.definition = {
      ...definition,
      nodes: [
        { nodeKey: "start", type: scenario.nodeType, config: scenario.config },
        definition.nodes[1],
      ],
    };

    await expect(
      publishWorkflowDraft(store.prisma as never, {
        spaceId: "space-1",
        definitionId: created.id,
      }),
    ).rejects.toMatchObject({ code: "workflow.definition.invalid" });
    expect(store.versions[0]?.status).toBe("draft");
    expect(store.versionUpdates).toHaveLength(0);
  });

  it("rejects a v2 reference to an ancestor when publishing", async () => {
    const store = draftStore();
    const v2 = {
      ...definition,
      ioVersion: 2 as const,
      nodes: [
        definition.nodes[0]!,
        {
          nodeKey: "middle",
          type: "transform",
          config: { set: { value: "{{ run.input.customer }}" } },
        },
        {
          nodeKey: "last",
          type: "transform",
          config: { set: { value: "{{ nodes.start.output.text }}" } },
        },
      ],
      edges: [
        { source: "start", target: "middle" },
        { source: "middle", target: "last" },
      ],
    };
    const created = await createWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      userId: "user-1",
      name: "Intake",
      definition: v2,
    });
    store.versions[0]!.definition = v2;

    await expect(
      publishWorkflowDraft(store.prisma as never, {
        spaceId: "space-1",
        definitionId: created.id,
      }),
    ).rejects.toMatchObject({
      code: "workflow.definition.invalid",
      message: expect.stringContaining("direct predecessor"),
    });
  });

  it("publishes only once when two requests read the same draft", async () => {
    const store = draftStore();
    const created = await createWorkflowDraft(store.prisma as never, {
      spaceId: "space-1",
      userId: "user-1",
      name: "Intake",
      definition,
    });
    const input = { spaceId: "space-1", definitionId: created.id };
    const results = await Promise.allSettled([
      publishWorkflowDraft(store.prisma as never, input),
      publishWorkflowDraft(store.prisma as never, input),
    ]);

    expect(results).toEqual([
      expect.objectContaining({ status: "fulfilled" }),
      expect.objectContaining({
        status: "rejected",
        reason: expect.objectContaining({ code: "workflow.version.changed" }),
      }),
    ]);
  });

  it("rejects a draft that does not parse", async () => {
    const store = draftStore();
    await expect(
      createWorkflowDraft(store.prisma as never, {
        spaceId: "space-1",
        userId: "user-1",
        name: "Bad",
        definition: { schemaVersion: 1, nodes: [], edges: [] },
      }),
    ).rejects.toMatchObject({ code: "workflow.definition.invalid" });
    expect(store.definitions).toHaveLength(0);
  });
});

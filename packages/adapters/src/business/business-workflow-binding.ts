import type { ConnectorTool, JobPublisher, ToolEffect, ToolRisk } from "@ella/adapter-kit";
import { WorkflowExecutionError } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  isPublishedWorkflowVersion,
  JsonColumnMismatchError,
  readJsonColumn,
  readWorkflowQuota,
  reportJsonColumnOnce,
  StoredWorkflowDefinitionSchema,
  startWorkflow,
} from "@ella/db";
import { builtinAgentTools } from "../tools/builtin.tool-definition.js";
import {
  businessWorkflowConnectorTool,
  workflowTriggerBusinessRisk,
} from "./business-workflow.tool-definition.js";

type BindingDb = Pick<PrismaClient, "businessAgentWorkflow">;

const bindingSelect = {
  spaceId: true,
  botId: true,
  enabled: true,
  workflowDefinitionId: true,
  workflowVersionId: true,
  workflowDefinition: { select: { userId: true, spaceId: true, name: true } },
  workflowVersion: {
    select: {
      id: true,
      versionNumber: true,
      status: true,
      spaceId: true,
      workflowDefinitionId: true,
      definitionDigest: true,
      definition: true,
    },
  },
} as const;

type BindingRow = {
  spaceId: string;
  botId: string;
  enabled: boolean;
  workflowDefinitionId: string;
  workflowVersionId: string;
  workflowDefinition: { userId: string; spaceId: string; name: string };
  workflowVersion: {
    id: string;
    versionNumber: number;
    status: string;
    spaceId: string;
    workflowDefinitionId: string;
    definitionDigest: string;
    definition: unknown;
  };
};

export type ApprovedBusinessWorkflow = {
  spaceId: string;
  botId: string;
  definitionId: string;
  workflowVersionId: string;
  versionNumber: number;
  definitionDigest: string;
  ownerUserId: string;
  workflowName: string;
  definition: unknown;
};

const publishedStatus = { in: ["published", "PUBLISHED"] };

/**
 * An enabled binding to the pinned published version in this Space.
 * A draft, a disabled row, or another Space's version is not approved.
 */
export function acceptBusinessWorkflowBinding(
  row: BindingRow | null,
  expected: { spaceId: string; botId: string; definitionId: string; versionNumber: number },
): ApprovedBusinessWorkflow | null {
  if (!row?.enabled) return null;
  if (row.spaceId !== expected.spaceId || row.botId !== expected.botId) return null;
  if (row.workflowDefinitionId !== expected.definitionId) return null;
  const version = row.workflowVersion;
  if (
    row.workflowDefinition.spaceId !== expected.spaceId ||
    version.spaceId !== expected.spaceId ||
    version.workflowDefinitionId !== expected.definitionId ||
    version.id !== row.workflowVersionId ||
    version.versionNumber !== expected.versionNumber ||
    !isPublishedWorkflowVersion(version.status)
  ) {
    return null;
  }
  return {
    spaceId: row.spaceId,
    botId: row.botId,
    definitionId: row.workflowDefinitionId,
    workflowVersionId: version.id,
    versionNumber: version.versionNumber,
    definitionDigest: version.definitionDigest,
    ownerUserId: row.workflowDefinition.userId,
    workflowName: row.workflowDefinition.name,
    definition: version.definition,
  };
}

export async function findApprovedBusinessWorkflow(
  db: BindingDb,
  input: { spaceId: string; botId: string; definitionId: string; versionNumber: number },
): Promise<ApprovedBusinessWorkflow | null> {
  const row = await db.businessAgentWorkflow.findFirst({
    where: {
      spaceId: input.spaceId,
      botId: input.botId,
      enabled: true,
      workflowDefinitionId: input.definitionId,
      workflowVersion: {
        versionNumber: input.versionNumber,
        spaceId: input.spaceId,
        workflowDefinitionId: input.definitionId,
        status: publishedStatus,
      },
    },
    select: bindingSelect,
  });
  return acceptBusinessWorkflowBinding(row, input);
}

function builtinManifests(): Map<string, { effect: ToolEffect; risk: ToolRisk }> {
  const manifests = new Map<string, { effect: ToolEffect; risk: ToolRisk }>();
  for (const tool of builtinAgentTools) {
    if (tool.manifest) manifests.set(tool.name, tool.manifest);
  }
  return manifests;
}

/** Tools for enabled bindings whose pinned version is still published in this Space. */
export async function businessWorkflowTools(
  prisma: PrismaClient,
  scope: { spaceId: string; botId: string },
): Promise<ConnectorTool[]> {
  const table = prisma.businessAgentWorkflow;
  if (!table?.findMany) return [];
  const rows = await table.findMany({
    where: {
      spaceId: scope.spaceId,
      botId: scope.botId,
      enabled: true,
      workflowVersion: { spaceId: scope.spaceId, status: publishedStatus },
    },
    select: bindingSelect,
  });
  const manifests = builtinManifests();
  const tools: ConnectorTool[] = [];
  for (const row of rows) {
    const approved = acceptBusinessWorkflowBinding(row, {
      spaceId: scope.spaceId,
      botId: scope.botId,
      definitionId: row.workflowDefinitionId,
      versionNumber: row.workflowVersion.versionNumber,
    });
    if (!approved) continue;
    let definition: ReturnType<typeof StoredWorkflowDefinitionSchema.parse>;
    try {
      definition = readJsonColumn(
        StoredWorkflowDefinitionSchema,
        approved.definition,
        { table: "workflow_versions", column: "definition", id: approved.workflowVersionId },
        "reject",
      );
    } catch (error) {
      if (error instanceof JsonColumnMismatchError) {
        reportJsonColumnOnce("Stored business workflow definition is invalid", error.row);
        continue;
      }
      throw error;
    }
    tools.push(
      businessWorkflowConnectorTool({
        definitionId: approved.definitionId,
        versionNumber: approved.versionNumber,
        versionId: approved.workflowVersionId,
        workflowName: approved.workflowName,
        risk: workflowTriggerBusinessRisk(definition, manifests),
        inputSchema: definition.inputSchema,
      }),
    );
  }
  return tools;
}

/**
 * Starts the pinned published version through the workflow domain start.
 * The run user is the attribution. This does not execute nodes itself.
 */
export async function startBoundBusinessWorkflow(
  deps: { prisma: PrismaClient; jobs: Pick<JobPublisher, "enqueue" | "enqueueIn"> },
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    runId: string;
    definitionId: string;
    versionNumber: number;
    input?: unknown;
  },
) {
  const approved = await findApprovedBusinessWorkflow(deps.prisma, input);
  if (!approved) {
    throw new WorkflowExecutionError(
      "FORBIDDEN",
      "Workflow access was denied",
      "workflow.forbidden",
    );
  }
  return startWorkflow(deps, {
    spaceId: input.spaceId,
    userId: input.userId,
    versionId: approved.workflowVersionId,
    input: input.input,
    sourceRunId: input.runId,
    quota: await readWorkflowQuota(deps.prisma, input.spaceId),
  });
}

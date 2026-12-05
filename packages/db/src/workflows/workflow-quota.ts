import type { WorkflowQuota } from "@ella/core";
import { resolveWorkflowQuota, WorkflowExecutionError, WorkflowQuotaSchema } from "@ella/core";
import { readJsonColumn } from "../database/json-column.js";
import type { PrismaClient } from "../generated/prisma/client.js";

type QuotaDb = Pick<PrismaClient, "space">;

/**
 * The limits one Space runs under: its own JSON override, else its organization's, else the
 * rollout defaults. An unreadable override falls back to the next level rather than failing.
 */
export async function readWorkflowQuota(prisma: QuotaDb, spaceId: string): Promise<WorkflowQuota> {
  const space = await prisma.space.findUnique({
    where: { id: spaceId },
    select: {
      workflowQuota: true,
      organization: { select: { id: true, workflowQuota: true } },
    },
  });
  if (!space) {
    throw new WorkflowExecutionError("NOT_FOUND", "Space was not found");
  }
  return resolveWorkflowQuota(
    readJsonColumn(
      WorkflowQuotaSchema,
      space.organization.workflowQuota,
      { table: "organization", column: "workflowQuota", id: space.organization.id },
      { fallback: {} },
    ),
    readJsonColumn(
      WorkflowQuotaSchema,
      space.workflowQuota,
      { table: "space", column: "workflowQuota", id: spaceId },
      { fallback: {} },
    ),
  );
}

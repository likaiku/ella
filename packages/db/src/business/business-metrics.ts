import type { Actor, BusinessMetric, BusinessMetrics } from "@ella/contracts";
import type { PrismaClient } from "../database/client.js";

interface SpaceMetrics {
  callVolume: number;
  failureRate: number | null;
  averageHandlingMs: number | null;
  firstResponseMs: number | null;
  taskCompletionRate: number | null;
  humanTakeoverRate: number | null;
  toolSuccessRate: number | null;
  approvalWaitMs: number | null;
  costPerTask: number | null;
  satisfaction: number | null;
}

function metric(source: string, value: number | null): BusinessMetric {
  return value === null
    ? { source, availability: "unavailable", reason: "no_observations" }
    : { source, availability: "available", value };
}

/** All aggregates observe the same tenant-scoped PostgreSQL snapshot. */
export async function businessMetrics(
  db: Pick<PrismaClient, "$queryRaw">,
  { spaceId }: Pick<Actor, "spaceId">,
): Promise<BusinessMetrics> {
  const [row] = await db.$queryRaw<[SpaceMetrics]>`
    WITH space_runs AS (
      SELECT id, status, "taskId", "createdAt", "completedAt", "firstResponseAt", "sourceMessageId"
      FROM runs WHERE "spaceId" = ${spaceId}
    ), run_metrics AS (
      SELECT count(*)::float8 AS "callVolume",
        avg((r.status = 'failed')::int) FILTER (WHERE r.status IN ('completed','failed')) AS "failureRate",
        avg(greatest(0, extract(epoch FROM (r."completedAt" - coalesce(m."createdAt", r."createdAt"))) * 1000))
          FILTER (WHERE r."completedAt" IS NOT NULL) AS "averageHandlingMs",
        avg(greatest(0, extract(epoch FROM (r."firstResponseAt" - coalesce(m."createdAt", r."createdAt"))) * 1000))
          FILTER (WHERE r."firstResponseAt" IS NOT NULL) AS "firstResponseMs"
      FROM space_runs r LEFT JOIN messages m ON m.id = r."sourceMessageId"
    ), work_items AS (
      SELECT bool_or(status = 'completed') AS completed FROM space_runs GROUP BY "taskId"
      UNION ALL
      SELECT status IN ('done','closed') FROM tickets WHERE "spaceId" = ${spaceId}
    ), task_costs AS (
      SELECT sum(u."costUsd") AS cost FROM space_runs r
      LEFT JOIN usage_records u ON coalesce(u."runId", u."parentRunId") = r.id AND u."spaceId" = ${spaceId}
      GROUP BY r."taskId" HAVING count(*) = count(u."costUsd")
    ), effect_metrics AS (
      SELECT avg("toolSucceeded"::int) FILTER (WHERE status = 'completed') AS "toolSuccessRate",
        avg(greatest(0, extract(epoch FROM ("approvedAt" - "createdAt")) * 1000))
          FILTER (WHERE "approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL) AS "approvalWaitMs"
      FROM external_effects WHERE "spaceId" = ${spaceId} AND "runId" IN (SELECT id FROM space_runs)
    )
    SELECT "callVolume", "failureRate"::float8, "averageHandlingMs"::float8, "firstResponseMs"::float8,
      (SELECT avg(completed::int)::float8 FROM work_items) AS "taskCompletionRate",
      (SELECT avg("hasHumanTakeover"::int)::float8 FROM external_conversations
        WHERE "spaceId" = ${spaceId}) AS "humanTakeoverRate",
      "toolSuccessRate"::float8, "approvalWaitMs"::float8,
      (SELECT avg(cost)::float8 FROM task_costs) AS "costPerTask",
      (SELECT avg(rating)::float8 FROM satisfaction_ratings WHERE "spaceId" = ${spaceId}) AS satisfaction
    FROM run_metrics CROSS JOIN effect_metrics
  `;
  return {
    spaceId,
    generatedAt: new Date().toISOString(),
    callVolume: metric("run", row.callVolume),
    failureRate: metric("run", row.failureRate),
    averageHandlingMs: metric("run", row.averageHandlingMs),
    firstResponseMs: metric("run", row.firstResponseMs),
    taskCompletionRate: metric("ticket_and_run", row.taskCompletionRate),
    humanTakeoverRate: metric("external_conversation", row.humanTakeoverRate),
    toolSuccessRate: metric("external_effect", row.toolSuccessRate),
    approvalWaitMs: metric("external_effect", row.approvalWaitMs),
    costPerTask: metric("usage_record", row.costPerTask),
    satisfaction: metric("user_rating", row.satisfaction),
  };
}

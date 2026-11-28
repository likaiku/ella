import type { RunToolPolicySnapshot } from "@ella/adapter-kit";
import { RunToolPolicySnapshotSchema } from "@ella/adapter-kit";
import { approvalModeFromPreference } from "@ella/core";
import { findAutoReviewPreference, listApprovalRules } from "../bots/approval-settings.js";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { JsonColumnMismatchError, readJsonColumn } from "../database/json-column.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { lockSpaceSettings, settingsTarget } from "../spaces/space-settings.js";

export class RunToolPolicyError extends Error {}

type Scope = { userId: string; spaceId: string };
type PolicyRow = { table: "runs"; column: "policySnapshot"; id: string };

export async function resolveRunToolPolicy(
  prisma: PrismaClient,
  scope: Scope,
  botId: string,
  capturedAt = new Date(),
): Promise<RunToolPolicySnapshot> {
  return withTransactionRetry(() =>
    prisma.$transaction(
      async (tx) => {
        await lockSpaceSettings(tx, scope);
        const target = await settingsTarget(tx, scope, "confirmations");
        const [rules, preference] = await Promise.all([
          listApprovalRules(tx, scope, target),
          findAutoReviewPreference(tx, scope, target),
        ]);
        return RunToolPolicySnapshotSchema.parse({
          policyVersion: 1,
          actorUserId: scope.userId,
          botId,
          approvalMode: approvalModeFromPreference({
            enabled: preference?.enabled ?? true,
            skipApprovals: preference?.skipApprovals ?? false,
          }),
          rules: rules.map((rule) => ({
            id: rule.id,
            effect: rule.effect,
            matchKind: rule.matchKind,
            matchValue: rule.matchValue,
            createdAt: rule.createdAt.toISOString(),
          })),
          capturedAt: capturedAt.toISOString(),
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
}

export async function freezeRunToolPolicy(
  prisma: PrismaClient,
  scope: Scope & { runId: string; botId: string },
  leaseOwner: string,
  leaseFence: number,
  snapshot: RunToolPolicySnapshot,
): Promise<RunToolPolicySnapshot> {
  const written = await prisma.run.updateMany({
    where: {
      id: scope.runId,
      userId: scope.userId,
      botId: scope.botId,
      status: "running",
      leaseOwner,
      leaseFence,
      policySnapshot: { equals: Prisma.DbNull },
    },
    data: { policySnapshot: snapshot },
  });
  if (written.count === 1) return snapshot;
  const current = await prisma.run.findUnique({
    where: { id: scope.runId },
    select: { policySnapshot: true },
  });
  if (!current?.policySnapshot)
    throw new Error("Run policy snapshot could not be frozen under its lease");
  return readRunToolPolicy(
    current.policySnapshot,
    { table: "runs", column: "policySnapshot", id: scope.runId },
    scope,
    scope.botId,
  );
}

export function readRunToolPolicy(
  value: unknown,
  row: PolicyRow,
  scope?: Scope,
  botId?: string,
): RunToolPolicySnapshot {
  let snapshot: RunToolPolicySnapshot;
  try {
    snapshot = readJsonColumn(RunToolPolicySnapshotSchema, value, row, "reject");
  } catch (error) {
    if (error instanceof JsonColumnMismatchError)
      throw new RunToolPolicyError("Invalid run tool policy snapshot", { cause: error });
    throw error;
  }
  if (
    (scope && snapshot.actorUserId !== scope.userId) ||
    (botId !== undefined && snapshot.botId !== botId)
  ) {
    throw new RunToolPolicyError(
      `Stored runs.policySnapshot of row ${row.id} does not belong to this run`,
    );
  }
  return snapshot;
}

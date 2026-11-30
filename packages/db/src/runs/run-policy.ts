import type { RunToolPolicySnapshot } from "@ella/adapter-kit";
import { RunToolPolicySnapshotSchema } from "@ella/adapter-kit";
import type { ModelRoleSettings } from "@ella/contracts";
import { approvalModeFromPreference } from "@ella/core";
import { findAutoReviewPreference, listApprovalRules } from "../bots/approval-settings.js";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { JsonColumnMismatchError, readJsonColumn } from "../database/json-column.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { appliedModelRole } from "../models/model-roles.js";
import { lockSpaceSettings, settingsTarget } from "../spaces/space-settings.js";

export class RunToolPolicyError extends Error {}

type Scope = { userId: string; spaceId: string };
type PolicyRow = { table: "runs"; column: "policySnapshot"; id: string };
type ApprovalDefaults = {
  deployment: ModelRoleSettings;
  includedApprovalChecker: { provider: string; model: string; included: true } | null;
};
type DelegatedPolicyInput = {
  parentRunId: string;
  parentBotId: string;
  childBotId: string;
  userId: string;
  spaceId: string;
};
type DelegatedPolicyDb = Pick<PrismaClient, "run">;

export async function createDelegatedRunToolPolicySnapshot(
  prisma: PrismaClient,
  input: DelegatedPolicyInput,
): Promise<RunToolPolicySnapshot> {
  return runAsSystem(`inherit Run ${input.parentRunId} tool policy`, () =>
    resolveDelegatedRunToolPolicySnapshot(prisma, input),
  );
}

export async function createDelegatedRunToolPolicySnapshotInTransaction(
  tx: Prisma.TransactionClient,
  input: DelegatedPolicyInput,
): Promise<RunToolPolicySnapshot> {
  return runAsSystemInTransaction(tx, `inherit Run ${input.parentRunId} tool policy`, () =>
    resolveDelegatedRunToolPolicySnapshot(tx, input),
  );
}

async function resolveDelegatedRunToolPolicySnapshot(
  db: DelegatedPolicyDb,
  input: DelegatedPolicyInput,
): Promise<RunToolPolicySnapshot> {
  const parent = await db.run.findFirst({
    where: {
      id: input.parentRunId,
      userId: input.userId,
      spaceId: input.spaceId,
      botId: input.parentBotId,
    },
    select: { policySnapshot: true },
  });
  if (!parent?.policySnapshot)
    throw new RunToolPolicyError("Delegated run has no verifiable parent tool policy");
  const snapshot = readRunToolPolicy(
    parent.policySnapshot,
    { table: "runs", column: "policySnapshot", id: input.parentRunId },
    { userId: input.userId, spaceId: input.spaceId },
    input.parentBotId,
  );
  return RunToolPolicySnapshotSchema.parse({
    ...snapshot,
    botId: input.childBotId,
    capturedAt: new Date().toISOString(),
  });
}

export async function resolveRunToolPolicy(
  prisma: PrismaClient,
  scope: Scope,
  botId: string,
  capturedAt = new Date(),
  approvalDefaults?: ApprovalDefaults,
): Promise<RunToolPolicySnapshot> {
  return withTransactionRetry(() =>
    prisma.$transaction(
      async (tx) => {
        await lockSpaceSettings(tx, scope);
        const target = await settingsTarget(tx, scope, "confirmations");
        const [rules, preference, memberModel] = await Promise.all([
          listApprovalRules(tx, scope, target),
          findAutoReviewPreference(tx, scope, target),
          approvalDefaults ? appliedModelRole(tx, scope, "approval") : Promise.resolve(null),
        ]);
        const deployment = approvalDefaults?.deployment;
        const approvalModel =
          memberModel && deployment
            ? {
                primary: memberModel.primary ?? deployment.primary,
                backups: memberModel.backups.length ? memberModel.backups : deployment.backups,
                primarySource: memberModel.primary
                  ? ("member" as const)
                  : deployment.primary
                    ? ("deployment" as const)
                    : null,
              }
            : undefined;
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
          ...(approvalModel ? { approvalModel } : {}),
          ...(approvalDefaults?.includedApprovalChecker
            ? { includedApprovalChecker: approvalDefaults.includedApprovalChecker }
            : {}),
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

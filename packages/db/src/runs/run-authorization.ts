import type {
  AuthorizationPermissionKey,
  AuthorizationSubject,
  RunAuthorizationSnapshot,
} from "@ella/contracts";
import { RunAuthorizationSnapshotSchema } from "@ella/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  ClientError,
  evaluateAuthorization,
  intersectAuthorizationPermissions,
} from "@ella/core";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { JsonColumnMismatchError, readJsonColumn } from "../database/json-column.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";

export class RunAuthorizationError extends Error {}

export function runInheritsAuthorization(trigger: string | null | undefined): boolean {
  return trigger === BACKGROUND_HELPER_TRIGGER || trigger === "spawn";
}

type Scope = {
  organizationId: string;
  userId: string;
  spaceId: string;
  runId: string;
  botId: string;
};
type SnapshotRow = { table: "runs"; column: "authorizationSnapshot"; id: string };
type DelegatedAuthorizationInput = {
  parentRunId: string;
  parentBotId: string;
  childBotId: string;
  userId: string;
  spaceId: string;
  excludedPermissionKeys?: readonly AuthorizationPermissionKey[];
};
type DelegatedAuthorizationDb = Pick<PrismaClient, "space" | "run"> &
  Parameters<typeof resolveAuthorizationContext>[0];

async function readVerifiedDelegatedParentSnapshot(
  db: DelegatedAuthorizationDb,
  input: DelegatedAuthorizationInput,
  organizationId: string,
): Promise<RunAuthorizationSnapshot> {
  const visited = new Set<string>();
  let parentRunId = input.parentRunId;
  let parentBotId = input.parentBotId;
  let directParentSnapshot: RunAuthorizationSnapshot | undefined;
  while (true) {
    if (visited.has(parentRunId))
      throw new RunAuthorizationError("Delegated run authorization source contains a cycle");
    visited.add(parentRunId);
    const parent = await db.run.findFirst({
      where: { id: parentRunId, userId: input.userId, spaceId: input.spaceId },
      select: {
        botId: true,
        trigger: true,
        delegatedFromRunId: true,
        authorizationSnapshot: true,
      },
    });
    if (!parent || parent.botId !== parentBotId || !parent.authorizationSnapshot)
      throw new RunAuthorizationError("Delegated run has no verifiable parent authorization");
    const snapshot = readRunAuthorizationSnapshot(
      parent.authorizationSnapshot,
      { table: "runs", column: "authorizationSnapshot", id: parentRunId },
      { organizationId, userId: input.userId, spaceId: input.spaceId, botId: parentBotId },
    );
    directParentSnapshot ??= snapshot;
    if (snapshot.delegatedFromRunId) {
      if (
        !runInheritsAuthorization(parent.trigger) ||
        parent.delegatedFromRunId !== snapshot.delegatedFromRunId ||
        !snapshot.parentBotId
      )
        throw new RunAuthorizationError("Delegated run authorization source does not match");
      parentRunId = snapshot.delegatedFromRunId;
      parentBotId = snapshot.parentBotId;
      continue;
    }
    if (
      snapshot.parentBotId ||
      (runInheritsAuthorization(parent.trigger) && parent.delegatedFromRunId)
    )
      throw new RunAuthorizationError("Delegated run authorization has an invalid source");
    return directParentSnapshot;
  }
}

export function createRunAuthorizationSnapshot(
  subject: AuthorizationSubject,
  botId: string,
  capturedAt = new Date(),
): RunAuthorizationSnapshot {
  return RunAuthorizationSnapshotSchema.parse({
    version: 2,
    organizationId: subject.organizationId,
    spaceId: subject.spaceId,
    actorUserId: subject.userId,
    botId,
    roleIds: subject.roleIds,
    departmentIds: subject.departmentIds,
    effectivePermissions: subject.permissions,
    policyVersion: subject.policyVersion,
    capturedAt: capturedAt.toISOString(),
  });
}

export async function freezeRunAuthorization(
  prisma: PrismaClient,
  scope: Scope,
  leaseOwner: string,
  leaseFence: number,
  snapshot: RunAuthorizationSnapshot,
): Promise<RunAuthorizationSnapshot> {
  const written = await prisma.run.updateMany({
    where: {
      id: scope.runId,
      userId: scope.userId,
      space: { organizationId: scope.organizationId },
      spaceId: scope.spaceId,
      botId: scope.botId,
      status: "running",
      leaseOwner,
      leaseFence,
      authorizationSnapshot: { equals: Prisma.DbNull },
    },
    data: { authorizationSnapshot: snapshot },
  });
  if (written.count === 1) return snapshot;
  const current = await prisma.run.findUnique({
    where: { id: scope.runId },
    select: { authorizationSnapshot: true },
  });
  if (!current?.authorizationSnapshot)
    throw new RunAuthorizationError(
      "Run authorization snapshot could not be frozen under its lease",
    );
  return readRunAuthorizationSnapshot(
    current.authorizationSnapshot,
    { table: "runs", column: "authorizationSnapshot", id: scope.runId },
    scope,
  );
}

export async function createDelegatedRunAuthorizationSnapshot(
  prisma: PrismaClient,
  input: DelegatedAuthorizationInput,
): Promise<RunAuthorizationSnapshot> {
  return runAsSystem(
    `inherit Run ${input.parentRunId} authorization for Bot ${input.childBotId}`,
    () => resolveDelegatedRunAuthorizationSnapshot(prisma, input),
  );
}

export async function createDelegatedRunAuthorizationSnapshotInTransaction(
  tx: Prisma.TransactionClient,
  input: DelegatedAuthorizationInput,
): Promise<RunAuthorizationSnapshot> {
  return runAsSystemInTransaction(
    tx,
    `inherit Run ${input.parentRunId} authorization for Bot ${input.childBotId}`,
    () => resolveDelegatedRunAuthorizationSnapshot(tx, input),
  );
}

async function resolveDelegatedRunAuthorizationSnapshot(
  db: DelegatedAuthorizationDb,
  input: DelegatedAuthorizationInput,
): Promise<RunAuthorizationSnapshot> {
  const space = await db.space.findUniqueOrThrow({
    where: { id: input.spaceId },
    select: { organizationId: true },
  });
  const parentSnapshot = await readVerifiedDelegatedParentSnapshot(db, input, space.organizationId);
  const current = await resolveAuthorizationContext(db, {
    userId: input.userId,
    workspaceId: input.spaceId,
    organizationId: space.organizationId,
  });
  if (!current)
    throw new RunAuthorizationError("Delegated run actor no longer belongs to this workspace");
  if (
    current.userId !== parentSnapshot.actorUserId ||
    current.spaceId !== parentSnapshot.spaceId ||
    current.organizationId !== parentSnapshot.organizationId
  )
    throw new RunAuthorizationError("Delegated run authorization subject changed");
  const excludedPermissionKeys = new Set(input.excludedPermissionKeys);
  const effectivePermissions = intersectAuthorizationPermissions(
    current.permissions,
    parentSnapshot.effectivePermissions,
  ).filter((permission) => !excludedPermissionKeys.has(permission.key));
  return RunAuthorizationSnapshotSchema.parse({
    version: 2,
    organizationId: parentSnapshot.organizationId,
    spaceId: parentSnapshot.spaceId,
    actorUserId: parentSnapshot.actorUserId,
    botId: input.childBotId,
    roleIds: current.roleIds,
    departmentIds: current.departmentIds,
    effectivePermissions,
    policyVersion: Math.max(parentSnapshot.policyVersion, current.policyVersion),
    delegatedFromRunId: input.parentRunId,
    parentBotId: parentSnapshot.botId,
    capturedAt: new Date().toISOString(),
  });
}

export async function authorizeApprovalDecision(
  tx: Prisma.TransactionClient,
  input: {
    runId: string;
    userId: string;
    spaceId: string;
    botId: string;
    authorizationSnapshot: unknown;
  },
  decision: "allow" | "always" | "deny",
): Promise<void> {
  const space = await tx.space.findUniqueOrThrow({
    where: { id: input.spaceId },
    select: { organizationId: true },
  });
  const snapshot = readRunAuthorizationSnapshot(
    input.authorizationSnapshot,
    { table: "runs", column: "authorizationSnapshot", id: input.runId },
    {
      organizationId: space.organizationId,
      userId: input.userId,
      spaceId: input.spaceId,
      botId: input.botId,
    },
  );
  const subject = await resolveAuthorizationContext(tx, {
    userId: input.userId,
    workspaceId: input.spaceId,
    organizationId: space.organizationId,
  });
  const resource = {
    type: "bot",
    id: input.botId,
    organizationId: space.organizationId,
    spaceId: input.spaceId,
    ownerUserId: input.userId,
  };
  const authorizedSubject = subject
    ? {
        ...subject,
        permissions: intersectAuthorizationPermissions(
          subject.permissions,
          snapshot.effectivePermissions,
        ),
      }
    : undefined;
  if (
    !authorizedSubject ||
    !evaluateAuthorization(authorizedSubject, { action: "approval:decide", resource }).allowed ||
    (decision !== "deny" &&
      !evaluateAuthorization(authorizedSubject, { action: "tool:approve", resource }).allowed)
  ) {
    throw new ClientError(
      "FORBIDDEN",
      "You no longer have permission to make this approval decision.",
      "authorization_denied",
    );
  }
}

export async function resolveRunAuthorizationForAttempt(
  prisma: PrismaClient,
  scope: Omit<Scope, "organizationId"> & {
    authorizationSnapshot: unknown;
    trigger?: string | null;
    delegatedFromRunId?: string | null;
  },
  leaseOwner: string,
  leaseFence: number,
): Promise<RunAuthorizationSnapshot> {
  const space = await runAsSystem(`resolve Run ${scope.runId} organization`, () =>
    prisma.space.findUniqueOrThrow({
      where: { id: scope.spaceId },
      select: { organizationId: true },
    }),
  );
  const scoped = { ...scope, organizationId: space.organizationId };
  if (scope.authorizationSnapshot) {
    const snapshot = readRunAuthorizationSnapshot(
      scope.authorizationSnapshot,
      { table: "runs", column: "authorizationSnapshot", id: scope.runId },
      scoped,
    );
    if (snapshot.delegatedFromRunId) {
      if (snapshot.delegatedFromRunId !== scope.delegatedFromRunId || !snapshot.parentBotId)
        throw new RunAuthorizationError("Stored delegated run authorization source does not match");
      const parentRunId = snapshot.delegatedFromRunId;
      const parentBotId = snapshot.parentBotId;
      await runAsSystem(`verify Run ${scope.runId} authorization source`, () =>
        readVerifiedDelegatedParentSnapshot(
          prisma,
          {
            parentRunId,
            parentBotId,
            childBotId: scope.botId,
            userId: scope.userId,
            spaceId: scope.spaceId,
          },
          space.organizationId,
        ),
      );
    } else if (
      snapshot.parentBotId ||
      (runInheritsAuthorization(scope.trigger) && scope.delegatedFromRunId)
    ) {
      throw new RunAuthorizationError("Stored run authorization has an invalid delegation source");
    }
    return snapshot;
  }
  if (runInheritsAuthorization(scope.trigger))
    throw new RunAuthorizationError(
      "Delegated run is missing the authorization snapshot inherited at creation",
    );
  const subject = await runAsSystem(`freeze Run ${scope.runId} authorization`, () =>
    resolveAuthorizationContext(prisma, {
      userId: scope.userId,
      workspaceId: scope.spaceId,
      organizationId: space.organizationId,
    }),
  );
  if (!subject) throw new RunAuthorizationError("Run actor no longer belongs to this workspace");
  return freezeRunAuthorization(
    prisma,
    scoped,
    leaseOwner,
    leaseFence,
    createRunAuthorizationSnapshot(subject, scope.botId),
  );
}

export function readRunAuthorizationSnapshot(
  value: unknown,
  row: SnapshotRow,
  scope?: Omit<Scope, "runId">,
): RunAuthorizationSnapshot {
  let snapshot: RunAuthorizationSnapshot;
  try {
    snapshot = readJsonColumn(RunAuthorizationSnapshotSchema, value, row, "reject");
  } catch (error) {
    if (error instanceof JsonColumnMismatchError)
      throw new RunAuthorizationError("Invalid run authorization snapshot", { cause: error });
    throw error;
  }
  if (
    scope &&
    (snapshot.actorUserId !== scope.userId ||
      snapshot.organizationId !== scope.organizationId ||
      snapshot.spaceId !== scope.spaceId ||
      snapshot.botId !== scope.botId)
  ) {
    throw new RunAuthorizationError(
      `Stored runs.authorizationSnapshot of row ${row.id} does not belong to this run`,
    );
  }
  return snapshot;
}

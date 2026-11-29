import { randomUUID } from "node:crypto";
import type {
  OrganizationIntegrationCredential,
  OrganizationIntegrationCredentialStatus,
  OrganizationIntegrationCredentialType,
} from "@ella/contracts";
import {
  canTransitionOrganizationIntegrationCredential,
  effectiveOrganizationIntegrationCredentialStatus,
} from "@ella/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import type { OrganizationIntegrationActor } from "./organization-integrations.js";
import {
  OrganizationIntegrationError,
  requireOrganizationIntegrationManager,
} from "./organization-integrations.js";

type CredentialDb = Pick<
  PrismaClient,
  | "organization"
  | "organizationIntegrationResource"
  | "organizationIntegrationCredential"
  | "member"
  | "spaceMember"
  | "authorizationRole"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
>;

type CredentialRow = Prisma.OrganizationIntegrationCredentialGetPayload<object>;

type IntegrationRow = { id: string; name: string; status: string };

export interface CredentialWriteInput {
  organizationId: string;
  integrationId: string;
  credentialId: string;
  ciphertext: string;
  expiresAt?: string | null;
}

export function organizationIntegrationCredentialDto(
  row: CredentialRow,
  now: Date = new Date(),
): OrganizationIntegrationCredential {
  return {
    id: row.id,
    organizationId: row.organizationId,
    integrationId: row.integrationId,
    credentialType: row.credentialType as OrganizationIntegrationCredentialType,
    status: effectiveOrganizationIntegrationCredentialStatus(
      row.status as OrganizationIntegrationCredentialStatus,
      row.expiresAt,
      now,
    ),
    version: row.version,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    rotatedAt: row.rotatedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function expiryOf(value: string | null | undefined, now: Date): Date | null {
  if (!value) return null;
  const expiresAt = new Date(value);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime())
    throw new OrganizationIntegrationError("BAD_REQUEST", "The expiry must be in the future");
  return expiresAt;
}

async function findIntegration(
  tx: Pick<Prisma.TransactionClient, "organizationIntegrationResource">,
  organizationId: string,
  integrationId: string,
): Promise<IntegrationRow> {
  const integration = await tx.organizationIntegrationResource.findFirst({
    where: { id: integrationId, organizationId },
    select: { id: true, name: true, status: true },
  });
  if (!integration) throw new OrganizationIntegrationError("NOT_FOUND", "Integration not found");
  return integration;
}

function assertEnabled(integration: IntegrationRow): void {
  if (integration.status === "disabled")
    throw new OrganizationIntegrationError("CONFLICT", "The integration is disabled");
}

async function findCredential(
  tx: Pick<Prisma.TransactionClient, "organizationIntegrationCredential">,
  organizationId: string,
  integrationId: string,
  credentialId: string,
): Promise<CredentialRow> {
  const row = await tx.organizationIntegrationCredential.findFirst({
    where: { id: credentialId, organizationId, integrationId },
  });
  if (!row) throw new OrganizationIntegrationError("NOT_FOUND", "Credential not found");
  return row;
}

function assertTransition(
  from: OrganizationIntegrationCredentialStatus,
  to: OrganizationIntegrationCredentialStatus,
): void {
  if (!canTransitionOrganizationIntegrationCredential(from, to))
    throw new OrganizationIntegrationError(
      "CONFLICT",
      `The credential cannot move from ${from} to ${to}`,
    );
}

async function audit(
  tx: Prisma.TransactionClient,
  action: string,
  actor: OrganizationIntegrationActor,
  integration: IntegrationRow,
  row: CredentialRow,
  extra: Record<string, string | number> = {},
): Promise<void> {
  await recordAuditEventInTransaction(tx, {
    action,
    actor: { type: "user", id: actor.userId },
    organizationId: actor.organizationId,
    target: {
      type: "organization_integration_credential",
      id: row.id,
      label: integration.name,
    },
    metadata: {
      integrationId: integration.id,
      credentialType: row.credentialType,
      status: row.status,
      version: row.version,
      ...extra,
    },
  });
}

export async function beginOrganizationIntegrationCredential(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  input: {
    organizationId: string;
    integrationId: string;
    credentialType: OrganizationIntegrationCredentialType;
  },
): Promise<OrganizationIntegrationCredential> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findIntegration(tx, actor.organizationId, input.integrationId);
      assertEnabled(integration);
      const existing = await tx.organizationIntegrationCredential.findUnique({
        where: {
          integrationId_credentialType: {
            integrationId: input.integrationId,
            credentialType: input.credentialType,
          },
        },
      });
      if (!existing) {
        const created = await tx.organizationIntegrationCredential.create({
          data: {
            id: randomUUID(),
            organizationId: actor.organizationId,
            integrationId: input.integrationId,
            credentialType: input.credentialType,
            status: "pending",
            version: 0,
            createdBy: actor.userId,
            updatedBy: actor.userId,
          },
        });
        await audit(tx, "organization.integration.credential.begun", actor, integration, created);
        return created;
      }
      const status = effectiveOrganizationIntegrationCredentialStatus(
        existing.status as OrganizationIntegrationCredentialStatus,
        existing.expiresAt,
      );
      if (status === "pending") return existing;
      if (status === "active" || status === "expired")
        throw new OrganizationIntegrationError(
          "CONFLICT",
          "The credential already exists; rotate it instead",
        );
      assertTransition(status, "pending");
      const reset = await tx.organizationIntegrationCredential.update({
        where: { id: existing.id },
        data: {
          status: "pending",
          ciphertext: null,
          expiresAt: null,
          rotatedAt: null,
          updatedBy: actor.userId,
        },
      });
      await audit(tx, "organization.integration.credential.begun", actor, integration, reset);
      return reset;
    }),
  );
  return organizationIntegrationCredentialDto(row);
}

async function writeActiveCredential(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  input: CredentialWriteInput,
  action: string,
  rotate: boolean,
): Promise<OrganizationIntegrationCredential> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findIntegration(tx, actor.organizationId, input.integrationId);
      assertEnabled(integration);
      const current = await findCredential(
        tx,
        actor.organizationId,
        input.integrationId,
        input.credentialId,
      );
      const status = effectiveOrganizationIntegrationCredentialStatus(
        current.status as OrganizationIntegrationCredentialStatus,
        current.expiresAt,
      );
      const now = new Date();
      if (rotate) {
        if (status === "pending")
          throw new OrganizationIntegrationError(
            "CONFLICT",
            "Complete the authorization before rotating it",
          );
        if (status === "revoked")
          throw new OrganizationIntegrationError(
            "CONFLICT",
            "Begin a new authorization before rotating it",
          );
        if (status !== "active") assertTransition(status, "active");
      } else {
        if (status === "active")
          throw new OrganizationIntegrationError(
            "CONFLICT",
            "The credential is already active; rotate it instead",
          );
        if (status === "revoked")
          throw new OrganizationIntegrationError(
            "CONFLICT",
            "Begin a new authorization before completing it",
          );
        assertTransition(status, "active");
      }
      const updated = await tx.organizationIntegrationCredential.update({
        where: { id: current.id },
        data: {
          status: "active",
          ciphertext: input.ciphertext,
          version: { increment: 1 },
          expiresAt:
            input.expiresAt === undefined
              ? rotate
                ? current.expiresAt
                : null
              : expiryOf(input.expiresAt, now),
          rotatedAt: rotate || current.version > 0 ? now : null,
          updatedBy: actor.userId,
        },
      });
      await audit(tx, action, actor, integration, updated);
      return updated;
    }),
  );
  return organizationIntegrationCredentialDto(row);
}

export function completeOrganizationIntegrationCredential(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  input: CredentialWriteInput,
): Promise<OrganizationIntegrationCredential> {
  return writeActiveCredential(
    prisma,
    actor,
    input,
    "organization.integration.credential.activated",
    false,
  );
}

export function rotateOrganizationIntegrationCredential(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  input: CredentialWriteInput,
): Promise<OrganizationIntegrationCredential> {
  return writeActiveCredential(
    prisma,
    actor,
    input,
    "organization.integration.credential.rotated",
    true,
  );
}

export async function revokeOrganizationIntegrationCredential(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; integrationId: string; credentialId: string },
): Promise<OrganizationIntegrationCredential> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findIntegration(tx, actor.organizationId, input.integrationId);
      const current = await findCredential(
        tx,
        actor.organizationId,
        input.integrationId,
        input.credentialId,
      );
      if (current.status === "revoked") return current;
      const status = effectiveOrganizationIntegrationCredentialStatus(
        current.status as OrganizationIntegrationCredentialStatus,
        current.expiresAt,
      );
      assertTransition(status, "revoked");
      const revoked = await tx.organizationIntegrationCredential.update({
        where: { id: current.id },
        data: { status: "revoked", ciphertext: null, updatedBy: actor.userId },
      });
      await audit(tx, "organization.integration.credential.revoked", actor, integration, revoked);
      return revoked;
    }),
  );
  return organizationIntegrationCredentialDto(row);
}

export async function listOrganizationIntegrationCredentials(
  db: CredentialDb,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; integrationId: string },
): Promise<OrganizationIntegrationCredential[]> {
  await requireOrganizationIntegrationManager(db, actor);
  const integration = await db.organizationIntegrationResource.findFirst({
    where: { id: input.integrationId, organizationId: actor.organizationId },
    select: { id: true },
  });
  if (!integration) throw new OrganizationIntegrationError("NOT_FOUND", "Integration not found");
  const rows = await db.organizationIntegrationCredential.findMany({
    where: { organizationId: actor.organizationId, integrationId: input.integrationId },
    orderBy: [{ credentialType: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => organizationIntegrationCredentialDto(row));
}

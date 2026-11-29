import { randomUUID } from "node:crypto";
import type {
  OrganizationIntegrationGrant,
  OrganizationIntegrationGrantDecision,
  OrganizationIntegrationPermissionMode,
  OrganizationIntegrationPrincipalType,
} from "@ella/contracts";
import {
  organizationIntegrationGrantSubject,
  resolveOrganizationIntegrationGrant,
} from "@ella/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import type { OrganizationIntegrationActor } from "./organization-integrations.js";
import {
  OrganizationIntegrationError,
  requireOrganizationIntegrationManager,
} from "./organization-integrations.js";

type GrantDb = Pick<
  PrismaClient,
  | "$transaction"
  | "organization"
  | "organizationIntegrationResource"
  | "organizationIntegrationGrant"
  | "authorizationRole"
  | "authorizationDepartment"
  | "member"
  | "spaceMember"
  | "space"
  | "bot"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
>;

type GrantRow = Prisma.OrganizationIntegrationGrantGetPayload<object>;

export interface GrantWriteInput {
  organizationId: string;
  integrationId: string;
  principalType: OrganizationIntegrationPrincipalType;
  principalId: string;
  permissionMode?: OrganizationIntegrationPermissionMode;
  allowedTools?: string[];
  deniedTools?: string[];
  expiresAt?: string | null;
}

export interface GrantUpdateInput {
  organizationId: string;
  integrationId: string;
  grantId: string;
  permissionMode?: OrganizationIntegrationPermissionMode;
  allowedTools?: string[];
  deniedTools?: string[];
  expiresAt?: string | null;
}

export interface GrantSimulationInput {
  organizationId: string;
  integrationId: string;
  principalType: OrganizationIntegrationPrincipalType;
  principalId: string;
  toolName?: string;
}

export interface GrantSubjectInput {
  organizationId: string;
  integrationId: string;
  userId: string;
  spaceId: string;
  agentId?: string | null;
  toolName?: string;
}

export function organizationIntegrationGrantDto(row: GrantRow): OrganizationIntegrationGrant {
  return {
    id: row.id,
    organizationId: row.organizationId,
    integrationId: row.integrationId,
    principalType: row.principalType as OrganizationIntegrationPrincipalType,
    principalId: row.principalId,
    permissionMode: row.permissionMode as OrganizationIntegrationPermissionMode,
    allowedTools: row.allowedTools,
    deniedTools: row.deniedTools,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toolsOf(value: string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return [...new Set(value.map((tool) => tool.trim()).filter(Boolean))];
}

function expiryOf(value: string | null | undefined, now: Date): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const expiresAt = new Date(value);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime())
    throw new OrganizationIntegrationError("BAD_REQUEST", "The expiry must be in the future");
  return expiresAt;
}

async function findIntegration(
  tx: Pick<Prisma.TransactionClient, "organizationIntegrationResource">,
  organizationId: string,
  integrationId: string,
): Promise<{ id: string; name: string }> {
  const integration = await tx.organizationIntegrationResource.findFirst({
    where: { id: integrationId, organizationId },
    select: { id: true, name: true },
  });
  if (!integration) throw new OrganizationIntegrationError("NOT_FOUND", "Integration not found");
  return integration;
}

async function assertPrincipal(
  tx: Pick<
    PrismaClient,
    "authorizationRole" | "authorizationDepartment" | "member" | "bot" | "space"
  >,
  organizationId: string,
  principalType: OrganizationIntegrationPrincipalType,
  principalId: string,
): Promise<void> {
  switch (principalType) {
    case "role": {
      const role = await tx.authorizationRole.findFirst({
        where: { id: principalId, organizationId },
        select: { id: true },
      });
      if (!role) throw new OrganizationIntegrationError("NOT_FOUND", "Role not found");
      return;
    }
    case "department": {
      const department = await tx.authorizationDepartment.findFirst({
        where: { id: principalId, organizationId },
        select: { id: true },
      });
      if (!department) throw new OrganizationIntegrationError("NOT_FOUND", "Department not found");
      return;
    }
    case "member": {
      const member = await tx.member.findUnique({
        where: { organizationId_userId: { organizationId, userId: principalId } },
        select: { id: true },
      });
      if (!member) throw new OrganizationIntegrationError("NOT_FOUND", "Member not found");
      return;
    }
    case "agent": {
      const bot = await tx.bot.findFirst({
        where: { id: principalId, space: { organizationId } },
        select: { id: true },
      });
      if (!bot) throw new OrganizationIntegrationError("NOT_FOUND", "Agent not found");
      return;
    }
    case "space": {
      const space = await tx.space.findFirst({
        where: { id: principalId, organizationId },
        select: { id: true },
      });
      if (!space) throw new OrganizationIntegrationError("NOT_FOUND", "Space not found");
      return;
    }
  }
}

async function findGrant(
  tx: Pick<Prisma.TransactionClient, "organizationIntegrationGrant">,
  organizationId: string,
  integrationId: string,
  grantId: string,
): Promise<GrantRow> {
  const row = await tx.organizationIntegrationGrant.findFirst({
    where: { id: grantId, organizationId, integrationId },
  });
  if (!row) throw new OrganizationIntegrationError("NOT_FOUND", "Grant not found");
  return row;
}

async function audit(
  tx: Prisma.TransactionClient,
  action: string,
  actor: OrganizationIntegrationActor,
  integration: { id: string; name: string },
  row: GrantRow,
): Promise<void> {
  await recordAuditEventInTransaction(tx, {
    action,
    actor: { type: "user", id: actor.userId },
    organizationId: actor.organizationId,
    target: {
      type: "organization_integration_grant",
      id: row.id,
      label: integration.name,
    },
    metadata: {
      integrationId: integration.id,
      principalType: row.principalType,
      principalId: row.principalId,
      permissionMode: row.permissionMode,
    },
  });
}

export async function listOrganizationIntegrationGrants(
  prisma: GrantDb,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; integrationId: string },
): Promise<OrganizationIntegrationGrant[]> {
  await requireOrganizationIntegrationManager(prisma, actor);
  await findIntegration(prisma, actor.organizationId, input.integrationId);
  const rows = await prisma.organizationIntegrationGrant.findMany({
    where: { organizationId: actor.organizationId, integrationId: input.integrationId },
    orderBy: [{ principalType: "asc" }, { principalId: "asc" }, { permissionMode: "asc" }],
  });
  return rows.map(organizationIntegrationGrantDto);
}

export async function createOrganizationIntegrationGrant(
  prisma: GrantDb,
  actor: OrganizationIntegrationActor,
  input: GrantWriteInput,
): Promise<OrganizationIntegrationGrant> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const allowedTools = toolsOf(input.allowedTools) ?? [];
  const deniedTools = toolsOf(input.deniedTools) ?? [];
  const expiresAt = expiryOf(input.expiresAt, new Date()) ?? null;
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findIntegration(tx, actor.organizationId, input.integrationId);
      await assertPrincipal(tx, actor.organizationId, input.principalType, input.principalId);
      const existing = await tx.organizationIntegrationGrant.findFirst({
        where: {
          integrationId: input.integrationId,
          principalType: input.principalType,
          principalId: input.principalId,
          permissionMode: input.permissionMode ?? "allow",
        },
        select: { id: true },
      });
      if (existing)
        throw new OrganizationIntegrationError("CONFLICT", "This principal already has that grant");
      const created = await tx.organizationIntegrationGrant.create({
        data: {
          id: randomUUID(),
          organizationId: actor.organizationId,
          integrationId: input.integrationId,
          principalType: input.principalType,
          principalId: input.principalId,
          permissionMode: input.permissionMode ?? "allow",
          allowedTools,
          deniedTools,
          expiresAt,
          createdByUserId: actor.userId,
        },
      });
      await audit(tx, "organization.integration.grant.created", actor, integration, created);
      return created;
    }),
  );
  return organizationIntegrationGrantDto(row);
}

export async function updateOrganizationIntegrationGrant(
  prisma: GrantDb,
  actor: OrganizationIntegrationActor,
  input: GrantUpdateInput,
): Promise<OrganizationIntegrationGrant> {
  await requireOrganizationIntegrationManager(prisma, actor);
  if (
    input.permissionMode === undefined &&
    input.allowedTools === undefined &&
    input.deniedTools === undefined &&
    input.expiresAt === undefined
  )
    throw new OrganizationIntegrationError("BAD_REQUEST", "Nothing to update");
  const data: Prisma.OrganizationIntegrationGrantUpdateInput = {};
  if (input.permissionMode !== undefined) data.permissionMode = input.permissionMode;
  const allowedTools = toolsOf(input.allowedTools);
  if (allowedTools !== undefined) data.allowedTools = allowedTools;
  const deniedTools = toolsOf(input.deniedTools);
  if (deniedTools !== undefined) data.deniedTools = deniedTools;
  const expiresAt = expiryOf(input.expiresAt, new Date());
  if (expiresAt !== undefined) data.expiresAt = expiresAt;
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findIntegration(tx, actor.organizationId, input.integrationId);
      const current = await findGrant(tx, actor.organizationId, input.integrationId, input.grantId);
      if (input.permissionMode !== undefined && input.permissionMode !== current.permissionMode) {
        const clash = await tx.organizationIntegrationGrant.findFirst({
          where: {
            integrationId: input.integrationId,
            principalType: current.principalType,
            principalId: current.principalId,
            permissionMode: input.permissionMode,
          },
          select: { id: true },
        });
        if (clash)
          throw new OrganizationIntegrationError(
            "CONFLICT",
            "This principal already has that grant",
          );
      }
      const updated = await tx.organizationIntegrationGrant.update({
        where: { id: current.id },
        data,
      });
      await audit(tx, "organization.integration.grant.updated", actor, integration, updated);
      return updated;
    }),
  );
  return organizationIntegrationGrantDto(row);
}

export async function removeOrganizationIntegrationGrant(
  prisma: GrantDb,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; integrationId: string; grantId: string },
): Promise<void> {
  await requireOrganizationIntegrationManager(prisma, actor);
  await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findIntegration(tx, actor.organizationId, input.integrationId);
      const current = await findGrant(tx, actor.organizationId, input.integrationId, input.grantId);
      await tx.organizationIntegrationGrant.delete({ where: { id: current.id } });
      await audit(tx, "organization.integration.grant.deleted", actor, integration, current);
    }),
  );
}

/** Grants the integration carries, read fresh so a revocation applies to the next call. */
export async function integrationGrantsFor(
  prisma: GrantDb,
  organizationId: string,
  integrationId: string,
) {
  const rows = await prisma.organizationIntegrationGrant.findMany({
    where: { organizationId, integrationId },
    select: {
      id: true,
      organizationId: true,
      integrationId: true,
      principalType: true,
      principalId: true,
      permissionMode: true,
      allowedTools: true,
      deniedTools: true,
      expiresAt: true,
    },
  });
  return rows.map((row) => ({
    ...row,
    principalType: row.principalType as OrganizationIntegrationPrincipalType,
    permissionMode: row.permissionMode as OrganizationIntegrationPermissionMode,
  }));
}

export async function simulateOrganizationIntegrationGrant(
  prisma: GrantDb,
  actor: OrganizationIntegrationActor,
  input: GrantSimulationInput,
): Promise<OrganizationIntegrationGrantDecision> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const integration = await findIntegration(prisma, actor.organizationId, input.integrationId);
  await assertPrincipal(prisma, actor.organizationId, input.principalType, input.principalId);
  const grants = await integrationGrantsFor(prisma, actor.organizationId, integration.id);
  const subject = organizationIntegrationGrantSubject({
    organizationId: actor.organizationId,
    principalType: input.principalType,
    principalId: input.principalId,
    spaceId: actor.spaceId,
  });
  return resolveOrganizationIntegrationGrant({
    subject,
    integrationId: integration.id,
    grants,
    agentId: subject.agentId,
    toolName: input.toolName,
  });
}

/**
 * The runtime check: resolve the caller's authorization context, then the integration's grants.
 * Nothing is cached, so a revoked or expired grant refuses the next tool call.
 */
export async function resolveOrganizationIntegrationGrantForSubject(
  prisma: GrantDb,
  input: GrantSubjectInput,
): Promise<OrganizationIntegrationGrantDecision> {
  const subject = await resolveAuthorizationContext(prisma, {
    userId: input.userId,
    workspaceId: input.spaceId,
    organizationId: input.organizationId,
  });
  if (!subject) return { allowed: false, reason: "no_grant", grantIds: [], deniedBy: null };
  const grants = await integrationGrantsFor(prisma, input.organizationId, input.integrationId);
  return resolveOrganizationIntegrationGrant({
    subject,
    integrationId: input.integrationId,
    grants,
    agentId: input.agentId,
    toolName: input.toolName,
  });
}

import type {
  CreateOrganizationIntegrationInput,
  OrganizationIntegrationKind,
  OrganizationIntegrationResource,
  UpdateOrganizationIntegrationInput,
} from "@ella/contracts";
import {
  CreateOrganizationIntegrationInputSchema,
  OrganizationIntegrationSafetyConfigSchema,
  UpdateOrganizationIntegrationInputSchema,
} from "@ella/contracts";
import {
  ClientError,
  canTransitionOrganizationIntegration,
  evaluateAuthorization,
} from "@ella/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";
import { withTransactionRetry } from "../database/transaction-retry.js";

type IntegrationDb = Pick<
  PrismaClient,
  | "organization"
  | "organizationIntegrationResource"
  | "member"
  | "spaceMember"
  | "authorizationRole"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
>;

type IntegrationRow = Prisma.OrganizationIntegrationResourceGetPayload<object>;

export interface OrganizationIntegrationActor {
  userId: string;
  spaceId: string;
  organizationId: string;
}

export class OrganizationIntegrationError extends ClientError {
  constructor(kind: "FORBIDDEN" | "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT", message: string) {
    super(kind, message);
    this.name = "OrganizationIntegrationError";
  }
}

export async function requireOrganizationIntegrationManager(
  db: IntegrationDb,
  actor: OrganizationIntegrationActor,
): Promise<void> {
  const organization = await db.organization.findUnique({
    where: { id: actor.organizationId },
    select: { kind: true },
  });
  if (organization?.kind !== "enterprise")
    throw new OrganizationIntegrationError(
      "FORBIDDEN",
      "Enterprise integrations belong to an enterprise workspace",
    );
  const subject = await resolveAuthorizationContext(db, {
    userId: actor.userId,
    workspaceId: actor.spaceId,
    organizationId: actor.organizationId,
  });
  if (!subject)
    throw new OrganizationIntegrationError("FORBIDDEN", "You cannot manage this organization");
  const decision = evaluateAuthorization(subject, {
    action: "organization:manage",
    resource: {
      type: "organization",
      id: actor.organizationId,
      organizationId: actor.organizationId,
    },
  });
  if (!decision.allowed)
    throw new OrganizationIntegrationError("FORBIDDEN", "You cannot manage this organization");
}

export function parseIntegrationInput<T>(
  schema: {
    safeParse: (value: unknown) => {
      success: boolean;
      data?: T;
      error?: { issues: Array<{ message: string }> };
    };
  },
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success || !parsed.data)
    throw new OrganizationIntegrationError(
      "BAD_REQUEST",
      parsed.error?.issues[0]?.message ?? "Invalid integration input",
    );
  return parsed.data;
}

function safetyConfig(value: Prisma.JsonValue) {
  return readJsonColumn(
    OrganizationIntegrationSafetyConfigSchema,
    value,
    { table: "organization_integration_resources", column: "safetyConfig", id: "unknown" },
    { fallback: { allowedHosts: [], allowPrivateEndpoints: false } },
  );
}

export function organizationIntegrationResourceDto(
  row: IntegrationRow,
): OrganizationIntegrationResource {
  return {
    id: row.id,
    organizationId: row.organizationId,
    kind: row.kind as OrganizationIntegrationKind,
    catalogKey: row.catalogKey,
    providerIdentity: row.providerIdentity,
    name: row.name,
    status: row.status as OrganizationIntegrationResource["status"],
    configRevision: row.configRevision,
    safetyConfig: safetyConfig(row.safetyConfig),
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function findResource(
  db: Pick<Prisma.TransactionClient, "organizationIntegrationResource">,
  organizationId: string,
  id: string,
): Promise<IntegrationRow> {
  const row = await db.organizationIntegrationResource.findFirst({
    where: { id, organizationId },
  });
  if (!row) throw new OrganizationIntegrationError("NOT_FOUND", "Integration not found");
  return row;
}

export async function listOrganizationIntegrations(
  db: IntegrationDb,
  actor: OrganizationIntegrationActor,
): Promise<OrganizationIntegrationResource[]> {
  await requireOrganizationIntegrationManager(db, actor);
  const rows = await db.organizationIntegrationResource.findMany({
    where: { organizationId: actor.organizationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(organizationIntegrationResourceDto);
}

export async function createOrganizationIntegration(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  raw: CreateOrganizationIntegrationInput,
): Promise<OrganizationIntegrationResource> {
  const input = parseIntegrationInput(CreateOrganizationIntegrationInputSchema, raw);
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const created = await tx.organizationIntegrationResource.create({
        data: {
          organizationId: actor.organizationId,
          kind: input.kind,
          catalogKey: input.catalogKey,
          providerIdentity: input.providerIdentity,
          name: input.name,
          status: "pending",
          safetyConfig: input.safetyConfig ?? { allowedHosts: [], allowPrivateEndpoints: false },
          createdBy: actor.userId,
          updatedBy: actor.userId,
        },
      });
      await recordAuditEventInTransaction(tx, {
        action: "organization.integration.created",
        actor: { type: "user", id: actor.userId },
        organizationId: actor.organizationId,
        target: { type: "organization_integration", id: created.id, label: created.name },
        metadata: { kind: created.kind, catalogKey: created.catalogKey },
      });
      return created;
    }),
  );
  return organizationIntegrationResourceDto(row);
}

export async function updateOrganizationIntegration(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  raw: UpdateOrganizationIntegrationInput,
): Promise<OrganizationIntegrationResource> {
  const input = parseIntegrationInput(UpdateOrganizationIntegrationInputSchema, raw);
  if (!input.name && !input.status && !input.safetyConfig)
    throw new OrganizationIntegrationError("BAD_REQUEST", "Nothing to update");
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const current = await findResource(tx, actor.organizationId, input.id);
      if (
        input.status &&
        !canTransitionOrganizationIntegration(
          current.status as OrganizationIntegrationResource["status"],
          input.status,
        )
      )
        throw new OrganizationIntegrationError(
          "CONFLICT",
          `An integration cannot move from ${current.status} to ${input.status}`,
        );
      const updated = await tx.organizationIntegrationResource.update({
        where: { id: current.id },
        data: {
          ...(input.name ? { name: input.name } : {}),
          ...(input.status ? { status: input.status } : {}),
          ...(input.safetyConfig
            ? {
                safetyConfig: input.safetyConfig,
                configRevision: { increment: 1 },
              }
            : {}),
          updatedBy: actor.userId,
        },
      });
      await recordAuditEventInTransaction(tx, {
        action: "organization.integration.updated",
        actor: { type: "user", id: actor.userId },
        organizationId: actor.organizationId,
        target: {
          type: "organization_integration",
          id: updated.id,
          label: updated.name,
        },
        metadata: {
          configRevision: updated.configRevision,
          status: updated.status,
        },
      });
      return updated;
    }),
  );
  return organizationIntegrationResourceDto(row);
}

export async function disableOrganizationIntegration(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  id: string,
): Promise<OrganizationIntegrationResource> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const current = await findResource(tx, actor.organizationId, id);
      if (
        !canTransitionOrganizationIntegration(
          current.status as OrganizationIntegrationResource["status"],
          "disabled",
        )
      )
        throw new OrganizationIntegrationError("CONFLICT", "The integration is already disabled");
      const disabled = await tx.organizationIntegrationResource.update({
        where: { id: current.id },
        data: { status: "disabled", updatedBy: actor.userId },
      });
      await recordAuditEventInTransaction(tx, {
        action: "organization.integration.disabled",
        actor: { type: "user", id: actor.userId },
        organizationId: actor.organizationId,
        target: {
          type: "organization_integration",
          id: disabled.id,
          label: disabled.name,
        },
      });
      return disabled;
    }),
  );
  return organizationIntegrationResourceDto(row);
}

export async function removeOrganizationIntegration(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  id: string,
): Promise<void> {
  await requireOrganizationIntegrationManager(prisma, actor);
  await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const current = await findResource(tx, actor.organizationId, id);
      // Credentials cascade with the resource; delete them first so their sealed
      // references are released through the secret store's cleanup path.
      await tx.organizationIntegrationCredential.deleteMany({
        where: { integrationId: current.id },
      });
      await tx.organizationIntegrationResource.delete({ where: { id: current.id } });
      await recordAuditEventInTransaction(tx, {
        action: "organization.integration.deleted",
        actor: { type: "user", id: actor.userId },
        organizationId: actor.organizationId,
        target: { type: "organization_integration", id: current.id, label: current.name },
      });
    }),
  );
}

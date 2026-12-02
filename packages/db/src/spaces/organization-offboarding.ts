import type {
  OrganizationMemberOffboardingInventory,
  OrganizationOffboardingResource,
} from "@ella/contracts";
import { GUEST_ROLE, LIVE_ORGANIZATION } from "../billing/billing.js";
import type { PrismaClient } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import {
  OrganizationAdminRequiredError,
  OrganizationMemberNotFoundError,
} from "./organization-members.js";
import { organizationRole } from "./roles.js";

type OffboardingDb = Pick<
  PrismaClient,
  | "member"
  | "space"
  | "bot"
  | "workflowDefinition"
  | "workflowVersion"
  | "organizationIntegrationResource"
  | "connection"
>;

/**
 * Pending and connected are the connection statuses treated as a live account.
 * Revoked and error are not, so they do not ask for reassignment.
 */
function connectionNeedsReassignment(status: string): boolean {
  return status === "pending" || status === "connected";
}

const KIND_ORDER = { agent: 0, workflow: 1, integration: 2, connection: 3 } as const;

function byInventoryOrder(
  a: OrganizationOffboardingResource,
  b: OrganizationOffboardingResource,
): number {
  return (
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    a.name.localeCompare(b.name) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Owner and admins of a live organization. A non-member gets the same isolation error as the
 * other member-management reads, so the organization's existence stays private.
 */
async function requireOffboardingManager(
  db: Pick<PrismaClient, "member">,
  organizationId: string,
  userId: string,
): Promise<void> {
  const member = await db.member.findFirst({
    where: {
      organizationId,
      userId,
      role: { not: GUEST_ROLE },
      organization: LIVE_ORGANIZATION,
    },
    select: { role: true },
  });
  if (!member) throw new IsolationError();
  if (organizationRole(member.role) === "member") throw new OrganizationAdminRequiredError();
}

/** The person being listed, including a guest whose removal has not finished. */
async function requireOffboardingSubject(
  db: Pick<PrismaClient, "member">,
  organizationId: string,
  memberUserId: string,
): Promise<void> {
  const member = await db.member.findFirst({
    where: { organizationId, userId: memberUserId },
    select: { userId: true },
  });
  if (!member) throw new OrganizationMemberNotFoundError();
}

async function workflowsOwnedOrCreated(
  db: OffboardingDb,
  spaceIds: string[],
  memberUserId: string,
): Promise<OrganizationOffboardingResource[]> {
  const [owned, versions] = await Promise.all([
    db.workflowDefinition.findMany({
      where: { spaceId: { in: spaceIds }, userId: memberUserId },
      select: { id: true, name: true, spaceId: true, userId: true },
    }),
    db.workflowVersion.findMany({
      where: { spaceId: { in: spaceIds }, createdByUserId: memberUserId },
      select: { workflowDefinitionId: true },
    }),
  ]);
  const ownedIds = new Set(owned.map((row) => row.id));
  const createdIds = [
    ...new Set(versions.map((row) => row.workflowDefinitionId).filter((id) => !ownedIds.has(id))),
  ];
  let created: typeof owned = [];
  if (createdIds.length) {
    created = await db.workflowDefinition.findMany({
      where: { spaceId: { in: spaceIds }, id: { in: createdIds } },
      select: { id: true, name: true, spaceId: true, userId: true },
    });
  }
  return [...owned, ...created].map((row) => ({
    kind: "workflow",
    id: row.id,
    name: row.name,
    spaceId: row.spaceId,
    relation: row.userId === memberUserId ? "owner" : "creator",
    reassignmentRequired: false,
  }));
}

async function inventoryResources(
  db: OffboardingDb,
  input: { organizationId: string; memberUserId: string },
  spaceIds: string[],
): Promise<OrganizationOffboardingResource[]> {
  const integrations = db.organizationIntegrationResource.findMany({
    where: { organizationId: input.organizationId, createdBy: input.memberUserId },
    select: { id: true, name: true },
  });
  if (!spaceIds.length) {
    return (await integrations).map((row) => ({
      kind: "integration",
      id: row.id,
      name: row.name,
      relation: "creator",
      reassignmentRequired: false,
    }));
  }

  const [bots, workflows, connections, createdIntegrations] = await Promise.all([
    db.bot.findMany({
      where: { spaceId: { in: spaceIds }, userId: input.memberUserId },
      select: { id: true, name: true, spaceId: true },
    }),
    workflowsOwnedOrCreated(db, spaceIds, input.memberUserId),
    db.connection.findMany({
      where: { spaceId: { in: spaceIds }, userId: input.memberUserId },
      select: {
        id: true,
        displayName: true,
        spaceId: true,
        status: true,
        connectorId: true,
        provider: true,
      },
    }),
    integrations,
  ]);

  return [
    ...bots.map((row) => ({
      kind: "agent" as const,
      id: row.id,
      name: row.name,
      spaceId: row.spaceId,
      relation: "owner" as const,
      reassignmentRequired: false,
    })),
    ...workflows,
    ...createdIntegrations.map((row) => ({
      kind: "integration" as const,
      id: row.id,
      name: row.name,
      relation: "creator" as const,
      reassignmentRequired: false,
    })),
    ...connections.map((row) => ({
      kind: "connection" as const,
      id: row.id,
      name: row.displayName,
      spaceId: row.spaceId,
      relation: "owner" as const,
      reassignmentRequired: connectionNeedsReassignment(row.status),
      status: row.status,
      connectorId: row.connectorId,
      provider: row.provider,
    })),
  ];
}

/**
 * Read-only handover inventory for one member of one organization. Lists agents and connections
 * they own, workflows they own or published, and organization integrations they created, all
 * inside this organization. Does not delete, transfer, or read credential columns.
 */
export async function organizationMemberOffboardingInventory(
  db: OffboardingDb,
  input: { organizationId: string; userId: string; memberUserId: string },
): Promise<OrganizationMemberOffboardingInventory> {
  await requireOffboardingManager(db, input.organizationId, input.userId);
  await requireOffboardingSubject(db, input.organizationId, input.memberUserId);

  const spaces = await db.space.findMany({
    where: { organizationId: input.organizationId },
    select: { id: true },
  });
  const spaceIds = spaces.map((space) => space.id);
  const resources = await inventoryResources(db, input, spaceIds);
  resources.sort(byInventoryOrder);

  return {
    organizationId: input.organizationId,
    userId: input.memberUserId,
    resources,
  };
}

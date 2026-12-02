import {
  findSensitivePayloadKey,
  OrganizationMemberOffboardingInventorySchema,
} from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import { LIVE_ORGANIZATION } from "../billing/billing.js";
import { IsolationError } from "../database/scope.js";
import {
  OrganizationAdminRequiredError,
  OrganizationMemberNotFoundError,
} from "./organization-members.js";
import { organizationMemberOffboardingInventory } from "./organization-offboarding.js";

type Row = Record<string, unknown>;

const ORG = "org-1";
const OTHER_ORG = "org-2";
const MEMBER = "member";
const ADMIN = "admin";
const COWORKER = "coworker";
const SPACE_A = "space-a";
const SPACE_B = "space-b";
const SPACE_OTHER = "space-other";

const members: Row[] = [
  { organizationId: ORG, userId: ADMIN, role: "admin" },
  { organizationId: ORG, userId: MEMBER, role: "member" },
  { organizationId: ORG, userId: COWORKER, role: "member" },
  { organizationId: ORG, userId: "guest", role: "guest" },
  { organizationId: OTHER_ORG, userId: MEMBER, role: "member" },
  { organizationId: OTHER_ORG, userId: "outsider", role: "admin" },
];

const spaces: Row[] = [
  { id: SPACE_A, organizationId: ORG },
  { id: SPACE_B, organizationId: ORG },
  { id: SPACE_OTHER, organizationId: OTHER_ORG },
];

const bots: Row[] = [
  {
    id: "bot-notes",
    userId: MEMBER,
    spaceId: SPACE_B,
    name: "Notes",
    instructions: "secret-instructions",
  },
  {
    id: "bot-dispatch",
    userId: MEMBER,
    spaceId: SPACE_A,
    name: "Dispatch",
    instructions: "secret-instructions",
  },
  {
    id: "bot-foreign",
    userId: MEMBER,
    spaceId: SPACE_OTHER,
    name: "Foreign agent",
    instructions: "foreign-instructions",
  },
  { id: "bot-coworker", userId: COWORKER, spaceId: SPACE_A, name: "Coworker agent" },
  { id: "bot-guest", userId: "guest", spaceId: SPACE_A, name: "Leftover" },
];

const workflows: Row[] = [
  {
    id: "flow-intake",
    userId: MEMBER,
    spaceId: SPACE_A,
    name: "Intake",
    draftDefinition: { token: "draft-token" },
  },
  {
    id: "flow-published",
    userId: COWORKER,
    spaceId: SPACE_A,
    name: "Published",
    draftDefinition: {},
  },
  {
    id: "flow-foreign",
    userId: MEMBER,
    spaceId: SPACE_OTHER,
    name: "Foreign flow",
    draftDefinition: {},
  },
  {
    id: "flow-coworker",
    userId: COWORKER,
    spaceId: SPACE_B,
    name: "Coworker flow",
    draftDefinition: {},
  },
];

const versions: Row[] = [
  { workflowDefinitionId: "flow-intake", createdByUserId: MEMBER, spaceId: SPACE_A },
  { workflowDefinitionId: "flow-published", createdByUserId: MEMBER, spaceId: SPACE_A },
  { workflowDefinitionId: "flow-foreign", createdByUserId: MEMBER, spaceId: SPACE_OTHER },
];

const integrations: Row[] = [
  {
    id: "integration-crm",
    organizationId: ORG,
    createdBy: MEMBER,
    name: "CRM",
    safetyConfig: { token: "safety-token" },
  },
  { id: "integration-other", organizationId: ORG, createdBy: COWORKER, name: "Payroll" },
  {
    id: "integration-foreign",
    organizationId: OTHER_ORG,
    createdBy: MEMBER,
    name: "Foreign integration",
    safetyConfig: { token: "foreign-token" },
  },
];

const connections: Row[] = [
  {
    id: "connection-gmail",
    userId: MEMBER,
    spaceId: SPACE_A,
    displayName: "Gmail",
    status: "connected",
    connectorId: "mail",
    provider: "gmail",
    secretId: "secret-gmail",
    providerRef: "provider-ref",
    metadata: { token: "meta-token" },
  },
  {
    id: "connection-pending",
    userId: MEMBER,
    spaceId: SPACE_A,
    displayName: "Pending",
    status: "pending",
    connectorId: "mail",
    provider: "gmail",
    secretId: "secret-pending",
  },
  {
    id: "connection-old",
    userId: MEMBER,
    spaceId: SPACE_B,
    displayName: "Old",
    status: "revoked",
    connectorId: "mail",
    provider: "gmail",
    secretId: "secret-old",
  },
  {
    id: "connection-broken",
    userId: MEMBER,
    spaceId: SPACE_A,
    displayName: "Broken",
    status: "error",
    connectorId: "chat",
    provider: "chat",
    secretId: "secret-broken",
  },
  {
    id: "connection-foreign",
    userId: MEMBER,
    spaceId: SPACE_OTHER,
    displayName: "Foreign mail",
    status: "connected",
    connectorId: "mail",
    provider: "gmail",
    secretId: "secret-foreign",
  },
  {
    id: "connection-coworker",
    userId: COWORKER,
    spaceId: SPACE_A,
    displayName: "Coworker mail",
    status: "connected",
    connectorId: "mail",
    provider: "gmail",
    secretId: "secret-coworker",
  },
];

const audits = [{ id: "audit-1" }, { id: "audit-2" }];

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  for (const [key, expected] of Object.entries(where)) {
    if (key === "organization") continue;
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      const filter = expected as Row;
      if ("not" in filter) {
        if (row[key] === filter.not) return false;
        continue;
      }
      if ("in" in filter) {
        if (!(filter.in as unknown[]).includes(row[key])) return false;
        continue;
      }
    }
    if (row[key] !== expected) return false;
  }
  return true;
}

function pick(row: Row, select: Record<string, boolean> | undefined): Row {
  if (!select) return { ...row };
  const picked: Row = {};
  for (const [key, enabled] of Object.entries(select)) if (enabled) picked[key] = row[key];
  return picked;
}

function refuseWrite(label: string) {
  const fail = vi.fn(async () => {
    throw new Error(`${label} write`);
  });
  return {
    create: fail,
    createMany: fail,
    update: fail,
    updateMany: fail,
    delete: fail,
    deleteMany: fail,
  };
}

function listing(rows: Row[]) {
  return {
    ...refuseWrite("resource"),
    findMany: vi.fn(async ({ where, select }: { where?: Row; select?: Record<string, boolean> }) =>
      rows.filter((row) => matches(row, where)).map((row) => pick(row, select)),
    ),
  };
}

function db() {
  const memberFind = vi.fn(async ({ where }: { where: Row }) => {
    const row = members.find((member) => matches(member, where));
    if (!row) return null;
    return where.role || where.organization ? { role: row.role } : { userId: row.userId };
  });
  return {
    member: { ...refuseWrite("member"), findFirst: memberFind },
    space: listing(spaces),
    bot: listing(bots),
    workflowDefinition: listing(workflows),
    workflowVersion: listing(versions),
    organizationIntegrationResource: listing(integrations),
    organizationIntegrationCredential: {
      ...refuseWrite("credential"),
      findMany: vi.fn(async () => {
        throw new Error("credential read");
      }),
    },
    connection: listing(connections),
    auditEvent: {
      ...refuseWrite("audit"),
      findMany: vi.fn(async () => audits.map((row) => ({ ...row }))),
    },
    memberFind,
  };
}

function list(prisma: ReturnType<typeof db>, userId: string, memberUserId = MEMBER) {
  return organizationMemberOffboardingInventory(prisma as never, {
    organizationId: ORG,
    userId,
    memberUserId,
  });
}

describe("organizationMemberOffboardingInventory", () => {
  it("lists only what the member owns or created in the authorized organization", async () => {
    const prisma = db();
    const inventory = await list(prisma, ADMIN);

    expect(OrganizationMemberOffboardingInventorySchema.parse(inventory)).toEqual({
      organizationId: ORG,
      userId: MEMBER,
      resources: [
        {
          kind: "agent",
          id: "bot-dispatch",
          name: "Dispatch",
          spaceId: SPACE_A,
          relation: "owner",
          reassignmentRequired: false,
        },
        {
          kind: "agent",
          id: "bot-notes",
          name: "Notes",
          spaceId: SPACE_B,
          relation: "owner",
          reassignmentRequired: false,
        },
        {
          kind: "workflow",
          id: "flow-intake",
          name: "Intake",
          spaceId: SPACE_A,
          relation: "owner",
          reassignmentRequired: false,
        },
        {
          kind: "workflow",
          id: "flow-published",
          name: "Published",
          spaceId: SPACE_A,
          relation: "creator",
          reassignmentRequired: false,
        },
        {
          kind: "integration",
          id: "integration-crm",
          name: "CRM",
          relation: "creator",
          reassignmentRequired: false,
        },
        {
          kind: "connection",
          id: "connection-broken",
          name: "Broken",
          spaceId: SPACE_A,
          relation: "owner",
          reassignmentRequired: false,
          status: "error",
          connectorId: "chat",
          provider: "chat",
        },
        {
          kind: "connection",
          id: "connection-gmail",
          name: "Gmail",
          spaceId: SPACE_A,
          relation: "owner",
          reassignmentRequired: true,
          status: "connected",
          connectorId: "mail",
          provider: "gmail",
        },
        {
          kind: "connection",
          id: "connection-old",
          name: "Old",
          spaceId: SPACE_B,
          relation: "owner",
          reassignmentRequired: false,
          status: "revoked",
          connectorId: "mail",
          provider: "gmail",
        },
        {
          kind: "connection",
          id: "connection-pending",
          name: "Pending",
          spaceId: SPACE_A,
          relation: "owner",
          reassignmentRequired: true,
          status: "pending",
          connectorId: "mail",
          provider: "gmail",
        },
      ],
    });
    expect(findSensitivePayloadKey(inventory)).toBeUndefined();
    const serialized = JSON.stringify(inventory);
    for (const hidden of [
      "secret-gmail",
      "secret-pending",
      "secret-old",
      "secret-broken",
      "secret-foreign",
      "secret-coworker",
      "provider-ref",
      "meta-token",
      "safety-token",
      "foreign-token",
      "draft-token",
      "secret-instructions",
      "foreign-instructions",
      "Foreign agent",
      "Foreign flow",
      "Foreign mail",
      "Foreign integration",
      "Coworker agent",
      "Coworker flow",
      "Coworker mail",
      "Payroll",
    ]) {
      expect(serialized).not.toContain(hidden);
    }
    expect(prisma.memberFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: ORG,
          userId: ADMIN,
          role: { not: "guest" },
          organization: LIVE_ORGANIZATION,
        }),
      }),
    );
    const connectionWhere = prisma.connection.findMany.mock.calls[0]?.[0].where;
    expect(connectionWhere).toEqual({
      spaceId: { in: [SPACE_A, SPACE_B] },
      userId: MEMBER,
    });
    expect(audits).toEqual([{ id: "audit-1" }, { id: "audit-2" }]);
    expect(prisma.auditEvent.delete).not.toHaveBeenCalled();
    expect(prisma.auditEvent.deleteMany).not.toHaveBeenCalled();
    expect(prisma.auditEvent.update).not.toHaveBeenCalled();
    expect(prisma.auditEvent.updateMany).not.toHaveBeenCalled();
    expect(prisma.organizationIntegrationCredential.findMany).not.toHaveBeenCalled();
    expect(prisma.connection.deleteMany).not.toHaveBeenCalled();
    expect(prisma.bot.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a caller from another organization before reading resources", async () => {
    const prisma = db();
    await expect(list(prisma, "outsider")).rejects.toBeInstanceOf(IsolationError);
    expect(prisma.bot.findMany).not.toHaveBeenCalled();
    expect(prisma.connection.findMany).not.toHaveBeenCalled();
  });

  it("rejects a guest caller the same way as someone who is not a member", async () => {
    const prisma = db();
    await expect(list(prisma, "guest")).rejects.toBeInstanceOf(IsolationError);
    expect(prisma.connection.findMany).not.toHaveBeenCalled();
  });

  it("rejects a member who is not an owner or admin", async () => {
    const prisma = db();
    await expect(list(prisma, COWORKER)).rejects.toBeInstanceOf(OrganizationAdminRequiredError);
    expect(prisma.workflowDefinition.findMany).not.toHaveBeenCalled();
  });

  it("rejects a target who is not a member of the authorized organization", async () => {
    const prisma = db();
    await expect(list(prisma, ADMIN, "outsider")).rejects.toBeInstanceOf(
      OrganizationMemberNotFoundError,
    );
    expect(prisma.space.findMany).not.toHaveBeenCalled();
  });

  it("includes a guest member's own agents and nothing from another organization", async () => {
    const prisma = db();
    const inventory = await list(prisma, ADMIN, "guest");
    expect(inventory.resources).toEqual([
      {
        kind: "agent",
        id: "bot-guest",
        name: "Leftover",
        spaceId: SPACE_A,
        relation: "owner",
        reassignmentRequired: false,
      },
    ]);
  });

  it("lists an integration the member created when the organization has no spaces", async () => {
    const prisma = db();
    prisma.space.findMany.mockResolvedValueOnce([]);
    const inventory = await list(prisma, ADMIN);
    expect(inventory.resources).toEqual([
      {
        kind: "integration",
        id: "integration-crm",
        name: "CRM",
        relation: "creator",
        reassignmentRequired: false,
      },
    ]);
    expect(prisma.bot.findMany).not.toHaveBeenCalled();
    expect(prisma.workflowDefinition.findMany).not.toHaveBeenCalled();
    expect(prisma.connection.findMany).not.toHaveBeenCalled();
  });
});

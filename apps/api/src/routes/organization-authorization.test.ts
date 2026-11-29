import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAuthorizationRole: vi.fn(),
  listAuthorizationRoles: vi.fn(),
  assignMemberAuthorizationRole: vi.fn(),
  recordAuditEvent: vi.fn(async () => "recorded"),
  publishOrganizationChange: vi.fn(),
}));

vi.mock("@ella/db", () => ({
  createAuthorizationRole: mocks.createAuthorizationRole,
  listAuthorizationRoles: mocks.listAuthorizationRoles,
  assignMemberAuthorizationRole: mocks.assignMemberAuthorizationRole,
  recordAuditEvent: mocks.recordAuditEvent,
  runAsSystem: (_reason: string, work: () => unknown) => work(),
}));

import { organizationAuthorizationRoutes } from "./organization-authorization.js";

const endpoint = () => ({ handler: (implementation: unknown) => implementation });
const authed = {
  organizations: {
    authorization: {
      roles: { list: endpoint(), create: endpoint(), update: endpoint(), remove: endpoint() },
      departments: {
        list: endpoint(),
        create: endpoint(),
        update: endpoint(),
        remove: endpoint(),
      },
      members: {
        list: endpoint(),
        assignRole: endpoint(),
        unassignRole: endpoint(),
        assignDepartment: endpoint(),
        unassignDepartment: endpoint(),
      },
    },
  },
};

function context() {
  return {
    authed,
    actor: { userId: "user-owner", spaceId: "space-1" },
    deps: {
      prisma: {},
      events: { publishOrganizationChange: mocks.publishOrganizationChange },
    },
  };
}

function invoke(route: unknown, request: unknown): Promise<unknown> {
  return (route as (input: unknown) => Promise<unknown>)(request);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("organization authorization routes", () => {
  it("uses the management service and records the committed policy version", async () => {
    const role = {
      id: "role-1",
      organizationId: "org-1",
      key: "support",
      name: "Support",
      kind: "custom",
      permissions: [],
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:00:00.000Z",
    };
    mocks.createAuthorizationRole.mockResolvedValue({ value: role, policyVersion: 7 });
    const routes = organizationAuthorizationRoutes(context() as never);
    const input = {
      organizationId: "org-1",
      key: "support",
      name: "Support",
      permissions: [],
    };

    await expect(
      invoke(routes.authorization.roles.create, { context: context(), input }),
    ).resolves.toEqual(role);
    expect(mocks.createAuthorizationRole).toHaveBeenCalledWith(
      {},
      {
        userId: "user-owner",
        spaceId: "space-1",
        ...input,
      },
    );
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "authorization.role.created",
        organizationId: "org-1",
        target: { type: "role", id: "role-1", label: "Support" },
        metadata: { authorizationPolicyVersion: 7 },
      }),
    );
    expect(mocks.publishOrganizationChange).toHaveBeenCalledWith("org-1");
  });

  it("does not audit or announce a refused management change", async () => {
    mocks.assignMemberAuthorizationRole.mockRejectedValue(new Error("forbidden"));
    const routes = organizationAuthorizationRoutes(context() as never);

    await expect(
      invoke(routes.authorization.members.assignRole, {
        context: context(),
        input: {
          organizationId: "org-1",
          memberId: "member-1",
          roleId: "role-1",
        },
      }),
    ).rejects.toThrow("forbidden");
    expect(mocks.recordAuditEvent).not.toHaveBeenCalled();
    expect(mocks.publishOrganizationChange).not.toHaveBeenCalled();
  });

  it("returns role lists without turning the handler into a second policy engine", async () => {
    mocks.listAuthorizationRoles.mockResolvedValue([]);
    const routes = organizationAuthorizationRoutes(context() as never);

    await expect(
      invoke(routes.authorization.roles.list, {
        context: context(),
        input: { organizationId: "org-1" },
      }),
    ).resolves.toEqual([]);
    expect(mocks.listAuthorizationRoles).toHaveBeenCalledWith(
      {},
      {
        userId: "user-owner",
        spaceId: "space-1",
        organizationId: "org-1",
      },
    );
  });
});

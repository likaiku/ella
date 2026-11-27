import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import {
  leaveOrganization,
  OrganizationOwnerLeaveError,
  PersonalWorkspaceLeaveError,
} from "./organizations.js";
import type { SpaceDeparture } from "./space-members.js";
import { leaveSpace, SpaceOwnerCannotLeaveError } from "./space-members.js";

vi.mock("./space-members.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./space-members.js")>()),
  leaveSpace: vi.fn(),
}));

type OrganizationMembership = { role: string; organization: { kind: string } } | null;

function fakePrisma(
  membership: OrganizationMembership,
  spaceMemberships: Array<{ spaceId: string; role: string }> = [],
) {
  const member = {
    findUnique: vi.fn(async () => membership),
    deleteMany: vi.fn(async () => ({ count: 1 })),
  };
  const spaceMember = { findMany: vi.fn(async () => spaceMemberships) };
  const session = { updateMany: vi.fn(async () => ({ count: 1 })) };
  return {
    member,
    spaceMember,
    session,
    prisma: { member, spaceMember, session } as unknown as PrismaClient,
  };
}

const departure: SpaceDeparture = {
  cancelledRunIds: [],
  continuationRunIds: [],
  computers: [],
  heldControls: [],
  events: [],
};

beforeEach(() => {
  vi.mocked(leaveSpace).mockReset().mockResolvedValue(departure);
});

describe("leaving an organization", () => {
  it("leaves only that organization's Spaces, then the membership and the session pin", async () => {
    const { prisma, member, spaceMember, session } = fakePrisma(
      { role: "member", organization: { kind: "enterprise" } },
      [
        { spaceId: "team-main", role: "member" },
        { spaceId: "team-side", role: "member" },
      ],
    );
    const departed: string[] = [];

    await leaveOrganization(prisma, { userId: "ada", organizationId: "team" }, async (left) => {
      departed.push(left.spaceId);
    });

    expect(spaceMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: "team", userId: "ada" },
        select: { spaceId: true, role: true },
      }),
    );
    expect(vi.mocked(leaveSpace).mock.calls.map(([, input]) => input)).toEqual([
      { spaceId: "team-main", userId: "ada" },
      { spaceId: "team-side", userId: "ada" },
    ]);
    expect(departed).toEqual(["team-main", "team-side"]);
    expect(member.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: "team", userId: "ada" },
    });
    expect(session.updateMany).toHaveBeenCalledWith({
      where: { userId: "ada", activeOrganizationId: "team" },
      data: { activeOrganizationId: null },
    });
  });

  it("refuses to leave the personal workspace", async () => {
    const { prisma, spaceMember, member } = fakePrisma({
      role: "admin",
      organization: { kind: "personal" },
    });

    await expect(
      leaveOrganization(prisma, { userId: "ada", organizationId: "home" }, async () => undefined),
    ).rejects.toBeInstanceOf(PersonalWorkspaceLeaveError);
    expect(spaceMember.findMany).not.toHaveBeenCalled();
    expect(member.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses an owner, who deletes the organization instead", async () => {
    const { prisma, spaceMember } = fakePrisma({
      role: "owner",
      organization: { kind: "enterprise" },
    });

    await expect(
      leaveOrganization(prisma, { userId: "ada", organizationId: "team" }, async () => undefined),
    ).rejects.toBeInstanceOf(OrganizationOwnerLeaveError);
    expect(spaceMember.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["a non-member", null],
    ["a guest", { role: "guest", organization: { kind: "enterprise" } }],
  ])("treats %s as if the organization did not exist", async (_label, membership) => {
    const { prisma } = fakePrisma(membership as OrganizationMembership);

    await expect(
      leaveOrganization(prisma, { userId: "ada", organizationId: "team" }, async () => undefined),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("refuses before any Space is left while the member still owns one", async () => {
    const { prisma, member } = fakePrisma({ role: "admin", organization: { kind: "enterprise" } }, [
      { spaceId: "team-main", role: "owner" },
    ]);

    await expect(
      leaveOrganization(prisma, { userId: "ada", organizationId: "team" }, async () => undefined),
    ).rejects.toBeInstanceOf(SpaceOwnerCannotLeaveError);
    expect(leaveSpace).not.toHaveBeenCalled();
    expect(member.deleteMany).not.toHaveBeenCalled();
  });
});

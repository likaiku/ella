import { describe, expect, it, vi } from "vitest";
import { resolveWorkspace } from "../spaces/workspace.js";
import type { PrismaClient } from "./client.js";
import { IsolationError, requireMembership } from "./scope.js";

function prismaForMembership(
  found: boolean,
  lastActive: string[] = [],
  session: {
    pinned?: string | null;
    member?: boolean;
    winner?: string;
  } = {},
) {
  return {
    $queryRaw: vi.fn(async () => lastActive.map((spaceId) => ({ spaceId }))),
    session: {
      findUnique: vi.fn(async () => ({ activeOrganizationId: session.winner ?? null })),
      updateMany: vi.fn(async () => ({ count: session.winner ? 0 : 1 })),
    },
    space: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        organizationId: `org-of-${where.id}`,
      })),
    },
    spaceMember: {
      findUnique: vi.fn(
        async ({ where }: { where: { spaceId_userId: { spaceId: string; userId: string } } }) => {
          const { spaceId } = where.spaceId_userId;
          return found ? workspaceRow(spaceId) : null;
        },
      ),
      findFirst: vi.fn(
        async ({
          where,
          select,
        }: {
          where: { spaceId?: string; organizationId?: string };
          select: Record<string, unknown>;
        }) => {
          if (select.id) return session.member === false ? null : { id: "space-member-1" };
          if (select.organizationId) return { organizationId: "org-first" };
          if (session.member === false && where.organizationId === session.pinned) return null;
          return found ? { spaceId: where.spaceId ?? "space-default" } : null;
        },
      ),
    },
    deploymentSettings: {
      findUnique: vi.fn(async () => ({ ownerUserId: "user-1" })),
    },
  } as unknown as PrismaClient;
}

function workspaceRow(spaceId: string) {
  return {
    id: "space-member-1",
    spaceId,
    role: "owner",
    space: {
      organizationId: `org-of-${spaceId}`,
      organization: { kind: "personal", members: [{ role: "owner" }] },
    },
  };
}

const user = { id: "user-1", email: "owner@example.test" };
const signedIn = (activeOrganizationId: string | null = null) => ({
  id: "session-1",
  activeOrganizationId,
});

describe("requireMembership", () => {
  it("scopes the actor without granting privileges to a stored deployment owner", async () => {
    const prisma = prismaForMembership(true);

    await expect(requireMembership(prisma, user, "space-support")).resolves.toEqual({
      userId: "user-1",
      spaceId: "space-support",
      email: "owner@example.test",
      isDeploymentOwner: false,
    });
    expect(prisma.spaceMember.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId_userId: { spaceId: "space-support", userId: "user-1" } },
      }),
    );
  });

  it("rejects a requested space the user does not belong to", async () => {
    await expect(
      requireMembership(prismaForMembership(false), user, "space-foreign"),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("selects the explicit default Space before older non-default memberships", async () => {
    const prisma = prismaForMembership(true);

    await requireMembership(prisma, user);

    expect(prisma.spaceMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", organizationId: "org-first", space: { deletingAt: null } },
        orderBy: [{ space: { isDefault: "desc" } }, { createdAt: "asc" }, { id: "asc" }],
      }),
    );
  });

  it("without a requested Space, opens the organization the user was last active in", async () => {
    const prisma = prismaForMembership(true, ["space-recent"]);

    await requireMembership(prisma, user, null, signedIn());

    expect(prisma.spaceMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "user-1",
          organizationId: "org-of-space-recent",
          space: { deletingAt: null },
        },
      }),
    );
    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { id: "session-1", userId: "user-1", activeOrganizationId: null },
      data: { activeOrganizationId: "org-of-space-recent" },
    });
  });

  it("keeps a session in the organization it was first given", async () => {
    const prisma = prismaForMembership(true, ["space-elsewhere"], { pinned: "org-pinned" });

    await requireMembership(prisma, user, null, signedIn("org-pinned"));

    expect(prisma.spaceMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", organizationId: "org-pinned", space: { deletingAt: null } },
        select: expect.objectContaining({ spaceId: true }),
      }),
    );
    expect(prisma.spaceMember.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.session.findUnique).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
  });

  it("pins a session with no finished runs to the organization it opens", async () => {
    const prisma = prismaForMembership(true, []);

    await requireMembership(prisma, user, null, signedIn());

    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { id: "session-1", userId: "user-1", activeOrganizationId: null },
      data: { activeOrganizationId: "org-first" },
    });
  });

  it("follows the pin a concurrent first request wrote", async () => {
    const prisma = prismaForMembership(true, ["space-recent"], { winner: "org-winner" });

    await requireMembership(prisma, user, null, signedIn());

    expect(prisma.spaceMember.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", organizationId: "org-winner", space: { deletingAt: null } },
      }),
    );
  });

  it("moves a session on from an organization the user left", async () => {
    const prisma = prismaForMembership(true, ["space-recent"], {
      pinned: "org-gone",
      member: false,
    });

    await requireMembership(prisma, user, null, signedIn("org-gone"));

    expect(prisma.spaceMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "user-1",
          organizationId: "org-of-space-recent",
          space: { deletingAt: null },
        },
      }),
    );
    expect(prisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ activeOrganizationId: "org-gone" }),
      }),
    );
  });

  it("does not look up recent activity for a requested Space", async () => {
    const prisma = prismaForMembership(true, ["space-recent"]);

    await expect(requireMembership(prisma, user, "space-support")).resolves.toMatchObject({
      spaceId: "space-support",
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("resolveWorkspace", () => {
  it("reports the Space as a personal workspace of the organization that owns it", async () => {
    const prisma = prismaForMembership(true);

    const { actor, workspace } = await resolveWorkspace(prisma, user, "space-support");

    expect(actor.spaceId).toBe("space-support");
    expect(workspace).toEqual({
      workspaceId: "space-support",
      organizationId: "org-of-space-support",
      workspaceType: "personal",
      membershipId: "space-member-1",
      organizationRole: "owner",
      spaceRole: "owner",
    });
  });

  it("reads a shared organization as an enterprise workspace", async () => {
    const prisma = prismaForMembership(true);
    vi.mocked(prisma.spaceMember.findUnique).mockResolvedValueOnce({
      id: "space-member-2",
      spaceId: "space-team",
      role: "member",
      space: {
        organizationId: "org-team",
        organization: { kind: "enterprise", members: [{ role: "admin" }] },
      },
    } as never);

    const { workspace } = await resolveWorkspace(prisma, user, "space-team");

    expect(workspace.workspaceType).toBe("enterprise");
    expect(workspace.organizationRole).toBe("admin");
    expect(workspace.spaceRole).toBe("member");
  });
});

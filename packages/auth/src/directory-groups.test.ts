import { describe, expect, it, vi } from "vitest";
import {
  applyDirectoryGroupRoles,
  DIRECTORY_CONNECTION_ID,
  directoryRoleExists,
  directoryRoleKey,
} from "./directory-groups.js";

type Role = { id: string; organizationId: string; key: string };

function store(input: {
  memberships?: Array<{ id: string; organizationId: string }>;
  groups?: string[];
  roles?: Role[];
  held?: Array<{ memberId: string; roleId: string }>;
}) {
  const created: unknown[] = [];
  const deleted: unknown[] = [];
  const bumped: string[] = [];
  return {
    created,
    deleted,
    bumped,
    client: {
      member: {
        findMany: vi.fn(async () => input.memberships ?? []),
      },
      scimGroup: {
        findMany: vi.fn(async () => (input.groups ?? []).map((displayName) => ({ displayName }))),
      },
      authorizationRole: {
        findMany: vi.fn(async ({ where }: { where: { key: { in: string[] } } }) =>
          (input.roles ?? []).filter((role) => where.key.in.includes(role.key)),
        ),
      },
      authorizationMemberRole: {
        findMany: vi.fn(async () => input.held ?? []),
      },
      $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) =>
        work({
          authorizationMemberRole: {
            createMany: async ({ data }: { data: unknown[] }) => void created.push(...data),
            deleteMany: async ({ where }: { where: { OR: unknown[] } }) =>
              void deleted.push(...where.OR),
          },
          authorizationPolicyState: {
            upsert: async ({ where }: { where: { organizationId: string } }) =>
              void bumped.push(where.organizationId),
          },
        }),
      ),
    },
  };
}

const directory = {
  userId: "user-1",
  provisioningDomainId: DIRECTORY_CONNECTION_ID,
  connectionId: DIRECTORY_CONNECTION_ID,
};

describe("directory role keys", () => {
  it("turn a group name into the key an administrator gives a custom role", () => {
    expect(directoryRoleKey("Data Science")).toBe("data-science");
    expect(directoryRoleKey("  Data.Science  ")).toBe("data-science");
    expect(directoryRoleKey("Support / Tier 2")).toBe("support-tier-2");
    expect(directoryRoleKey("!!!")).toBe("");
  });
});

describe("directory group roles", () => {
  it("grants the role a group names in every organization that has it", async () => {
    const fake = store({
      memberships: [
        { id: "member-a", organizationId: "org-a" },
        { id: "member-b", organizationId: "org-b" },
      ],
      groups: ["Analysts"],
      roles: [
        { id: "role-a", organizationId: "org-a", key: "analysts" },
        { id: "role-b", organizationId: "org-b", key: "analysts" },
      ],
    });

    await applyDirectoryGroupRoles(fake.client as never, { ...directory, roleKeys: ["analysts"] });

    expect(fake.created).toEqual([
      { memberId: "member-a", roleId: "role-a", organizationId: "org-a" },
      { memberId: "member-b", roleId: "role-b", organizationId: "org-b" },
    ]);
    expect(fake.bumped).toEqual(["org-a", "org-b"]);
    expect(fake.deleted).toEqual([]);
  });

  it("leaves a role the directory does not name alone", async () => {
    const fake = store({
      memberships: [{ id: "member-a", organizationId: "org-a" }],
      groups: ["Analysts"],
      roles: [
        { id: "role-a", organizationId: "org-a", key: "analysts" },
        { id: "role-b", organizationId: "org-a", key: "hiring" },
      ],
      held: [
        { memberId: "member-a", roleId: "role-a" },
        // An administrator granted `hiring` by hand; no group names it.
        { memberId: "member-a", roleId: "role-b" },
      ],
    });

    await applyDirectoryGroupRoles(fake.client as never, {
      ...directory,
      roleKeys: ["analysts"],
    });

    expect(fake.deleted).toEqual([]);
    expect(fake.created).toEqual([]);
    expect(fake.bumped).toEqual([]);
  });

  it("removes the role of a group that went away", async () => {
    const fake = store({
      memberships: [{ id: "member-a", organizationId: "org-a" }],
      groups: ["Analysts"],
      roles: [
        { id: "role-a", organizationId: "org-a", key: "analysts" },
        { id: "role-b", organizationId: "org-a", key: "contractors" },
      ],
      held: [
        { memberId: "member-a", roleId: "role-b" },
        { memberId: "member-a", roleId: "role-a" },
      ],
    });

    await applyDirectoryGroupRoles(fake.client as never, { ...directory, roleKeys: [] });

    expect(fake.deleted).toEqual([{ memberId: "member-a", roleId: "role-a" }]);
    expect(fake.created).toEqual([]);
    expect(fake.bumped).toEqual(["org-a"]);
  });

  it("does nothing for someone who belongs to no organization", async () => {
    const fake = store({ memberships: [], groups: ["Analysts"] });

    await applyDirectoryGroupRoles(fake.client as never, { ...directory, roleKeys: ["analysts"] });

    expect(fake.client.authorizationRole.findMany).not.toHaveBeenCalled();
    expect(fake.client.$transaction).not.toHaveBeenCalled();
  });
});

describe("directory role existence", () => {
  it("accepts only a custom role key some organization defined", async () => {
    const findFirst = vi.fn(async ({ where }: { where: { key: string } }) =>
      where.key === "analysts" ? { id: "role-a" } : null,
    );
    const prisma = { authorizationRole: { findFirst } };

    await expect(directoryRoleExists(prisma as never, "analysts")).resolves.toBe(true);
    await expect(directoryRoleExists(prisma as never, "owner")).resolves.toBe(false);
    await expect(directoryRoleExists(prisma as never, "")).resolves.toBe(false);
    expect(findFirst).toHaveBeenCalledWith({
      where: { key: "owner", kind: "custom" },
      select: { id: true },
    });
  });
});

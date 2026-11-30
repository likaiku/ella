import { describe, expect, it, vi } from "vitest";
import { authorizeAgentConfiguration } from "./agent-config-authorization.js";

function fixture(allowed: boolean) {
  const prisma = {
    bot: {
      findFirst: vi.fn(async () => ({
        id: "bot",
        spaceId: "space",
        userId: "owner",
        space: { organizationId: "org" },
      })),
    },
    member: { findUnique: vi.fn(async () => ({ id: "member", role: "member" })) },
    spaceMember: {
      findUnique: vi.fn(async () => ({ id: "membership", role: "member", organizationId: "org" })),
    },
    authorizationRole: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () =>
        allowed
          ? [
              {
                id: "custom",
                organizationId: "org",
                permissions: [{ permissionKey: "bot:manage", scope: "space" }],
              },
            ]
          : [],
      ),
    },
    authorizationMemberDepartment: { findMany: vi.fn(async () => []) },
    authorizationPolicyState: { findUnique: vi.fn(async () => null) },
  };
  return prisma as never;
}

const input = { botId: "bot", spaceId: "space", actorUserId: "user" };

describe("authorizeAgentConfiguration", () => {
  it("allows an actor with the current space bot manage permission", async () => {
    await expect(authorizeAgentConfiguration(fixture(true), input)).resolves.toBeUndefined();
  });
  it("denies an actor without the current permission", async () => {
    await expect(authorizeAgentConfiguration(fixture(false), input)).rejects.toThrow(
      "not authorized",
    );
  });
  it("does not reveal a bot from another space", async () => {
    const prisma = fixture(true);
    (
      prisma as unknown as { bot: { findFirst: ReturnType<typeof vi.fn> } }
    ).bot.findFirst.mockResolvedValue(null);
    await expect(authorizeAgentConfiguration(prisma, input)).rejects.toThrow("Agent not found");
  });
});

import type { AuthorizationSubject } from "@ella/contracts";
import { ClientError } from "@ella/core";
import { AVAILABILITY_SELECT, availableInSpace } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { builtinAgentTools } from "../tools/builtin.tool-definition.js";
import type {
  BusinessCapabilityServerRow,
  BusinessCapabilitySkillRow,
} from "./business-capability-query.js";
import {
  businessCapabilityCatalogFrom,
  readBusinessCapabilityCatalog,
} from "./business-capability-query.js";

const spaceA = "space-a";
const spaceB = "space-b";
const organizationId = "org-1";
const actor = { userId: "user-1", spaceId: spaceA };

function tool(name: string) {
  const found = builtinAgentTools.find((entry) => entry.name === name);
  if (!found?.manifest) throw new Error(`Missing builtin tool ${name}`);
  return { name: found.name, manifest: found.manifest };
}

function subject(
  spaceId: string,
  permissions: AuthorizationSubject["permissions"],
): AuthorizationSubject {
  return {
    userId: actor.userId,
    organizationId,
    spaceId,
    organizationRole: "member",
    spaceRole: "member",
    roleIds: ["role-1"],
    departmentIds: [],
    permissions,
    policyVersion: 1,
  };
}

const skills: BusinessCapabilitySkillRow[] = [
  {
    id: "skill-a",
    name: "Support playbook",
    spaceId: spaceA,
    allSpaces: false,
    availableIn: [{ spaceId: spaceB }],
  },
  {
    id: "skill-b",
    name: "Other space skill",
    spaceId: spaceB,
    allSpaces: false,
  },
  {
    id: "skill-shared",
    name: "Shared playbook",
    spaceId: spaceB,
    allSpaces: true,
  },
];

const mcpServers: BusinessCapabilityServerRow[] = [
  {
    id: "mcp-a",
    name: "Docs server",
    spaceId: spaceA,
    allSpaces: false,
    enabled: true,
  },
  {
    id: "mcp-off",
    name: "Off server",
    spaceId: spaceA,
    allSpaces: false,
    enabled: false,
  },
  {
    id: "mcp-b",
    name: "Other server",
    spaceId: spaceB,
    allSpaces: false,
    enabled: true,
  },
];

function memberDb(rows: {
  skills: BusinessCapabilitySkillRow[];
  mcpServers: BusinessCapabilityServerRow[];
}) {
  const skillFind = vi.fn(async () => rows.skills);
  const serverFind = vi.fn(async () => rows.mcpServers);
  const prisma = {
    space: { findUnique: vi.fn(async () => ({ organizationId })) },
    member: { findUnique: vi.fn(async () => ({ id: "member-1", role: "member" })) },
    spaceMember: {
      findUnique: vi.fn(async () => ({ id: "sm-1", role: "member", organizationId })),
    },
    authorizationRole: {
      findUnique: vi.fn(async () => ({ id: "role-member", organizationId, key: "member" })),
      findMany: vi.fn(async () => []),
    },
    authorizationMemberDepartment: { findMany: vi.fn(async () => []) },
    authorizationPolicyState: { findUnique: vi.fn(async () => ({ version: 1 })) },
    agentSkill: { findMany: skillFind },
    mcpServer: { findMany: serverFind },
  };
  return { prisma, skillFind, serverFind };
}

describe("business capability catalog query", () => {
  it("reads the current Space with the availability helper and drops other spaces", async () => {
    const { prisma, skillFind, serverFind } = memberDb({ skills, mcpServers });
    const catalog = await readBusinessCapabilityCatalog(prisma as never, actor);
    const ids = catalog.capabilities.map((entry) => entry.id);

    expect(skillFind).toHaveBeenCalledWith({
      where: availableInSpace(actor),
      select: {
        id: true,
        name: true,
        spaceId: true,
        allSpaces: true,
        availableIn: AVAILABILITY_SELECT,
      },
    });
    expect(serverFind).toHaveBeenCalledWith({
      where: { integrationId: null, ...availableInSpace(actor) },
      select: {
        id: true,
        name: true,
        spaceId: true,
        allSpaces: true,
        enabled: true,
        availableIn: AVAILABILITY_SELECT,
      },
    });
    expect(catalog.spaceId).toBe(spaceA);
    expect(ids).toContain("builtin:read_file");
    expect(ids).toContain("builtin:write_file");
    expect(ids).toContain("skill-a");
    expect(ids).toContain("skill-shared");
    expect(ids).toContain("mcp-a");
    expect(ids).not.toContain("skill-b");
    expect(ids).not.toContain("mcp-b");
    expect(ids).not.toContain("mcp-off");
    const playbook = catalog.capabilities.find((entry) => entry.id === "skill-a");
    expect(playbook?.spaceIds).toEqual([spaceA]);
    for (const entry of catalog.capabilities) {
      expect(entry).not.toHaveProperty("endpoint");
      expect(entry).not.toHaveProperty("headers");
      expect(entry).not.toHaveProperty("content");
      expect(entry).not.toHaveProperty("secretId");
    }
  });

  it("does not read skills or servers for someone who is not a member of the Space", async () => {
    const { prisma, skillFind, serverFind } = memberDb({ skills, mcpServers });
    prisma.member.findUnique.mockResolvedValueOnce(null as never);
    const catalog = await readBusinessCapabilityCatalog(prisma as never, actor);
    expect(catalog.capabilities).toEqual([]);
    expect(skillFind).not.toHaveBeenCalled();
    expect(serverFind).not.toHaveBeenCalled();
  });

  it("refuses a Space that does not exist", async () => {
    const prisma = { space: { findUnique: vi.fn(async () => null) } };
    await expect(readBusinessCapabilityCatalog(prisma as never, actor)).rejects.toBeInstanceOf(
      ClientError,
    );
  });

  it("keeps a tool manifest from granting a call the subject is not allowed", () => {
    const readOnly = subject(spaceA, [
      { key: "space:read", scope: "space" },
      { key: "tool:use", scope: "space" },
    ]);
    const catalog = businessCapabilityCatalogFrom({
      spaceId: spaceA,
      organizationId,
      subject: readOnly,
      tools: [tool("read_file"), tool("write_file")],
      skills,
      mcpServers,
    });
    const ids = catalog.capabilities.map((entry) => entry.id);
    expect(tool("write_file").manifest.effect).toBe("workspace_write");
    expect(ids).toContain("builtin:read_file");
    expect(ids).not.toContain("builtin:write_file");
    expect(ids).toContain("skill-a");
    expect(ids).toContain("mcp-a");
    expect(ids).not.toContain("skill-b");
    expect(ids).not.toContain("mcp-b");
    expect(ids).not.toContain("mcp-off");

    const elsewhere = businessCapabilityCatalogFrom({
      spaceId: spaceA,
      organizationId,
      subject: subject(spaceB, [
        { key: "space:read", scope: "space" },
        { key: "tool:use", scope: "space" },
        { key: "tool:execute", scope: "space" },
      ]),
      tools: [tool("read_file"), tool("write_file")],
      skills,
      mcpServers,
    });
    expect(elsewhere.capabilities).toEqual([]);
  });
});

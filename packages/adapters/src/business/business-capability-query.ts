import type { ToolEffect, ToolManifest } from "@ella/adapter-kit";
import type { AuthorizationPermissionKey, AuthorizationSubject } from "@ella/contracts";
import { ClientError, evaluateAuthorization } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  AVAILABILITY_SELECT,
  availableInSpace,
  resolveAuthorizationContext,
  spaceAvailability,
} from "@ella/db";
import { builtinAgentTools } from "../tools/builtin.tool-definition.js";
import { buildBusinessCapabilityCatalog } from "./business-capability-catalog.js";

type AvailabilityRow = {
  spaceId: string;
  allSpaces: boolean;
  availableIn?: Array<{ spaceId: string }>;
};

export type BusinessCapabilitySkillRow = AvailabilityRow & {
  id: string;
  name: string;
};

export type BusinessCapabilityServerRow = BusinessCapabilitySkillRow & {
  enabled: boolean;
};

type BusinessCapabilityDb = Pick<PrismaClient, "space" | "agentSkill" | "mcpServer"> &
  Parameters<typeof resolveAuthorizationContext>[0];

const skillSelect = {
  id: true,
  name: true,
  spaceId: true,
  allSpaces: true,
  availableIn: AVAILABILITY_SELECT,
} as const;

const serverSelect = {
  ...skillSelect,
  enabled: true,
} as const;

/**
 * The manifest chooses which permission a call needs. It does not grant that permission.
 * Same split as `authorizeToolCall`: read-only effects need `tool:use`, others `tool:execute`.
 */
function toolPermission(
  effect: ToolEffect,
): Extract<AuthorizationPermissionKey, "tool:use" | "tool:execute"> {
  return effect === "none" || effect === "read" || effect === "external_read"
    ? "tool:use"
    : "tool:execute";
}

function allows(
  subject: AuthorizationSubject | null,
  scope: { spaceId: string; organizationId: string },
  action: AuthorizationPermissionKey,
  id: string,
): boolean {
  if (!subject) return false;
  return evaluateAuthorization(subject, {
    action,
    resource: {
      type: action.startsWith("tool:") ? "tool" : "space",
      id,
      organizationId: scope.organizationId,
      spaceId: scope.spaceId,
      ownerUserId: subject.userId,
      departmentIds: subject.departmentIds,
    },
  }).allowed;
}

function spaceIdsFor(row: AvailabilityRow, spaceId: string): string[] {
  const listed = spaceAvailability(row).spaceIds;
  if (!row.allSpaces && !listed.includes(spaceId)) return listed;
  return listed.includes(spaceId) ? listed : [spaceId, ...listed];
}

function callableBuiltinTools(): Array<{ name: string; manifest: ToolManifest }> {
  return builtinAgentTools.flatMap((tool) =>
    tool.manifest ? [{ name: tool.name, manifest: tool.manifest }] : [],
  );
}

export function businessCapabilityCatalogFrom(input: {
  spaceId: string;
  organizationId: string;
  subject: AuthorizationSubject | null;
  tools?: readonly { name: string; manifest: ToolManifest }[];
  skills: readonly BusinessCapabilitySkillRow[];
  mcpServers: readonly BusinessCapabilityServerRow[];
}): ReturnType<typeof buildBusinessCapabilityCatalog> {
  const scope = { spaceId: input.spaceId, organizationId: input.organizationId };
  const mayReadSpace = allows(input.subject, scope, "space:read", input.spaceId);
  const mayUseTools = allows(input.subject, scope, "tool:use", input.spaceId);
  const tools = input.tools ?? callableBuiltinTools();
  const builtinTools = tools.flatMap((tool) =>
    allows(input.subject, scope, toolPermission(tool.manifest.effect), tool.name)
      ? [{ id: `builtin:${tool.name}`, name: tool.name, manifest: tool.manifest }]
      : [],
  );

  return buildBusinessCapabilityCatalog({
    spaceId: input.spaceId,
    builtinTools,
    agentSkills: input.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      spaceIds: spaceIdsFor(skill, input.spaceId),
      permitted: mayReadSpace,
    })),
    mcpServers: input.mcpServers.map((server) => ({
      id: server.id,
      name: server.name,
      spaceIds: spaceIdsFor(server, input.spaceId),
      enabled: server.enabled,
      // A server row is not a grant. `tool:use` is the permission; `enabled` stays separate.
      permitted: mayUseTools,
      tools: [],
    })),
  });
}

/**
 * Capabilities the actor may use in the current Space.
 * Personal skills and MCP servers come from the same availability query as their own lists.
 * Organization MCP is authorized per bot by its grant, so this read does not list that row.
 */
export async function readBusinessCapabilityCatalog(
  prisma: BusinessCapabilityDb,
  actor: { userId: string; spaceId: string },
  tools?: readonly { name: string; manifest: ToolManifest }[],
) {
  const space = await prisma.space.findUnique({
    where: { id: actor.spaceId },
    select: { organizationId: true },
  });
  if (!space) throw new ClientError("NOT_FOUND", "Space was not found.");
  const subject = await resolveAuthorizationContext(prisma, {
    userId: actor.userId,
    workspaceId: actor.spaceId,
    organizationId: space.organizationId,
  });
  if (!subject) {
    return businessCapabilityCatalogFrom({
      spaceId: actor.spaceId,
      organizationId: space.organizationId,
      subject: null,
      tools: tools ?? [],
      skills: [],
      mcpServers: [],
    });
  }
  const [skills, mcpServers] = await Promise.all([
    prisma.agentSkill.findMany({
      where: availableInSpace(actor),
      select: skillSelect,
    }),
    prisma.mcpServer.findMany({
      where: { integrationId: null, ...availableInSpace(actor) },
      select: serverSelect,
    }),
  ]);
  return businessCapabilityCatalogFrom({
    spaceId: actor.spaceId,
    organizationId: space.organizationId,
    subject,
    ...(tools ? { tools } : {}),
    skills,
    mcpServers,
  });
}

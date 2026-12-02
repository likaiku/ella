import type { ToolDestination, ToolManifest, ToolSecretRequirement } from "@ella/adapter-kit";
import type {
  AuthorizationPermissionKey,
  AuthorizationReasonCode,
  AuthorizationRequest,
  AuthorizationResource,
  AuthorizationSubject,
} from "@ella/contracts";
import { evaluateAuthorization, resolveBotAddress } from "@ella/core";
import type { Prisma } from "@ella/db";
import {
  RunAuthorizationError,
  readRunAuthorizationSnapshot,
  resolveAuthorizationContext,
  runAsSystem,
  runAsSystemInTransaction,
  runInheritsAuthorization,
} from "@ella/db";
import { findApprovedBusinessWorkflow } from "../../business/business-workflow-binding.js";
import { parseBusinessWorkflowToolName } from "../../business/business-workflow.tool-definition.js";
import { authorizeOrganizationIntegrationTool } from "../../integrations/organization-integration-runtime.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolRequest } from "./run-tool-request.js";

export type ToolAuthorizationSource = "live" | "frozen_ceiling" | "child_ceiling";

export interface ToolAuthorizationDecision {
  allowed: boolean;
  reasonCode:
    | AuthorizationReasonCode
    | "authorization_unavailable"
    | "authorization_snapshot_invalid"
    | "integration_hub_off"
    | "integration_unavailable"
    | "integration_grant_denied"
    | "provider_organization_unsupported";
  authorizationPolicyVersion?: number;
  authorizationSnapshotVersion?: number;
  authorizationSnapshotPolicyVersion?: number;
  roleIds: string[];
  departmentIds: string[];
  authorizationSource?: ToolAuthorizationSource;
  parentBotId?: string;
}

type Requirement = {
  action: AuthorizationPermissionKey;
  resourceType: "tool" | "bot" | "routine" | "connection" | "computer" | "space" | "workflow";
};

const BOT_ACTIONS: Readonly<Record<string, AuthorizationPermissionKey>> = {
  spawn_bot: "bot:create",
  update_bot: "bot:manage",
  archive_bot: "bot:delete",
  organize_bot: "bot:manage",
  set_child_instructions: "bot:manage",
  set_child_bot_model: "bot:manage",
  list_fleet: "bot:run",
  create_group: "bot:run",
  update_group: "bot:run",
  message_bot: "bot:run",
  handoff_to_bot: "bot:run",
  run_subagent: "bot:run",
};
const ROUTINE_TOOLS = new Set([
  "schedule_create",
  "schedule_list",
  "schedule_update",
  "schedule_cancel",
  "create_child_routine",
]);
const CONNECTION_MANAGEMENT_TOOLS = new Set(["add_mcp_server", "remove_mcp_server", "connect_app"]);
const COMPUTER_TOOLS = new Set([
  "computer_observe",
  "computer_act",
  "shell",
  "user_computer_list",
  "user_computer_shell",
  "user_computer_observe",
  "user_computer_act",
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  "open_path",
  "launch_app",
]);

function requirementsFor(request: ToolRequest, manifest: ToolManifest): Requirement[] {
  const requirements: Requirement[] = [
    {
      action:
        manifest.effect === "none" ||
        manifest.effect === "read" ||
        manifest.effect === "external_read"
          ? "tool:use"
          : "tool:execute",
      resourceType: "tool",
    },
  ];
  const botAction = BOT_ACTIONS[request.name];
  if (botAction) requirements.push({ action: botAction, resourceType: "bot" });
  if (ROUTINE_TOOLS.has(request.name))
    requirements.push({ action: "routine:manage", resourceType: "routine" });
  if (CONNECTION_MANAGEMENT_TOOLS.has(request.name))
    requirements.push({ action: "connection:manage", resourceType: "connection" });
  if (request.name === "create_space")
    requirements.push({ action: "space:manage", resourceType: "space" });
  if (parseBusinessWorkflowToolName(request.name))
    requirements.push({ action: "workflow:run", resourceType: "workflow" });
  const destinations = destinationsFor(manifest);
  if (
    COMPUTER_TOOLS.has(request.name) ||
    destinations.some(
      (destination) =>
        (destination.kind === "computer" || destination.kind === "browser") &&
        selected(destination, request.args),
    ) ||
    manifest.sandboxRequirements.some((requirement) =>
      ["computer", "browser", "host_process"].includes(requirement.kind),
    )
  )
    requirements.push({ action: "computer:use", resourceType: "computer" });
  if (
    request.name !== "connect_app" &&
    (request.connectorCall.route?.connectionId ||
      request.connectorCall.connectionId ||
      destinations.some(
        (destination) => destination.kind === "connection" && selected(destination, request.args),
      ) ||
      manifest.secretRequirements.some(
        (requirement) => requirement.kind === "connection" && selected(requirement, request.args),
      ))
  )
    requirements.push({ action: "connection:use", resourceType: "connection" });
  return requirements;
}

function argumentValue(args: Record<string, unknown>, path: string): unknown {
  let value: unknown = args;
  for (const key of path.split(".")) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function stringArgument(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = argumentValue(args, key);
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function selected(
  target: ToolDestination | ToolSecretRequirement,
  args: Record<string, unknown>,
): boolean {
  return (
    !("argument" in target) ||
    !target.argument ||
    argumentValue(args, target.argument) !== undefined
  );
}

function destinationsFor(manifest: ToolManifest): ToolDestination[] {
  return [...manifest.destinations, ...(manifest.destinationAlternatives ?? []).flat()];
}

function connectionTarget(
  manifest: ToolManifest,
  args: Record<string, unknown>,
): string | undefined {
  for (const destination of destinationsFor(manifest)) {
    if (destination.kind === "connection" && selected(destination, args) && destination.argument) {
      const target = stringArgument(args, [destination.argument]);
      if (target) return target;
    }
  }
  for (const requirement of manifest.secretRequirements) {
    if (requirement.kind === "connection" && selected(requirement, args) && requirement.argument) {
      const target = stringArgument(args, [requirement.argument]);
      if (target) return target;
    }
  }
  return undefined;
}

async function resourceFor(
  ctx: RunContext,
  organizationId: string,
  request: ToolRequest,
  manifest: ToolManifest,
  requirement: Requirement,
  db: Prisma.TransactionClient,
): Promise<AuthorizationResource | null> {
  const { run, bot } = ctx;
  const base = { organizationId, spaceId: run.spaceId };
  const ownedResource = async (ownerUserId: string) => ({
    departmentIds: (
      await db.authorizationMemberDepartment.findMany({
        where: {
          organizationId,
          member: { userId: ownerUserId },
        },
        select: { departmentId: true },
      })
    ).map((row) => row.departmentId),
  });
  switch (requirement.resourceType) {
    case "tool":
      return {
        ...base,
        ...(await ownedResource(bot.userId)),
        type: "tool",
        id: request.name,
        ownerUserId: bot.userId,
      };
    case "space":
      return { ...base, type: "space", id: run.spaceId };
    case "bot": {
      const botId = stringArgument(request.args, ["bot_id", "botId"]);
      const name = stringArgument(request.args, ["confirm_name", "bot_name"]);
      if (!botId && !name)
        return {
          ...base,
          ...(await ownedResource(bot.userId)),
          type: "bot",
          id: bot.id,
          ownerUserId: bot.userId,
        };
      const rows = await db.bot.findMany({
        where: { spaceId: run.spaceId },
        select: { id: true, name: true, userId: true, spaceId: true },
      });
      const row = resolveBotAddress(rows, { botId, name });
      return row
        ? {
            ...base,
            ...(await ownedResource(row.userId)),
            type: "bot",
            id: row.id,
            spaceId: row.spaceId,
            ownerUserId: row.userId,
          }
        : null;
    }
    case "routine": {
      const target = stringArgument(request.args, ["routineId", "routine_id"]);
      if (!target)
        return {
          ...base,
          ...(await ownedResource(run.userId)),
          type: "routine",
          id: request.name,
          ownerUserId: run.userId,
        };
      const row = await db.routine.findFirst({
        where: { spaceId: run.spaceId, id: target },
        select: { id: true, userId: true, spaceId: true },
      });
      return row
        ? {
            ...base,
            ...(await ownedResource(row.userId)),
            type: "routine",
            id: row.id,
            spaceId: row.spaceId,
            ownerUserId: row.userId,
          }
        : null;
    }
    case "workflow": {
      const parsed = parseBusinessWorkflowToolName(request.name);
      if (!parsed) return null;
      const approved = await findApprovedBusinessWorkflow(db, {
        spaceId: run.spaceId,
        botId: bot.id,
        definitionId: parsed.definitionId,
        versionNumber: parsed.versionNumber,
      });
      if (!approved) return null;
      return {
        ...base,
        ...(await ownedResource(approved.ownerUserId)),
        type: "workflow",
        id: approved.workflowVersionId,
        spaceId: approved.spaceId,
        ownerUserId: approved.ownerUserId,
      };
    }
    case "connection": {
      if (request.name === "connect_app")
        return {
          ...base,
          ...(await ownedResource(run.userId)),
          type: "connection",
          id: request.name,
          ownerUserId: run.userId,
        };
      const target =
        request.connectorCall.route?.connectionId ??
        request.connectorCall.connectionId ??
        stringArgument(request.args, ["connectionId", "connection_id"]) ??
        connectionTarget(manifest, request.args);
      if (!target)
        return {
          ...base,
          ...(await ownedResource(run.userId)),
          type: "connection",
          id: request.name,
          ownerUserId: run.userId,
        };
      const row = await db.connection.findFirst({
        where: { spaceId: run.spaceId, id: target },
        select: { id: true, userId: true, spaceId: true },
      });
      return row
        ? {
            ...base,
            ...(await ownedResource(row.userId)),
            type: "connection",
            id: row.id,
            spaceId: row.spaceId,
            ownerUserId: row.userId,
          }
        : null;
    }
    case "computer": {
      const computer = bot.computer;
      if (!computer && !bot.computerId) return null;
      const row =
        computer ??
        (await db.computer.findFirst({
          where: { spaceId: run.spaceId, id: bot.computerId! },
          select: { id: true, userId: true, spaceId: true },
        }));
      if (!row) return null;
      return {
        ...base,
        ...(await ownedResource(row.userId)),
        type: "computer",
        id: row.id,
        spaceId: row.spaceId,
        ownerUserId: row.userId,
      };
    }
  }
}

function denied(
  reasonCode: ToolAuthorizationDecision["reasonCode"],
  metadata: Pick<
    ToolAuthorizationDecision,
    | "authorizationPolicyVersion"
    | "authorizationSnapshotVersion"
    | "authorizationSnapshotPolicyVersion"
    | "roleIds"
    | "departmentIds"
    | "authorizationSource"
    | "parentBotId"
  > = {
    roleIds: [],
    departmentIds: [],
  },
): ToolAuthorizationDecision {
  return { allowed: false, reasonCode, ...metadata };
}

export async function authorizeToolCall(
  ctx: RunContext,
  request: ToolRequest,
  manifest: ToolManifest,
  transaction?: Prisma.TransactionClient,
): Promise<ToolAuthorizationDecision> {
  const { run, runId, bot, deps } = ctx;
  const db = transaction ?? deps.prisma;
  const read = <T>(reason: string, fn: () => Promise<T>): Promise<T> =>
    transaction ? runAsSystemInTransaction(transaction, reason, fn) : runAsSystem(reason, fn);
  let snapshot: ReturnType<typeof readRunAuthorizationSnapshot>;
  try {
    const space = await read(`resolve Tool ${request.name} organization`, () =>
      db.space.findUniqueOrThrow({
        where: { id: run.spaceId },
        select: { organizationId: true },
      }),
    );
    snapshot = readRunAuthorizationSnapshot(
      run.authorizationSnapshot,
      { table: "runs", column: "authorizationSnapshot", id: runId },
      {
        organizationId: space.organizationId,
        userId: run.userId,
        spaceId: run.spaceId,
        botId: bot.id,
      },
    );
    const delegatedFromRunId = run.delegatedFromRunId ?? undefined;
    if (
      (snapshot.delegatedFromRunId &&
        (snapshot.delegatedFromRunId !== delegatedFromRunId || !snapshot.parentBotId)) ||
      (!snapshot.delegatedFromRunId &&
        (snapshot.parentBotId || (runInheritsAuthorization(run.trigger) && delegatedFromRunId)))
    )
      throw new RunAuthorizationError("Stored run authorization source does not match");
  } catch (error) {
    if (error instanceof RunAuthorizationError) return denied("authorization_snapshot_invalid");
    return denied("authorization_unavailable");
  }
  let current: AuthorizationSubject | null;
  try {
    current = await read(`authorize Tool ${request.name} in Run ${runId}`, () =>
      resolveAuthorizationContext(db, {
        userId: run.userId,
        workspaceId: run.spaceId,
        organizationId: snapshot.organizationId,
      }),
    );
  } catch {
    return denied("authorization_unavailable", {
      parentBotId: snapshot.parentBotId,
      authorizationSnapshotVersion: snapshot.version,
      authorizationSnapshotPolicyVersion: snapshot.policyVersion,
      roleIds: snapshot.roleIds,
      departmentIds: snapshot.departmentIds,
    });
  }
  if (!current)
    return denied("membership_revoked", {
      parentBotId: snapshot.parentBotId,
      authorizationSnapshotVersion: snapshot.version,
      authorizationSnapshotPolicyVersion: snapshot.policyVersion,
      roleIds: snapshot.roleIds,
      departmentIds: snapshot.departmentIds,
      authorizationSource: "live",
    });
  const ceiling: AuthorizationSubject = {
    ...current,
    roleIds: snapshot.roleIds,
    departmentIds: snapshot.departmentIds,
    permissions: snapshot.effectivePermissions,
    policyVersion: snapshot.policyVersion,
  };
  const liveMetadata = {
    parentBotId: snapshot.parentBotId,
    authorizationPolicyVersion: current.policyVersion,
    authorizationSnapshotVersion: snapshot.version,
    authorizationSnapshotPolicyVersion: snapshot.policyVersion,
    roleIds: current.roleIds,
    departmentIds: current.departmentIds,
    authorizationSource: "live" as const,
  };
  // An organization integration's tools are refused here, before approval or an effect claim:
  // its status, the caller's grant and the provider's sharing capability decide, not the model.
  try {
    const integration = await read(`authorize ${request.name} organization integration`, () =>
      authorizeOrganizationIntegrationTool(db, {
        toolName: request.name,
        organizationId: snapshot.organizationId,
        spaceId: run.spaceId,
        userId: run.userId,
        botId: bot.id,
        release: ctx.deps.integrationHub,
      }),
    );
    if (!integration.allowed) return denied(integration.reasonCode, liveMetadata);
  } catch {
    return denied("authorization_unavailable", liveMetadata);
  }
  try {
    for (const requirement of requirementsFor(request, manifest)) {
      const resource = await resourceFor(
        ctx,
        snapshot.organizationId,
        request,
        manifest,
        requirement,
        db,
      );
      const authorizationRequest: AuthorizationRequest = {
        action: requirement.action,
        resource: resource ?? {
          type: requirement.resourceType,
          id: request.name,
          organizationId: snapshot.organizationId,
          spaceId: run.spaceId,
        },
        runId,
        toolName: request.name,
      };
      if (!resource)
        return denied("resource_mismatch", {
          parentBotId: snapshot.parentBotId,
          authorizationPolicyVersion: current.policyVersion,
          authorizationSnapshotVersion: snapshot.version,
          authorizationSnapshotPolicyVersion: snapshot.policyVersion,
          roleIds: current.roleIds,
          departmentIds: current.departmentIds,
          authorizationSource: "live",
        });
      const live = evaluateAuthorization(current, authorizationRequest);
      if (!live.allowed)
        return denied(live.reasonCode, {
          parentBotId: snapshot.parentBotId,
          authorizationPolicyVersion: current.policyVersion,
          authorizationSnapshotVersion: snapshot.version,
          authorizationSnapshotPolicyVersion: snapshot.policyVersion,
          roleIds: current.roleIds,
          departmentIds: current.departmentIds,
          authorizationSource: "live",
        });
      const frozen = evaluateAuthorization(ceiling, authorizationRequest);
      if (!frozen.allowed)
        return denied(frozen.reasonCode, {
          parentBotId: snapshot.parentBotId,
          authorizationPolicyVersion: current.policyVersion,
          authorizationSnapshotVersion: snapshot.version,
          authorizationSnapshotPolicyVersion: snapshot.policyVersion,
          roleIds: snapshot.roleIds,
          departmentIds: snapshot.departmentIds,
          authorizationSource: snapshot.delegatedFromRunId ? "child_ceiling" : "frozen_ceiling",
        });
    }
  } catch {
    return denied("authorization_unavailable", {
      parentBotId: snapshot.parentBotId,
      authorizationPolicyVersion: current.policyVersion,
      authorizationSnapshotVersion: snapshot.version,
      authorizationSnapshotPolicyVersion: snapshot.policyVersion,
      roleIds: current.roleIds,
      departmentIds: current.departmentIds,
      authorizationSource: "live",
    });
  }
  return {
    allowed: true,
    parentBotId: snapshot.parentBotId,
    reasonCode: "allowed",
    authorizationPolicyVersion: current.policyVersion,
    authorizationSnapshotVersion: snapshot.version,
    authorizationSnapshotPolicyVersion: snapshot.policyVersion,
    roleIds: current.roleIds,
    departmentIds: current.departmentIds,
    authorizationSource: "live",
  };
}

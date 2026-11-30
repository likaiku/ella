import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { canonicalJson } from "./builder-config";

export type ConfigChange = { path: string; before: unknown; after: unknown };

const IDENTITY_FIELDS = ["id", "skillId", "serverId"] as const;

function entryKey(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  for (const field of IDENTITY_FIELDS) {
    const candidate = (value as Record<string, unknown>)[field];
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return null;
}

function mergeableEntries(value: unknown): Map<string, unknown> | null {
  if (!Array.isArray(value)) return null;
  const entries = new Map<string, unknown>();
  for (const item of value) {
    const key = entryKey(item);
    if (!key) return null;
    entries.set(key, item);
  }
  return entries;
}

function walk(path: string, before: unknown, after: unknown, changes: ConfigChange[]) {
  if (canonicalJson(before) === canonicalJson(after)) return;
  const beforeEntries = mergeableEntries(before);
  const afterEntries = mergeableEntries(after);
  if (beforeEntries || afterEntries) {
    const keys = new Set([
      ...(beforeEntries ?? new Map()).keys(),
      ...(afterEntries ?? new Map()).keys(),
    ]);
    for (const key of [...keys].sort()) {
      const next = `${path}.${key}`;
      const left = beforeEntries?.get(key);
      const right = afterEntries?.get(key);
      if (left === undefined || right === undefined) {
        changes.push({ path: next, before: left, after: right });
      } else {
        walk(next, left, right, changes);
      }
    }
    return;
  }
  if (isRecord(before) && isRecord(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of [...keys].sort()) {
      if (before[key] === undefined && after[key] === undefined) continue;
      walk(path ? `${path}.${key}` : key, before[key], after[key], changes);
    }
    return;
  }
  changes.push({ path, before, after });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Every leaf-level difference between two configs, keyed by path. */
export function diffConfig(before: unknown, after: unknown): ConfigChange[] {
  const changes: ConfigChange[] = [];
  walk("", before, after, changes);
  return changes;
}

function list(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/**
 * The changes that ask for more than the previous config: permissions, a computer, and added
 * tools, skills or MCP servers. Removing or narrowing is never widening.
 */
export function permissionWidening(
  before: AgentBehaviorConfigV1 | null,
  after: AgentBehaviorConfigV1,
): ConfigChange[] {
  const changes: ConfigChange[] = [];
  const beforePermissions = new Set(before?.safety.requestedPermissions ?? []);
  for (const permission of after.safety.requestedPermissions) {
    if (!beforePermissions.has(permission)) {
      changes.push({
        path: `safety.requestedPermissions.${permission}`,
        before: undefined,
        after: permission,
      });
    }
  }
  if (after.capabilities.computer?.enabled && !before?.capabilities.computer?.enabled) {
    changes.push({
      path: "capabilities.computer.enabled",
      before: before?.capabilities.computer?.enabled ?? false,
      after: true,
    });
  }
  const beforeTools = new Map(
    (before?.capabilities.builtinTools ?? []).map((tool) => [tool.id, tool.enabled] as const),
  );
  for (const tool of after.capabilities.builtinTools) {
    if (tool.enabled && beforeTools.get(tool.id) !== true) {
      changes.push({
        path: `capabilities.builtinTools.${tool.id}.enabled`,
        before: beforeTools.get(tool.id) ?? false,
        after: true,
      });
    }
  }
  const beforeSkills = new Set((before?.capabilities.skills ?? []).map((skill) => skill.skillId));
  for (const skill of after.capabilities.skills) {
    if (!beforeSkills.has(skill.skillId)) {
      changes.push({
        path: `capabilities.skills.${skill.skillId}`,
        before: undefined,
        after: skill,
      });
    }
  }
  const beforeServers = new Map(
    (before?.capabilities.mcpServers ?? []).map((server) => [server.serverId, server] as const),
  );
  for (const server of after.capabilities.mcpServers) {
    const previous = beforeServers.get(server.serverId);
    if (!previous) {
      changes.push({
        path: `capabilities.mcpServers.${server.serverId}`,
        before: undefined,
        after: server,
      });
      continue;
    }
    const added = server.allowedTools.filter((tool) => !list(previous.allowedTools).includes(tool));
    if (added.length) {
      changes.push({
        path: `capabilities.mcpServers.${server.serverId}.allowedTools`,
        before: previous.allowedTools,
        after: server.allowedTools,
      });
    }
  }
  return changes;
}

import type { AuthorizationPermissionKey } from "@ella/contracts";
import { t } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAuthorizationLabels } from "../../../../components/spaces/authorization-labels";
import { useSpaceQueries } from "../../../../lib/query/query";
import { BUILDER_PANEL_TITLES, panelForPath } from "./builder-fields";

function humanizeTool(id: string): string {
  const words = id.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Names a changed config path in the words the rest of the builder uses, so diffs and the
 * publish confirmation never show raw ids. Names resolve through the same catalogs the panels
 * read, which are already cached once those panels have been opened.
 */
export function useChangeLabels(botId: string): (path: string) => string {
  const queries = useSpaceQueries();
  const permissionLabels = useAuthorizationLabels().permissions;
  const skills = useQuery(queries.agentSkills.list.queryOptions()).data;
  const servers = useQuery(queries.mcp.servers.forBot.queryOptions({ input: { botId } })).data;
  return useMemo(() => {
    const skillNames = new Map((skills ?? []).map((skill) => [skill.id, skill.name]));
    const serverNames = new Map(
      (servers?.servers ?? []).map(({ server }) => [server.id, server.name]),
    );
    return (path: string): string => {
      const [root, group, id] = path.split(".");
      if (root === "instructions") {
        if (group === "system") return t`Instructions`;
        if (group === "responseStyle") return t`Response style`;
        if (group === "language") return t`Language`;
      }
      if (root === "model") return t`Model`;
      if (root === "memory") return t`Memory`;
      if (root === "interaction") return t`Interaction`;
      if (root === "metadata") {
        if (group === "displayName") return t`Name`;
        if (group === "description") return t`Description`;
        if (group === "tags") return t`Tags`;
      }
      if (root === "safety") {
        if (group === "requestedPermissions" && id)
          return permissionLabels[id as AuthorizationPermissionKey] ?? t`Permissions`;
        return t`Safety`;
      }
      if (root === "capabilities") {
        if (group === "computer") return t`Computer`;
        if (group === "builtinTools" && id) return humanizeTool(id);
        if (group === "skills" && id) return skillNames.get(id) ?? t`A skill`;
        if (group === "mcpServers" && id) {
          const name = serverNames.get(id) ?? t`An MCP server`;
          return path.endsWith(".allowedTools") ? t`${name}: more tools` : name;
        }
      }
      const panel = panelForPath(path);
      return panel ? BUILDER_PANEL_TITLES[panel] : path;
    };
  }, [permissionLabels, skills, servers]);
}

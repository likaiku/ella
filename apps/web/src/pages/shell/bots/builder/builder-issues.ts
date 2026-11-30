import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { AgentBehaviorConfigV1Schema } from "@ella/contracts";
import type { BuilderPanelId } from "./builder-fields";
import { panelForPath } from "./builder-fields";

/** The first schema issue each panel owns, so a panel can show it inline. */
export function panelIssues(
  config: AgentBehaviorConfigV1,
): Partial<Record<BuilderPanelId, string>> {
  const parsed = AgentBehaviorConfigV1Schema.safeParse(config);
  if (parsed.success) return {};
  const issues: Partial<Record<BuilderPanelId, string>> = {};
  for (const issue of parsed.error.issues) {
    const panel = panelForPath(issue.path.join("."));
    if (panel && !issues[panel]) issues[panel] = issue.message;
  }
  return issues;
}

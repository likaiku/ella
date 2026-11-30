import { t } from "@lingui/core/macro";

export const BUILDER_PANEL_IDS = [
  "identity",
  "instructions",
  "model",
  "tools",
  "skills",
  "mcp",
  "computer",
  "memory",
  "interaction",
  "advanced",
] as const;

export type BuilderPanelId = (typeof BUILDER_PANEL_IDS)[number];

/** Field paths no panel edits: the schema version is set by the contract, not the form. */
export const UNEDITABLE_CONFIG_PATHS: ReadonlySet<string> = new Set(["schemaVersion"]);

/** The panel that edits a config field path, or null when no panel owns it. */
export function panelForPath(path: string): BuilderPanelId | null {
  const [root, group] = path.split(".");
  switch (root) {
    case "instructions":
      return "instructions";
    case "model":
      return "model";
    case "capabilities":
      switch (group) {
        case "builtinTools":
          return "tools";
        case "skills":
          return "skills";
        case "mcpServers":
          return "mcp";
        case "computer":
          return "computer";
        default:
          return null;
      }
    case "memory":
      return "memory";
    case "interaction":
      return "interaction";
    case "safety":
      return "advanced";
    case "metadata":
      return "identity";
    default:
      return null;
  }
}

export const BUILDER_PANEL_TITLES: Record<BuilderPanelId, string> = {
  identity: t`Identity`,
  instructions: t`Instructions`,
  model: t`Model`,
  tools: t`Tools`,
  skills: t`Skills`,
  mcp: t`MCP servers`,
  computer: t`Computer`,
  memory: t`Memory`,
  interaction: t`Interaction`,
  advanced: t`Advanced`,
};
